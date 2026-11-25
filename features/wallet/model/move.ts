/**
 * A followed wallet's move as the screen holds and says it. Apart from the transaction reader (watch.ts) so the
 * page's alerts, which only say moves, do not carry the reader and its parser into the first load.
 */
export type MoveKind = "bought" | "sold" | "swapped" | "received" | "sent";
export interface WalletMove {
  wallet: string; sig: string; slot: number; time: number; kind: MoveKind;
  /** the token the move is about (not SOL or a dollar) */
  mint: string | null; amount: number;
  /** what was paid or received for it: SOL (native and wrapped together) and dollars, signed from the wallet's side */
  sol: number; usd: number;
  /** for a swap between two tokens: the other one */
  other: { mint: string; amount: number } | null;
}

/** The alert's words: "Ansem bought 1.2M BONK for 3.4 SOL". `sym` names a mint; `fmt` writes an amount. */
export function moveWords(m: WalletMove, who: string, sym: (mint: string) => string, fmt: (n: number) => string): string {
  const paid = (v: number, u: number) => [v ? fmt(Math.abs(v)) + " SOL" : "", u ? "$" + fmt(Math.abs(u)) : ""].filter(Boolean).join(" and ");
  if (m.kind === "bought") return `${who} bought ${fmt(m.amount)} ${sym(m.mint!)}` + (paid(m.sol, m.usd) ? " for " + paid(m.sol, m.usd) : "");
  if (m.kind === "sold") return `${who} sold ${fmt(m.amount)} ${sym(m.mint!)}` + (paid(m.sol, m.usd) ? " for " + paid(m.sol, m.usd) : "");
  if (m.kind === "swapped") return `${who} swapped ${fmt(m.other!.amount)} ${sym(m.other!.mint)} for ${fmt(m.amount)} ${sym(m.mint!)}`;
  const what = m.mint ? fmt(m.amount) + " " + sym(m.mint) : paid(m.sol, m.usd);
  return `${who} ${m.kind} ${what}`;
}
