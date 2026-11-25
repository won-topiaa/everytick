import { activeSession, type Session } from "./orders";

export async function signFunded(tx: string, owner: string, session: Session | null, sign: (wire: Uint8Array) => Promise<Uint8Array>, current: () => boolean) {
  const { Keypair, VersionedTransaction } = await import("@solana/web3.js");
  const decoded = VersionedTransaction.deserialize(Uint8Array.from(atob(tx), c => c.charCodeAt(0)));
  const keys = decoded.message.staticAccountKeys.slice(0, decoded.message.header.numRequiredSignatures).map(k => k.toBase58());
  if (keys[0] !== owner || keys.length !== (session ? 2 : 1) || (session && keys[1] !== session.pub))
    throw Error("Unexpected signers. Refresh the order.");
  const check = () => {
    if (!current() || (session && activeSession(owner)?.pub !== session.pub)) throw Error("The ticket or wallet changed. Review the order again.");
  };
  check();
  const signed = VersionedTransaction.deserialize(await sign(decoded.serialize()));
  check();
  const original = decoded.message.serialize(), returned = signed.message.serialize();
  if (original.length !== returned.length || !original.every((byte, i) => byte === returned[i])) throw Error("The wallet returned a different transaction.");
  if (session) signed.sign([Keypair.fromSecretKey(Uint8Array.from(session.secret))]);
  return signed.serialize();
}
