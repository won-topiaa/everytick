// Transaction relay: forward a signed transaction with skipPreflight, rebroadcast it every 400 ms until it is confirmed or 20 s
// pass. It looks for the transaction every 120 ms for the first seconds, records the first sighting in a processed block
// as the landing (features/perps/model/sendstate.ts), and tells whoever is waiting the moment anything changes. /api/send/stats has
// receive -> landed and receive -> confirmed.
import "server-only";
import bs58 from "bs58";
import { ANY_TX_VERSION, rpc, redact, broadcast } from "../../../lib/server/rpc";
import type { VersionedTransaction } from "@solana/web3.js";
import { readWire } from "../../../lib/server/solana-wire";
import { HELIUS_TIP_ACCOUNTS } from "./tips";
import { isReferrer, recordPayout } from "../../points/server/db";
import { recordRouted } from "../../house/server/routed";

/**
 * Stake-weighted delivery. Transactions carrying a Helius Sender tip also go to Helius' Frankfurt Sender
 * (staked SWQoS connections to the leaders; `swqos_only` for the 0.000005 SOL tier, dual route with Jito for
 * bigger tips). Every send also goes to all healthy RPC endpoints, our own node first. Same signature
 * everywhere, so it lands once.
 */
// mev-protect: skip leaders linked to sandwiching, so a tight slippage is not something to be farmed
const SENDER_URL = process.env.HELIUS_SENDER_URL || "http://fra-sender.helius-rpc.com/fast?mev-protect=true";
const TIPS = new Set(HELIUS_TIP_ACCOUNTS);
const TREASURY = process.env.SWAP_TREASURY_PUBKEY || process.env.EVERYTICK_BUILDER_PUBKEY || "";
/** Reads the plain SOL transfers of a transaction: the sender tip, and a referral payout next to our fee. */
const PHOENIX = process.env.PHOENIX_PROGRAM_ID || "EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy";
function inspect(tx: VersionedTransaction): { tip: number; payout: { referrer: string; trader: string; lamports: number } | null; phoenix: string | null } {
  try {
    const keys = tx.message.staticAccountKeys.map((k) => k.toBase58());
    // a Phoenix order sent through us (our builder fee rides on it): its signer, for the house ledger and points
    const phoenix = tx.message.compiledInstructions.some((ix) => keys[ix.programIdIndex] === PHOENIX) ? keys[0] : null;
    let tip = 0, fee = false;
    const others: { to: string; lamports: number }[] = [];
    for (const ix of tx.message.compiledInstructions) {
      const prog = keys[ix.programIdIndex];
      if (prog !== "11111111111111111111111111111111" || ix.data.length < 12 || ix.data[0] !== 2) continue;
      const to = keys[ix.accountKeyIndexes[1]];
      const lamports = Number(Buffer.from(ix.data).readBigUInt64LE(4));
      if (!to) continue;
      if (TIPS.has(to)) tip += lamports; else if (TREASURY && to === TREASURY) fee = true; else others.push({ to, lamports });
    }
    let payout = null;
    if (fee) { const hit = others.find((o) => { try { return isReferrer(o.to); } catch { return false; } }); if (hit) payout = { referrer: hit.to, trader: keys[0], lamports: hit.lamports }; }
    return { tip, payout, phoenix };
  } catch { return { tip: 0, payout: null, phoenix: null }; }
}
async function viaSender(b64: string, tip: number) {
  const url = SENDER_URL + (tip < 200_000 ? (SENDER_URL.includes("?") ? "&" : "?") + "swqos_only=true" : "");
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "sendTransaction", params: [b64, { encoding: "base64", skipPreflight: true, maxRetries: 0 }] }), signal: AbortSignal.timeout(3000) });
  if (!r.ok) throw new Error("sender " + r.status);
}
export const routeStats = { sender: 0, senderErr: 0, rpcFanout: 0 };
import { reasonOf } from "./txreason";

import { applyStatus, reached, type SendRec, type Until } from "../model/sendstate";
export type { SendRec };

const REBROADCAST_MS = Number(process.env.SEND_REBROADCAST_MS || 200);
const TIMEOUT_MS = Number(process.env.SEND_TIMEOUT_MS || 20_000);
/** how often the local 1ms node is asked about a freshly broadcast tx, and for how long before the 200 ms pace takes over */
const FIRST_WATCH_MS = Number(process.env.SEND_FIRST_WATCH_MS || 40);
const WATCH_MS = Number(process.env.SEND_WATCH_MS || 25), WATCH_FOR_MS = 4000;

