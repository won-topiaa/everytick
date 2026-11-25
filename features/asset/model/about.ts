/**
 * What an asset is and what its issuer can still do to it — the About panel.
 *
 * Two readings, both pure so they can be tested against real data:
 *  - `pickIdentity`: a row of Ticking's reviewed instrument list → who issues the token, its site, what it tracks,
 *    and that its identity was reviewed. Only identity is taken from that list; its prices are per raw unit for
 *    scaled tokens and can be stale, so price, cap and supply come from our own token data.
 *  - `readMint`: the token's mint account → the powers someone still holds over every holder: creating more,
 *    freezing an account, moving or burning anyone's tokens, charging a fee on transfers, pausing all transfers.
 *
 * Nothing here is a verdict. A tokenized share needs most of these powers to work at all; a memecoin with them is
 * another matter. The panel states what is so and who holds it.
 */
import { multAt, readUiScale } from "../../spot/model/uiscale.ts";

const ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const words = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[^\x20-\x7E]/g, "").replace(/\s+/g, " ").trim().slice(0, max) : "");
const pos = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);
const addr = (v: unknown) => (typeof v === "string" && ADDRESS.test(v) ? v : null);

// ---------- identity ----------

export interface Identity {
  name: string;
  category: string | null;
  issuer: string | null;
  /** full https address, and the host to show for it */
  website: string | null; site: string | null;
  /** X handle, without the @ */
  x: string | null;
  /** what a tokenized share tracks */
  underlying: { symbol: string; exchange: string | null } | null;
  /** day of Ticking's identity review (ISO date), when it gives one */
  reviewedAt: string | null;
  maxSupply: number | null;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
/** A row of Ticking's list for this mint → its identity; null when the row is not a reviewed Solana token of this mint. */
export function pickIdentity(row: unknown, mint: string): Identity | null {
  const r = row as any;
  if (!r || typeof r !== "object" || r.mint !== mint || r.network !== "solana" || r.verification?.status !== "reviewed") return null;
  const name = words(r.name, 60) || words(r.symbol, 20);
  if (!name) return null;
  let website: string | null = null, site: string | null = null, x: string | null = null;
  // a link is only shown when it is a plain https address; anything else in the field is not a link
  try {
    const u = new URL(String(r.website || ""));
    if (u.protocol === "https:" && u.hostname.includes(".") && !u.username && !u.password) { website = u.href; site = u.hostname.replace(/^www\./, ""); }
  } catch { /* no site */ }
  try {
    const u = new URL(String(r.x || ""));
    const handle = u.pathname.replace(/^\/+|\/+$/g, "");
    if (u.protocol === "https:" && /^(www\.)?(x|twitter)\.com$/.test(u.hostname) && /^[A-Za-z0-9_]{1,15}$/.test(handle)) x = handle;
  } catch { /* no account */ }
  const sym = words(r.underlying?.symbol, 12);
  const day = new Date(String(r.verification?.reviewed_at || r.reviewed_at || ""));
  return {
    name, website, site, x,
    category: words(r.category, 30) || null,
    issuer: words(r.issuer, 40) || null,
    underlying: /^[A-Z0-9.\-]{1,12}$/.test(sym) ? { symbol: sym, exchange: words(r.underlying?.exchange?.abbreviation, 20) || null } : null,
    reviewedAt: Number.isFinite(day.getTime()) ? day.toISOString().slice(0, 10) : null,
    maxSupply: pos(r.max_supply),
  };
}

// ---------- powers ----------

export type PowerKey = "mint" | "freeze" | "delegate" | "fee" | "pause" | "frozen" | "hook" | "fixed" | "scale" | "interest";
/** high: can take or lock what a holder has · mid: can change what it is worth or costs · ok: given up · info: just so */
export type PowerLevel = "high" | "mid" | "ok" | "info";
export interface Power { key: PowerKey; level: PowerLevel; label: string; value: string; /** who holds it */ by: string | null }
export interface MintRead { program: "spl" | "token-2022"; decimals: number; powers: Power[] }

const TOKEN_2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
/** the chain writes "no cap" as the largest 64-bit number; read as a float it is a little above this */
const NO_CAP = 1e19;
const pctOf = (bps: number) => (bps / 100).toFixed(bps % 100 === 0 ? 0 : bps % 10 === 0 ? 1 : 2) + "%";

/**
 * The mint account as the node returns it (getAccountInfo, jsonParsed) → who can still do what. `epoch` is the
 * chain's current epoch: a transfer fee is stored as an older and a newer rate with the epoch the newer one starts.
 * `now` (ms) decides which display multiplier is in force. Null when the account is not a token mint.
 */
export function readMint(account: unknown, epoch: number | null, now = Date.now()): MintRead | null {
  const a = account as any;
  const info = a?.data?.parsed?.info;
  if (!info || typeof info !== "object" || (a.owner !== TOKEN && a.owner !== TOKEN_2022) || a.data.parsed.type !== "mint") return null;
  const decimals = Number(info.decimals) || 0;
  const ext = new Map<string, any>();
  for (const e of Array.isArray(info.extensions) ? info.extensions : []) if (e && typeof e.extension === "string") ext.set(e.extension, e.state || {});
  const powers: Power[] = [];
  const mintBy = addr(info.mintAuthority), freezeBy = addr(info.freezeAuthority);
  powers.push(mintBy ? { key: "mint", level: "mid", label: "Create more tokens", value: "Yes", by: mintBy } : { key: "mint", level: "ok", label: "Create more tokens", value: "No, given up", by: null });
  powers.push(freezeBy ? { key: "freeze", level: "mid", label: "Freeze a holder's account", value: "Yes", by: freezeBy } : { key: "freeze", level: "ok", label: "Freeze a holder's account", value: "No, given up", by: null });

  const delegate = addr(ext.get("permanentDelegate")?.delegate);
  if (delegate) powers.push({ key: "delegate", level: "high", label: "Move or burn any holder's tokens", value: "Yes", by: delegate });

  const pause = ext.get("pausableConfig");
  if (pause?.paused === true) powers.push({ key: "pause", level: "high", label: "Transfers", value: "Paused now", by: addr(pause.authority) });
  else if (addr(pause?.authority)) powers.push({ key: "pause", level: "mid", label: "Pause all transfers", value: "Yes", by: addr(pause.authority) });

  if (ext.get("defaultAccountState")?.accountState === "frozen") powers.push({ key: "frozen", level: "high", label: "New holders start frozen", value: "Yes, until unfrozen", by: freezeBy });
  if (ext.has("nonTransferable")) powers.push({ key: "fixed", level: "high", label: "Can be transferred", value: "No", by: null });

  const fee = ext.get("transferFeeConfig");
  if (fee) {
    const newer = fee.newerTransferFee, older = fee.olderTransferFee;
    // the newer rate applies from its epoch on; without the current epoch the newer one is what holders are heading for
    const cur = epoch != null && older && Number(newer?.epoch) > epoch ? older : newer;
    const bps = Number(cur?.transferFeeBasisPoints) || 0, by = addr(fee.transferFeeConfigAuthority);
    const cap = Number(cur?.maximumFee);
    const capText = bps > 0 && Number.isFinite(cap) && cap > 0 && cap < NO_CAP ? ", at most " + (cap / 10 ** decimals).toLocaleString("en-US", { maximumFractionDigits: 4 }) + " tokens" : "";
    if (bps > 0) powers.push({ key: "fee", level: "mid", label: "Fee on every transfer", value: pctOf(bps) + capText + (by ? ", can be changed" : ", fixed"), by });
    else if (by) powers.push({ key: "fee", level: "info", label: "Fee on every transfer", value: "None now, can be set", by });
  }
  const hook = addr(ext.get("transferHook")?.programId);
  if (hook) powers.push({ key: "hook", level: "mid", label: "Every transfer runs a program", value: hook.slice(0, 4) + "…" + hook.slice(-4), by: addr(ext.get("transferHook")?.authority) });

  const scaleState = ext.get("scaledUiAmountConfig");
  if (scaleState) {
    const mult = multAt(readUiScale(a), now), by = addr(scaleState.authority);
    if (mult !== 1 || by) powers.push({ key: "scale", level: "info", label: "Balances are shown multiplied by", value: "×" + Number(mult.toFixed(6)) + (by ? ", can be changed" : ""), by });
  }
  const rate = Number(ext.get("interestBearingConfig")?.currentRate);
  if (Number.isFinite(rate) && rate !== 0) powers.push({ key: "interest", level: "info", label: "Shown balance grows by", value: pctOf(rate) + " a year", by: addr(ext.get("interestBearingConfig")?.rateAuthority) });
  return { program: a.owner === TOKEN_2022 ? "token-2022" : "spl", decimals, powers };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** "2026-11-04" → "4 Nov 2026" */
export function dayText(iso: string): string {
  const d = new Date(iso + "T00:00:00Z");
  return Number.isFinite(d.getTime()) ? d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : iso;
}
