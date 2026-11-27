/**
 * Every open Jupiter Perps position, read from the chain, with where it is liquidated
 * (features/perps/model/jupliq.ts for the layout, the rule and how it was checked).
 *
 * Two readings. Finding: the program holds about 890,000 position accounts and some 5,700 are open (18 Nov 2026:
 * $80M of positions, SOL longs $45M of it). Which are open is asked of a public node every quarter hour, the size
 * field only, read as it streams (330 MB of JSON, never held whole); our own node does not index this program.
 * Following: the open ones are then read whole from our own node every minute, with the custodies' borrow rates,
 * so sizes, collateral and levels are a minute old and a closed position drops out. A position opened between two
 * findings is missing until the next one.
 */
import "server-only";
import bs58 from "bs58";
import { getMultiple } from "@/lib/server/rpc";
import { shared } from "@/lib/server/shared";
import { ROLE, WORKER_URL } from "@/lib/server/role";
import { AccountStream, JUP_CUSTODY_SYMBOL, JUP_PERPS_PROGRAM, JUP_POSITION_DISC, JUP_SIDE_OFFSET, JUP_SIZE_OFFSET, jupLiquidation, readCumulativeRate, readJupPosition } from "@/features/perps/model/jupliq";

const FIND_RPC = process.env.JUP_LIQ_FIND_RPC || "https://api.mainnet-beta.solana.com";
const FIND_SEC = Number(process.env.JUP_LIQ_FIND_SEC || 900), FOLLOW_SEC = Number(process.env.JUP_LIQ_FOLLOW_SEC || 60);
// Where the reading runs. Finding the open positions is a scan of 330 MB of JSON, ten seconds of one core for each
// side: bulk work, which the web process (the trading path) must never do (lib/server/role.ts). The release gate
// measured it there on 18 Nov 2026 (web ping p99 257 ms against a limit of 250, the first find starting twelve
// seconds after the process did) and refused the release. So the worker process finds and follows, and the web
// process asks the worker for the result once a minute over the loopback (/api/worker/jupliq). A single process
// that is both (a developer's machine) does it itself. JUP_LIQ=off turns it off everywhere.
const ON = process.env.JUP_LIQ !== "off";
const READS_WORKER = ROLE === "web";
/** Set where there is no node of our own to follow from (a developer's machine): accounts are then read from this one, a hundred at a time, slowly. */
const FOLLOW_RPC = process.env.JUP_LIQ_FOLLOW_RPC || "";
async function readSlowly(keys: string[]): Promise<(Buffer | null)[]> {
  const out: (Buffer | null)[] = [];
  for (let i = 0; i < keys.length; i += 100) {
    for (let k = 0; ; k++) {
      const r = await fetch(FOLLOW_RPC, { method: "POST", cache: "no-store", signal: AbortSignal.timeout(20_000), headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getMultipleAccounts", params: [keys.slice(i, i + 100), { encoding: "base64" }] }) });
      if (r.status === 429 && k < 6) { await new Promise((ok) => setTimeout(ok, 1500 * (k + 1))); continue; }
      const j = (await r.json()) as { result?: { value: ({ data: [string, string] } | null)[] } };
      if (!j.result) throw new Error("follow " + r.status);
      out.push(...j.result.value.map((v) => (v ? Buffer.from(v.data[0], "base64") : null)));
      break;
    }
  }
  return out;
}
const readAccounts = async (keys: string[]) => (FOLLOW_RPC ? readSlowly(keys) : (await getMultiple(keys)).data);

export interface JupOpen { key: string; symbol: string; side: "long" | "short"; owner: string; entry: number; notional: number; collateral: number; liq: number | null; borrowUsd: number; updated: number }

export class JupLiq {
  keys = new Set<string>();
  open: JupOpen[] = [];
  started = false;
  foundAt = 0; followedAt = 0; findMs = 0; accounts = 0;
  error: string | null = null;
  followError: string | null = null;

  start() {
    if (this.started || !ON) return;
    this.started = true;
    if (READS_WORKER) {
      // the web process: what the worker found and followed, taken whole once a minute; a failure keeps the last
      const take = async () => {
        try {
          const r = await fetch(WORKER_URL + "/api/worker/jupliq", { cache: "no-store", signal: AbortSignal.timeout(8000) });
          if (!r.ok) throw new Error("worker " + r.status);
          const j = (await r.json()) as { open?: JupOpen[]; status?: { foundAt?: number; followedAt?: number; findMs?: number; accounts?: number; error?: string | null } };
          if (Array.isArray(j.open) && (j.status?.followedAt || 0) > 0) { this.open = j.open; this.foundAt = j.status!.foundAt || 0; this.followedAt = j.status!.followedAt || 0; this.findMs = j.status!.findMs || 0; this.accounts = j.status!.accounts || 0; }
          this.error = j.status?.error || null;
        } catch (e) { this.error = String((e as Error).message || e).slice(0, 160); }
        setTimeout(take, (this.followedAt ? FOLLOW_SEC : 20) * 1000).unref?.();
      };
      setTimeout(take, 15_000).unref?.();
      return;
    }
    const loop = async () => {
      if (Date.now() - this.foundAt > FIND_SEC * 1000) { try { await this.find(); this.error = null; } catch (e) { this.error = String((e as Error).message || e).slice(0, 160); this.foundAt = Date.now() - (FIND_SEC - 120) * 1000; } }
      try { await this.follow(); this.followError = null; } catch (e) { this.followError = String((e as Error).message || e).slice(0, 160); /* the last reading stands */ }
      setTimeout(loop, FOLLOW_SEC * 1000).unref?.();
    };
    setTimeout(loop, ROLE === "worker" ? 90_000 : 12_000).unref?.();
  }

  /** which position accounts are open: one streamed call a side (longs, shorts), size field only */
  async find() {
    const t0 = Date.now(), found = new Set<string>();
    let seen = 0;
    for (const side of [1, 2]) {
      const r = await fetch(FIND_RPC, { method: "POST", cache: "no-store", signal: AbortSignal.timeout(150_000), headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getProgramAccounts", params: [JUP_PERPS_PROGRAM, { encoding: "base64", dataSlice: { offset: JUP_SIZE_OFFSET, length: 8 },
          filters: [{ memcmp: { offset: 0, bytes: JUP_POSITION_DISC } }, { memcmp: { offset: JUP_SIDE_OFFSET, bytes: bs58.encode(Buffer.from([side])) } }] }] }) });
      if (!r.ok || !r.body) throw new Error("find " + r.status);
      const stream = new AccountStream(), text = new TextDecoder();
      let got = 0;
      for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) {
        for (const a of stream.push(text.decode(chunk, { stream: true }))) { got += 1; if (a.data !== "AAAAAAAAAAA=") found.add(a.pubkey); }
      }
      // an answer that is an error object, or cut short, has (next to) no accounts in it: the last finding stands
      if (got < 1000) throw new Error("find read " + got + " accounts");
      seen += got;
    }
    // what the last minute's reading still holds open stays, whatever this pass saw
    for (const p of this.open) found.add(p.key);
    this.keys = found; this.accounts = seen; this.foundAt = Date.now(); this.findMs = Date.now() - t0;
  }

  /** the open positions, whole, from our own node; the custodies' cumulative rates beside them */
  async follow() {
    const keys = [...this.keys];
    if (!keys.length) return;
    // eight calls of a hundred at a time: the whole set in under a second on our own node, and no burst
    const data: (Buffer | null)[] = [];
    for (let i = 0; i < keys.length; i += 800) data.push(...(await readAccounts(keys.slice(i, i + 800))));
    const read: { key: string; p: ReturnType<typeof readJupPosition> | null }[] = new Array(keys.length);
    for (let i = 0; i < keys.length; i++) {
      if ((i & 127) === 127) await new Promise<void>((r) => setImmediate(r));
      read[i] = { key: keys[i], p: data[i] ? readJupPosition(new Uint8Array(data[i]!)) : null };
    }
    const b58 = (b: Uint8Array) => bs58.encode(b);
    const custodies = [...new Set(read.filter((r) => r.p && r.p.sizeUsd > 0).map((r) => b58(r.p!.collateralCustody)))];
    const rates = new Map<string, bigint | null>();
    if (custodies.length) { const c = await readAccounts(custodies); custodies.forEach((k, i) => rates.set(k, c[i] ? readCumulativeRate(new Uint8Array(c[i]!)) : null)); }
    const open: JupOpen[] = [];
    for (const { key, p } of read) {
      // a key that did not answer keeps its place until the next finding; one that answered closed is dropped
      if (!p) continue;
      if (!(p.sizeUsd > 0) || !p.side) { this.keys.delete(key); continue; }
      const symbol = JUP_CUSTODY_SYMBOL[b58(p.custody)];
      if (!symbol) continue;
      const { liq, borrowUsd } = jupLiquidation(p, rates.get(b58(p.collateralCustody)) ?? null);
      open.push({ key, symbol, side: p.side, owner: b58(p.owner), entry: p.price, notional: p.sizeUsd, collateral: p.collateralUsd, liq, borrowUsd, updated: p.updateTime });
    }
    this.open = open; this.followedAt = Date.now();
  }

  status() { return { on: ON, open: this.open.length, accounts: this.accounts, foundAt: this.foundAt, followedAt: this.followedAt, findMs: this.findMs, error: this.error || this.followError }; }
}

export function jupLiq(): JupLiq {
  const j = shared("jupLiq", () => new JupLiq());
  j.start();
  return j;
}