class Sender {
  recs = new Map<string, SendRec>();
  lat: number[] = [];
  landed: number[] = [];
  waiters = new Map<string, Set<() => void>>();
  /** everyone waiting on this transaction is answered now */
  tell(sig: string) {
    const set = this.waiters.get(sig);
    if (!set) return;
    this.waiters.delete(sig);
    for (const go of set) go();
  }
  /**
   * The record once it has reached `until`, or as it stands after `ms`. A request held open on this answers one
   * network hop after the node sees the transaction, instead of on the next poll.
   */
  async wait(sig: string, ms: number, until: Until): Promise<SendRec | undefined> {
    const end = Date.now() + ms;
    for (;;) {
      const rec = this.recs.get(sig);
      if (!rec || reached(rec, until) || Date.now() >= end) return rec;
      await new Promise<void>((go) => {
        const set = this.waiters.get(sig) || new Set();
        this.waiters.set(sig, set);
        const done = () => { clearTimeout(timer); set.delete(done); go(); };
        const timer = setTimeout(done, Math.max(0, end - Date.now()));
        set.add(done);
      });
    }
  }
  submit(b64: string): SendRec {
    const raw = Buffer.from(b64, "base64");
    if (raw.length < 65 || raw.length > 1232) throw new Error("bad transaction size");
    const parsed = readWire(raw, true);
    if (!parsed) throw new Error("The transaction is incomplete or its signatures do not match.");
    const sig = bs58.encode(parsed.tx.signatures[0]);
    const old = this.recs.get(sig); if (old) return old;
    const rec: SendRec = { sig, receivedAt: Date.now(), status: "pending", sends: 0 };
    this.recs.set(sig, rec);
    if (this.recs.size > 5000) { const first = this.recs.keys().next().value; if (first) this.recs.delete(first); }
    const { tip, payout, phoenix } = inspect(parsed.tx);
    const send = () => {
      if (tip >= 5000) viaSender(b64, tip).then(() => { routeStats.sender++; }).catch(() => { routeStats.senderErr++; });
      return broadcast(b64).then((n) => {
        rec.sends++; routeStats.rpcFanout += n;
        if (!n) return rpc("sendTransaction", [b64, { encoding: "base64", skipPreflight: true, maxRetries: 0 }], 5000).then(() => undefined);
      }).catch((e) => { rec.sends++; rec.sendError = redact(String(e?.message ?? e)).slice(0, 300); });
    };
    send();
    let looking = false;
    const look = async () => {
      if (rec.status !== "pending" || looking) return;
      looking = true;
      try {
        const st = await rpc<any>("getSignatureStatuses", [[sig]], 3000);
        const v = st?.value?.[0];
        const unseen = rec.landedAt == null;
        const step = applyStatus(rec, v, Date.now());
        if (!step) return;
        if (unseen) { this.landed.push(rec.landedMs!); if (this.landed.length > 500) this.landed.shift(); }
        if (step === "confirmed" || step === "failed") {
          this.lat.push(rec.latencyMs!); if (this.lat.length > 500) this.lat.shift();
          if (step === "confirmed" && payout) { try { recordPayout(sig, payout.referrer, payout.trader, payout.lamports); } catch { /* stats only */ } }
          if (step === "confirmed" && phoenix) { try { recordRouted(sig, phoenix); } catch { /* the ledger only */ } }
          if (step === "failed") {
            // say why: wait briefly for program logs before waking the client so the real reason arrives on first reply
            rec.reason = "The transaction failed on chain.";
            const tx = await Promise.race([
              rpc<any>("getTransaction", [sig, { encoding: "json", maxSupportedTransactionVersion: ANY_TX_VERSION, commitment: "confirmed" }], 3000).catch(() => null),
              new Promise<null>((ok) => setTimeout(() => ok(null), 1500)),
            ]);
            if (tx?.meta?.logMessages) rec.reason = reasonOf(tx.meta.logMessages, v.err);
          }
        }
        if ((rec.status as string) !== "pending") stopTimers();
        this.tell(sig);
      } catch { /* the next look */ } finally { looking = false; }
    };
    // the first seconds decide how fast a trade feels: first check right as the earliest leader slot can replay (~40ms), then every 25ms on local 1ms RPC
    let watch: ReturnType<typeof setInterval> | null = null;
    let tick: ReturnType<typeof setInterval> | null = null;
    let startWatch: ReturnType<typeof setTimeout> | null = null;
    const stopTimers = () => {
      if (startWatch) { clearTimeout(startWatch); startWatch = null; }
      if (watch) { clearInterval(watch); watch = null; }
      if (tick) { clearInterval(tick); tick = null; }
    };
    startWatch = setTimeout(() => {
      startWatch = null;
      if (rec.status !== "pending") return;
      void look();
      watch = setInterval(() => {
        if (rec.status !== "pending" || Date.now() - rec.receivedAt > WATCH_FOR_MS) { if (watch) { clearInterval(watch); watch = null; } return; }
        void look();
      }, WATCH_MS);
      watch.unref?.();
    }, FIRST_WATCH_MS);
    startWatch.unref?.();
    tick = setInterval(() => {
      if (rec.status !== "pending") { stopTimers(); return; }
      if (Date.now() - rec.receivedAt > TIMEOUT_MS) {
        rec.status = "expired"; rec.reason = "It did not land in time. Check your positions before trying again.";
        stopTimers();
        this.tell(sig);
        return;
      }
      send();
      void look();
    }, REBROADCAST_MS);
    tick.unref?.();
    return rec;
  }
  stats() {
    const a = [...this.lat].sort((x, y) => x - y); const q = (p: number) => (a.length ? a[Math.min(a.length - 1, Math.floor(p * a.length))] : null);
    const all = [...this.recs.values()];
    const l = [...this.landed].sort((x, y) => x - y); const ql = (p: number) => (l.length ? l[Math.min(l.length - 1, Math.floor(p * l.length))] : null);
    return { n: a.length, p50: q(0.5), p90: q(0.9), min: a[0] ?? null, max: a[a.length - 1] ?? null, landed: { n: l.length, p50: ql(0.5), p90: ql(0.9) },
      pending: all.filter((r) => r.status === "pending").length, failed: all.filter((r) => r.status === "failed").length,
      expired: all.filter((r) => r.status === "expired").length };
  }
}
const g = globalThis as unknown as { __etSender?: Sender };
export const sender = () => (g.__etSender ??= new Sender());
