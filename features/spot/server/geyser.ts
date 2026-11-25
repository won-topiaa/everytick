/**
 * Launch discovery straight from our node: a Yellowstone gRPC stream of every transaction that touches a
 * launchpad program. Any InitializeMint/InitializeMint2 inside such a transaction is a new token; we hand the
 * mint to the tokens registry the same slot it was created, long before any indexer lists it.
 *
 * Env: GEYSER_URL (http://node:10000), GEYSER_TOKEN (optional x-token).
 */
import { PublicKey } from "@solana/web3.js";

import { LAUNCHPADS, originOfMint } from "../model/launchinstruction.ts";
export { LAUNCHPADS };

const TOKEN_PROGRAMS = new Set(["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"]);

export interface Discovered { mint: string; launchpad: string; dev: string; slot: number; signature: string; time: number; decimals?: number; supply?: number; /** a LaunchLab launch's pool, read from its initialize instruction */ pool?: string }
type Listener = (d: Discovered) => void;
const listeners = new Set<Listener>();
let started = false;
let status: { connected: boolean; lastSlot: number; found: number; error: string | null } = { connected: false, lastSlot: 0, found: 0, error: null };

export function geyserStatus() { return { ...status, enabled: !!process.env.GEYSER_URL }; }
export function onDiscovered(fn: Listener) { listeners.add(fn); startGeyser(); return () => listeners.delete(fn); }

const b58 = (u: Uint8Array) => new PublicKey(u).toBase58();

export function startGeyser() {
  if (started || !process.env.GEYSER_URL) return;
  started = true;
  void run();
}

