/**
 * Talk: a room for every token and every perp market, the way a brokerage keeps a board for each stock. Anyone
 * signed in with a wallet can post; each post carries what the wallet held of that token when it was written,
 * read from the chain on our side (never claimed by the poster).
 *
 * Memecoin boards are where scam links and paid promotion go first, and one of them on our pages is enough for a
 * wallet to mark the whole site as phishing. So a post is words only: no links, no addresses, no handles to move
 * the talk elsewhere; and three reports from different wallets hide it. Shared by server and browser; nothing here
 * reaches the network.
 */
export const MAX_LEN = 500;
/** posts a wallet may make: one every 20 seconds, 30 a day */
export const GAP_MS = 20_000, DAY_LIMIT = 30;
/** reports from different wallets that hide a post until it is looked at */
export const HIDE_AT = 3;

/** A room: a token by its mint ("t:<mint>"), a perp market by its symbol ("m:<SYMBOL>"). */
export function roomOf(kind: "token" | "market", id: string): string | null {
  if (kind === "token") return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(id) ? "t:" + id : null;
  const s = id.trim().toUpperCase();
  return /^[A-Z0-9]{1,15}$/.test(s) ? "m:" + s : null;
}
export const isRoom = (r: unknown): r is string => typeof r === "string" && (/^t:[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(r) || /^m:[A-Z0-9]{1,15}$/.test(r));

/** Spaces and blank lines as a person meant them: no more than one blank line, nothing at either end. */
export function tidy(body: string): string {
  return body.replace(/\r\n?/g, "\n").replace(/[​-‏⁠﻿]/g, "").replace(/[ \t]+/g, " ").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

const LINK = /\b(https?:\/\/|www\.)|\b[a-z0-9-]{2,}\.(com|xyz|io|fun|app|net|org|gg|me|co|so|ai|finance|site|live|pro|top|club|vip|cc|ly|link|to)\b|\bt\.me\b|\bdiscord\.(gg|com)\b/i;
const ADDRESS = /\b[1-9A-HJ-NP-Za-km-z]{32,44}\b|\b0x[a-fA-F0-9]{40}\b/;
// \b is an ASCII boundary, so the Korean words are matched on their own
const HANDLE = /(^|\s)@[A-Za-z0-9_]{3,}|\b(dm|telegram|whatsapp|kakao)\b|카톡|텔레그램|텔레방|오픈채팅|오픈톡|디엠/i;
const SEED = /\b(seed phrase|private key|recovery phrase|secret phrase)\b|시드\s*문구|개인\s*키|복구\s*문구/i;

/** Why a post cannot go up, in words for the person writing it; null when it can. */
export function refusePost(body: string): string | null {
  const t = tidy(body);
  if (!t) return "Write something first.";
  if (t.length > MAX_LEN) return "Keep it under " + MAX_LEN + " characters.";
  if (LINK.test(t)) return "Links can't be posted here. Say it in words.";
  if (ADDRESS.test(t)) return "Addresses can't be posted here: they are how scams start.";
  if (HANDLE.test(t)) return "Handles and invitations to other chats can't be posted here.";
  if (SEED.test(t)) return "Never share or ask for a wallet's secret words.";
  return null;
}

export interface Post { id: number; room: string; wallet: string; body: string; at: number; likes: number; liked: boolean; mine: boolean; held: number | null; heldUsd: number | null }
/** "7xKX…a9F2": a wallet as the board shows it. */
export const shortWallet = (w: string) => (w.length > 10 ? w.slice(0, 4) + "…" + w.slice(-4) : w);
/** "just now", "4m", "3h", "Nov 15": how long ago, in the board's own words. */
export function ago(at: number, now = Date.now()): string {
  const s = Math.max(0, Math.floor((now - at) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return Math.floor(s / 60) + "m";
  if (s < 86_400) return Math.floor(s / 3600) + "h";
  return new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}
/** The holding badge: nothing under a dollar, then compact dollars. */
export function heldBadge(usd: number | null): string | null {
  if (usd == null || !(usd >= 1)) return null;
  const v = usd >= 1e6 ? (usd / 1e6).toFixed(1) + "M" : usd >= 1e3 ? (usd / 1e3).toFixed(usd >= 1e4 ? 0 : 1) + "K" : usd.toFixed(0);
  return "Holds $" + v;
}
