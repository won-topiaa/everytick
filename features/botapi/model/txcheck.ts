/**
 * What /api/tx/v1/send checks before it puts a transaction on our sender: that the key's own wallet pays for it
 * (the first account of the message). Without this, a key would turn our sender into a free relay for anyone's
 * transactions. Read from the wire format directly, so the check costs no library and no RPC.
 *
 * Wire format: compact-u16 signature count, 64 bytes per signature, then the message. A versioned message starts
 * with a byte whose top bit is set; then 3 header bytes, a compact-u16 key count and 32 bytes per key.
 */

function compactU16(b: Uint8Array, at: number): [number, number] | null {
  let value = 0, shift = 0, i = at;
  for (let n = 0; n < 3; n++) {
    if (i >= b.length) return null;
    const byte = b[i++];
    value |= (byte & 0x7f) << shift;
    if (!(byte & 0x80)) return [value, i];
    shift += 7;
  }
  return null;
}

export type TxRead = { ok: true; feePayer: Uint8Array; signed: boolean; signers: { key: Uint8Array; signed: boolean }[] } | { ok: false; message: string };

export function readTx(raw: Uint8Array): TxRead {
  const sigs = compactU16(raw, 0);
  if (!sigs || sigs[0] < 1 || sigs[0] > 12) return { ok: false, message: "This is not a Solana transaction." };
  const [count, after] = sigs;
  const msg = after + count * 64;
  if (msg + 4 > raw.length) return { ok: false, message: "This is not a Solana transaction." };
  let i = msg;
  if (raw[i] & 0x80) i += 1; // versioned
  const required = raw[i];
  i += 3; // header
  const keys = compactU16(raw, i);
  if (!keys || keys[0] < 1 || keys[1] + 32 > raw.length) return { ok: false, message: "This is not a Solana transaction." };
  const feePayer = raw.slice(keys[1], keys[1] + 32);
  const signed = raw.slice(after, after + 64).some((x) => x !== 0);
  // the first `required` keys sign, in the order of the signatures
  const signers: { key: Uint8Array; signed: boolean }[] = [];
  for (let k = 0; k < Math.min(required, count, keys[0]); k++) {
    signers.push({ key: raw.slice(keys[1] + 32 * k, keys[1] + 32 * (k + 1)), signed: raw.slice(after + 64 * k, after + 64 * (k + 1)).some((x) => x !== 0) });
  }
  return { ok: true, feePayer, signed, signers };
}
