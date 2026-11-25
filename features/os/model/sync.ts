/**
 * Boards kept on an account, and how a device and the account agree.
 *
 * The account is a wallet. It proves itself with the free signature Points uses (no transaction), and the server
 * keeps that wallet's boards and nothing else: no email, no name. A board is stored as it is on the device.
 *
 * Agreement, per board (by its id):
 *   only on the device                      → it is sent to the account
 *   only on the account                     → the device takes it
 *   on both                                 → the one changed later wins (the account's on a tie)
 *   deleted on the account                  → the device drops it, unless it was changed here after the deletion
 * A deletion is kept on the account as a mark, so a second device that still has the board does not bring it back.
 *
 * Whatever arrives at the server is made safe first (`cleanBoard`): a stored board is later drawn in someone's
 * browser, so only the fields a board has, of the kinds and sizes a board can have, are kept.
 */
import type { Widget, Workspace } from "../../workspace/model.ts";

export const MAX_BOARDS = 24, MAX_BLOCKS = 40, MAX_BYTES = 48_000;
export interface Kept { id: string; name: string; updatedAt: number; deleted: boolean; body: Workspace | null }

const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
const int = (v: unknown, lo: number, hi: number) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= lo && n <= hi ? n : null; };
const ID = /^ws-[a-z0-9]{3,24}$/, BLOCK_ID = /^[a-z0-9-]{1,32}$/i, GROUPS = ["a", "b", "c", "d"] as const;

export function cleanBoard(raw: unknown, kinds: readonly string[], cols = 24): Workspace | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const id = str(r.id, 40), name = str(r.name, 40).trim();
  if (!ID.test(id) || !name || !Array.isArray(r.widgets) || r.widgets.length > MAX_BLOCKS) return null;
  const widgets: Widget[] = [], seen = new Set<string>();
  for (const w0 of r.widgets) {
    const w = (w0 || {}) as Record<string, unknown>;
    const wid = str(w.id, 32), kind = str(w.kind, 24);
    const x = int(w.x, 0, cols - 1), y = int(w.y, 0, 2000), ww = int(w.w, 1, cols), h = int(w.h, 1, 80);
    if (!BLOCK_ID.test(wid) || seen.has(wid) || !kinds.includes(kind) || x == null || y == null || ww == null || h == null || x + ww > cols) return null;
    seen.add(wid);
    const out: Widget = { id: wid, kind: kind as Widget["kind"], x, y, w: ww, h, link: (GROUPS as readonly string[]).includes(String(w.link)) ? (w.link as Widget["link"]) : null };
    if (typeof w.symbol === "string" && w.symbol) out.symbol = w.symbol.slice(0, 64);
    if (w.props && typeof w.props === "object" && !Array.isArray(w.props)) {
      // a block's own settings: plain values only, and not much of them
      const props: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(w.props as Record<string, unknown>).slice(0, 12)) if (typeof v === "string" ? v.length <= 4000 : typeof v === "number" ? Number.isFinite(v) : typeof v === "boolean") props[k.slice(0, 32)] = v;
      if (Object.keys(props).length) out.props = props;
    }
    widgets.push(out);
  }
  const l = (r.links && typeof r.links === "object" ? r.links : {}) as Record<string, unknown>;
  const links = Object.fromEntries(GROUPS.map((g) => [g, str(l[g], 64) || { a: "SOL", b: "BTC", c: "ETH", d: "HYPE" }[g]])) as Workspace["links"];
  const now = Date.now(), created = int(r.createdAt, 0, now + 86_400_000), updated = int(r.updatedAt, 0, now + 86_400_000);
  const board: Workspace = { id, name, widgets, links, template: typeof r.template === "string" ? r.template.slice(0, 40) : null, createdAt: created ?? now, updatedAt: updated ?? now };
  return JSON.stringify(board).length > MAX_BYTES ? null : board;
}

export interface Agreed {
  /** the device's boards afterwards, in the device's order with the account's new ones after */
  boards: Workspace[];
  /** boards to send to the account */
  send: Workspace[];
  /** ids the device drops */
  drop: string[];
}

export function agree(device: Workspace[], account: Kept[]): Agreed {
  const there = new Map(account.map((k) => [k.id, k]));
  const boards: Workspace[] = [], send: Workspace[] = [], drop: string[] = [];
  for (const b of device) {
    const k = there.get(b.id);
    if (!k) { boards.push(b); send.push(b); continue; }
    if (k.deleted || !k.body) { if (b.updatedAt > k.updatedAt) { boards.push(b); send.push(b); } else drop.push(b.id); continue; }
    if (b.updatedAt > k.updatedAt) { boards.push(b); send.push(b); } else boards.push(k.body);
  }
  const here = new Set(device.map((b) => b.id));
  for (const k of account) if (!here.has(k.id) && !k.deleted && k.body) boards.push(k.body);
  return { boards: boards.slice(0, MAX_BOARDS), send, drop };
}
