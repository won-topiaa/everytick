import { createHash } from "node:crypto";
import bs58 from "bs58";
import { readWire } from "../../../lib/server/solana-wire.ts";

/** The linked wallet pays for both spot and perp orders prepared by the bot. */
export function orderReceipt(encoded: string, wallet: string, signed: boolean) {
  if (!encoded || encoded.length > 1644) return null;
  const wire = Buffer.from(encoded, "base64");
  if (wire.toString("base64") !== encoded) return null;
  const parsed = readWire(wire, signed);
  if (!parsed || parsed.tx.message.staticAccountKeys[0].toBase58() !== wallet) return null;
  return {
    digest: createHash("sha256").update(parsed.message).digest("hex"),
    signature: signed ? bs58.encode(parsed.tx.signatures[0]) : null,
  };
}

export function confirmation(status: { err: unknown; confirmationStatus?: string | null } | null) {
  if (!status || (status.confirmationStatus !== "confirmed" && status.confirmationStatus !== "finalized")) return null;
  return status.err === null ? "sent" : "failed";
}
