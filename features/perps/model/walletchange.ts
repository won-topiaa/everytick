/**
 * What a wallet changed in a transaction it was asked to sign, said by program (owner, 29 Nov 2026: Phoenix refused
 * the Margin account opening with unexpected_register_trader_instruction; a wallet guard's own instructions cause that).
 * Pure: the instructions before and after signing in, a short line out.
 */
/** Known programs by name, for saying what a wallet added to or took from a transaction. */
const PROGRAM_NAMES: Record<string, string> = {
  ComputeBudget111111111111111111111111111111: "compute budget",
  "11111111111111111111111111111111": "system",
  L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95: "Lighthouse (wallet guard)",
  MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr: "memo",
  Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo: "memo",
  EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih: "Phoenix",
};
const programName = (id: string) => PROGRAM_NAMES[id] ?? id.slice(0, 6) + "…";
/** What the wallet added or removed, by program, in order of first appearance: "added Lighthouse (wallet guard) ×2". */
export function walletChange(before: { programId: { toBase58(): string } }[], after: { programId: { toBase58(): string } }[]): string {
  const count = (ixs: { programId: { toBase58(): string } }[]) => ixs.reduce((m, ix) => { const k = programName(ix.programId.toBase58()); m.set(k, (m.get(k) ?? 0) + 1); return m; }, new Map<string, number>());
  const a = count(before), b = count(after), parts: string[] = [];
  for (const [k, n] of b) if (n > (a.get(k) ?? 0)) parts.push(`added ${k}${n - (a.get(k) ?? 0) > 1 ? " ×" + (n - (a.get(k) ?? 0)) : ""}`);
  for (const [k, n] of a) if (n > (b.get(k) ?? 0)) parts.push(`removed ${k}${n - (b.get(k) ?? 0) > 1 ? " ×" + (n - (b.get(k) ?? 0)) : ""}`);
  const order = (ixs: { programId: { toBase58(): string } }[]) => ixs.map((ix) => programName(ix.programId.toBase58())).join(", ");
  return parts.length ? parts.join(", ") : `reordered or edited (${order(after)})`;
}

