/**
 * The About panel's answer for one token: who it is (Ticking's reviewed list), what its issuer can still do
 * (its mint account, read from the chain), and the few figures that describe it (our own token data).
 *
 * The three are read side by side and none waits long for another: a part that cannot be had is absent from the
 * answer and the panel says so, rather than the whole answer failing. The mint account is kept five minutes per
 * token (permissions change rarely, and a change matters: it is not kept longer), the chain's epoch ten.
 */
import "server-only";
import { pickIdentity, readMint, type Identity, type MintRead } from "@/features/asset/model/about";
import { reviewedRow } from "../../charts/server/ticking";
import { tokenFacts } from "./research";
import { rpc } from "../../../lib/server/rpc";

export interface AboutFacts { mcap: number | null; fdv: number | null; circSupply: number | null; totalSupply: number | null; createdAt: number | null; launchpad: string | null; verified: boolean }
export interface About {
  mint: string;
  identity: Identity | null;
  /** the reviewed list was read: only then does a null identity mean "not on it" */
  identityKnown: boolean;
  /** null when the mint account could not be read (or is not a token) */
  token: MintRead | null;
  facts: AboutFacts | null;
  at: number;
}

const MINT_FRESH_MS = 5 * 60_000, KEEP = 500, EPOCH_FRESH_MS = 10 * 60_000, FACTS_WAIT_MS = 2000;
const accounts = new Map<string, { account: unknown; at: number }>();
const reading = new Map<string, Promise<unknown>>();
let epoch: { n: number; at: number } | null = null;

async function mintAccount(mint: string): Promise<unknown | null> {
  const have = accounts.get(mint);
  if (have && Date.now() - have.at < MINT_FRESH_MS) return have.account;
  let job = reading.get(mint);
  if (!job) {
    job = rpc<{ value: unknown }>("getAccountInfo", [mint, { encoding: "jsonParsed", commitment: "confirmed" }], 5000).then((r) => {
      accounts.delete(mint); accounts.set(mint, { account: r.value, at: Date.now() });
      if (accounts.size > KEEP) for (const k of accounts.keys()) { accounts.delete(k); if (accounts.size <= KEEP - 100) break; }
      return r.value;
    }).finally(() => reading.delete(mint));
    reading.set(mint, job);
  }
  // the node not answering: the last reading, if there is one, is better than none
  try { return await job; } catch { return have?.account ?? null; }
}
async function currentEpoch(): Promise<number | null> {
  if (epoch && Date.now() - epoch.at < EPOCH_FRESH_MS) return epoch.n;
  try {
    const r = await rpc<{ epoch: number }>("getEpochInfo", [{ commitment: "confirmed" }], 4000);
    if (Number.isFinite(r?.epoch)) epoch = { n: r.epoch, at: Date.now() };
  } catch { /* the last known epoch, or none: readMint then shows the newer fee */ }
  return epoch?.n ?? null;
}

export async function tokenAbout(mint: string): Promise<About> {
  const [who, account, ep, facts] = await Promise.all([
    reviewedRow(mint).catch(() => ({ row: null, known: false })),
    mintAccount(mint),
    currentEpoch(),
    Promise.race([tokenFacts(mint).catch(() => null), new Promise<null>((ok) => setTimeout(() => ok(null), FACTS_WAIT_MS))]),
  ]);
  return {
    mint, at: Date.now(),
    identity: pickIdentity(who.row, mint), identityKnown: who.known,
    token: readMint(account, ep),
    facts: facts ? { mcap: facts.mcap, fdv: facts.fdv, circSupply: facts.circSupply, totalSupply: facts.totalSupply, createdAt: facts.createdAt, launchpad: facts.launchpad, verified: facts.verified } : null,
  };
}
