import { VersionedTransaction } from "@solana/web3.js";
import { verifyEd25519 } from "../../features/points/server/auth.ts";

export function readWire(wire: Uint8Array, requireSignatures: boolean) {
  if (!wire.length || wire.length > 1232) return null;
  try {
    const tx = VersionedTransaction.deserialize(wire);
    const required = tx.message.header.numRequiredSignatures;
    const keys = tx.message.staticAccountKeys;
    if (!required || required > keys.length || tx.signatures.length !== required) return null;
    if (!Buffer.from(tx.serialize()).equals(wire)) return null;
    const message = tx.message.serialize();
    if (requireSignatures && !tx.signatures.every((sig, i) => verifyEd25519(message, sig, keys[i].toBytes()))) return null;
    return { tx, message };
  } catch { return null; }
}
