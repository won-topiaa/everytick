import { activeSession, type Session } from "./orders";

const ALLOWED_WALLET_INJECTED = new Set([
  "ComputeBudget111111111111111111111111111111",
  "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95", // Lighthouse wallet guard
]);

export async function signFunded(
  tx: string,
  owner: string,
  session: Session | null,
  sign: (wire: Uint8Array) => Promise<Uint8Array>,
  current: () => boolean,
  sponsor?: string | null,
) {
  const { Keypair, VersionedTransaction } = await import("@solana/web3.js");
  const decoded = VersionedTransaction.deserialize(Uint8Array.from(atob(tx), c => c.charCodeAt(0)));
  const keys = decoded.message.staticAccountKeys.slice(0, decoded.message.header.numRequiredSignatures).map(k => k.toBase58());
  const expected = [...(sponsor ? [sponsor] : []), owner, ...(session ? [session.pub] : [])];
  if (keys.length !== expected.length || expected.some((k, i) => keys[i] !== k))
    throw Error("Unexpected signers. Refresh the order.");
  const check = () => {
    if (!current() || (session && activeSession(owner)?.pub !== session.pub)) throw Error("The ticket or wallet changed. Review the order again.");
  };
  check();
  const signed = VersionedTransaction.deserialize(await sign(decoded.serialize()));
  check();
  const original = decoded.message.serialize(), returned = signed.message.serialize();
  const identical = original.length === returned.length && original.every((byte, i) => byte === returned[i]);
  if (!identical) {
    if (sponsor) throw Object.assign(new Error("The wallet modified a gas-sponsored transaction. Try again."), { code: "sponsored-mutated" });
    // Wallets (Phantom, Backpack, Solflare) routinely adjust ComputeBudget or append Lighthouse guard instructions.
    const retKeys = signed.message.staticAccountKeys.map(k => k.toBase58());
    if (retKeys[0] !== owner) throw Error("The wallet returned a different transaction.");
    const sigOf = (msg: typeof decoded.message) => msg.compiledInstructions
      .map(ix => ({ prog: msg.staticAccountKeys[ix.programIdIndex]?.toBase58() || "", data: ix.data }))
      .filter(ix => !ALLOWED_WALLET_INJECTED.has(ix.prog));
    const origCore = sigOf(decoded.message), retCore = sigOf(signed.message);
    const sameCore = origCore.length === retCore.length && origCore.every((a, i) =>
      a.prog === retCore[i].prog && a.data.length === retCore[i].data.length && a.data.every((b, j) => b === retCore[i].data[j]));
    if (!sameCore) throw Error("The wallet returned a different transaction.");
  } else if (sponsor && signed.signatures[0].every(b => b === 0)) {
    // Preserve sponsor's partial signature if the wallet only filled the user slot.
    signed.signatures[0] = decoded.signatures[0];
  }
  if (session) signed.sign([Keypair.fromSecretKey(Uint8Array.from(session.secret))]);
  return signed.serialize();
}