async function run() {
  const url = process.env.GEYSER_URL as string;
  for (;;) {
    try {
      const mod = await import("@triton-one/yellowstone-grpc");
      const Client = mod.default;
      const client = new Client(url, process.env.GEYSER_TOKEN || undefined, { grpcMaxDecodingMessageSize: 64 * 1024 * 1024, grpcHttp2KeepAliveInterval: 10_000 }, { backoff: { initialIntervalMs: 500, multiplier: 2, maxRetries: 1_000_000 }, policy: "NoReplay" });
      await client.connect();
      const request = {
        slots: {}, transactionsStatus: {}, blocks: {}, blocksMeta: {}, entry: {}, accountsDataSlice: [],
        transactions: { launch: { vote: false, failed: false, accountInclude: Object.keys(LAUNCHPADS), accountExclude: [], accountRequired: [] } },
        // every fungible mint account on the chain (SPL 82-byte mints; Token-2022 mints plain or with extensions)
        accounts: {
          mintsSpl: { account: [], owner: ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"], filters: [{ datasize: "82" }] },
          mints22: { account: [], owner: ["TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"], filters: [{ datasize: "82" }] },
          mints22x: { account: [], owner: ["TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"], filters: [{ memcmp: { offset: "165", bytes: new Uint8Array([1]) } }] },
        },
        commitment: mod.CommitmentLevel.PROCESSED,
      } as unknown as Parameters<typeof client.subscribeWithReconnect>[0];
      const stream = await client.subscribeWithReconnect(request);
      status = { ...status, connected: true, error: null };
      console.log("[geyser] connected " + url);
      await new Promise<void>((resolve) => {
        stream.on("data", (ev: { type: string; update?: { transaction?: { slot: string; transaction?: { signature: Uint8Array; transaction?: { message?: { accountKeys: Uint8Array[]; instructions: { programIdIndex: number; accounts: Uint8Array; data: Uint8Array }[] } }; meta?: { loadedWritableAddresses: Uint8Array[]; loadedReadonlyAddresses: Uint8Array[]; innerInstructions: { instructions: { programIdIndex: number; accounts: Uint8Array; data: Uint8Array }[] }[] } } } } }) => {
          if (ev.type !== "Update") return;
          const up = ev.update as { transaction?: Parameters<typeof handle>[0]; account?: { slot: string; account?: { pubkey: Uint8Array; owner: Uint8Array; data: Uint8Array; txnSignature?: Uint8Array } } } | undefined;
          try {
            if (up?.transaction) handle(up.transaction);
            else if (up?.account?.account) handleMint(up.account.account, Number(up.account.slot));
          } catch (e) { console.error("[geyser] parse " + String((e as Error).message)); }
        });
        stream.on("error", (e: Error) => { status = { ...status, connected: false, error: String(e.message || e) }; console.error("[geyser] stream error " + String(e.message || e)); resolve(); });
        stream.on("end", () => { status = { ...status, connected: false }; resolve(); });
      });
    } catch (e) {
      status = { ...status, connected: false, error: String((e as Error).message || e) };
      console.error("[geyser] " + status.error);
    }
    await new Promise((ok) => setTimeout(ok, 5000));
  }
}

function handle(tx: { slot: string; transaction?: { signature: Uint8Array; transaction?: { message?: { accountKeys: Uint8Array[]; instructions: { programIdIndex: number; accounts: Uint8Array; data: Uint8Array }[] } }; meta?: { loadedWritableAddresses: Uint8Array[]; loadedReadonlyAddresses: Uint8Array[]; innerInstructions: { instructions: { programIdIndex: number; accounts: Uint8Array; data: Uint8Array }[] }[] } } }) {
  const inner = tx.transaction;
  const msg = inner?.transaction?.message;
  if (!inner || !msg) return;
  const slot = Number(tx.slot);
  if (slot > status.lastSlot) status.lastSlot = slot;
  const keys = [...msg.accountKeys, ...(inner.meta?.loadedWritableAddresses || []), ...(inner.meta?.loadedReadonlyAddresses || [])].map(b58);
  const all = [...msg.instructions, ...(inner.meta?.innerInstructions || []).flatMap((x) => x.instructions)];
  for (const ix of all) {
    const program = keys[ix.programIdIndex];
    if (!TOKEN_PROGRAMS.has(program) || !ix.data.length) continue;
    const tag = ix.data[0];
    if (tag !== 0 && tag !== 20) continue; // InitializeMint / InitializeMint2
    const mint = keys[ix.accounts[0]];
    if (!mint) continue;
    const origin = originOfMint(keys, all, ix.accounts[0]);
    if (!origin) continue;
    const d: Discovered = { mint, ...origin, dev: keys[0], slot, signature: Buffer.from(inner.signature).toString("base64"), time: Date.now() };
    status.found += 1;
    for (const fn of listeners) fn(d);
  }
}

/** Bounded set of mints we have already looked at from the account stream. */
const seenMints = new Set<string>();
let mintUpdates = 0;
export function mintStreamStats() { return { seen: seenMints.size, updates: mintUpdates }; }

function handleMint(acc: { pubkey: Uint8Array; owner: Uint8Array; data: Uint8Array; txnSignature?: Uint8Array }, slot: number) {
  mintUpdates += 1;
  const data = acc.data;
  if (data.length < 82) return;
  // hot path (every mint write on the chain): dedupe on raw bytes, base58 only for first sightings
  const key = Buffer.from(acc.pubkey.buffer, acc.pubkey.byteOffset, acc.pubkey.byteLength).toString("latin1");
  if (seenMints.has(key)) return;
  if (seenMints.size > 400_000) { let i = 0; for (const k of seenMints) { seenMints.delete(k); if (++i > 200_000) break; } }
  seenMints.add(key);
  const mint = b58(acc.pubkey);
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const initialized = data[45] === 1;
  if (!initialized) return;
  const supply = Number(dv.getBigUint64(36, true));
  const decimals = data[44];
  if (decimals === 0 && supply <= 1) return; // NFT / pNFT
  const d: Discovered = { mint, launchpad: "", dev: "", slot, signature: acc.txnSignature ? Buffer.from(acc.txnSignature).toString("base64") : "", time: Date.now(), decimals, supply: supply / 10 ** decimals };
  for (const fn of listeners) fn(d);
}
