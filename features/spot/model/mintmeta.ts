/**
 * Name, symbol and metadata URI stored on a Token-2022 mint itself (the TokenMetadata extension).
 * Launchpads that mint with Token-2022 put them there and create no Metaplex account, so this is the only
 * place a brand-new token's name can be read before any indexer has it.
 *
 * Layout: 82 bytes of mint, zero padding up to 165, one account-type byte (1 = mint), then extensions as
 * type u16 · length u16 · value. TokenMetadata is type 19: update authority (32) · mint (32) · name · symbol ·
 * uri, each a u32 length followed by UTF-8.
 */
export interface MintMeta { name: string; symbol: string; uri: string }
const TOKEN_METADATA = 19;

export function parseMintMeta(data: Uint8Array): MintMeta | null {
  if (data.length < 170 || data[165] !== 1) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let o = 166;
  while (o + 4 <= data.length) {
    const type = view.getUint16(o, true), len = view.getUint16(o + 2, true);
    const start = o + 4, end = start + len;
    if (end > data.length) return null;
    if (type === 0 && len === 0) return null;            // uninitialised tail
    if (type === TOKEN_METADATA) {
      let p = start + 64;
      const dec = new TextDecoder();
      const str = (): string | null => {
        if (p + 4 > end) return null;
        const n = view.getUint32(p, true); p += 4;
        if (n > 2048 || p + n > end) return null;
        const v = dec.decode(data.subarray(p, p + n)).replace(/\0+$/, "").trim(); p += n;
        return v;
      };
      const name = str(), symbol = str(), uri = str();
      return name == null || symbol == null || uri == null ? null : { name, symbol, uri };
    }
    o = end;
  }
  return null;
}

/**
 * Parses classic SPL Metaplex Token Metadata account (`metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s`).
 * Layout: key (1 byte = 4) + update_authority (32) + mint (32) + Borsh Data { name, symbol, uri }.
 */
export function parseMetaplexMeta(data: Uint8Array): MintMeta | null {
  if (data.length < 80 || data[0] !== 4) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const dec = new TextDecoder();
  let p = 65;
  const str = (maxLen: number): string | null => {
    if (p + 4 > data.length) return null;
    const n = view.getUint32(p, true);
    p += 4;
    if (n > maxLen || p + n > data.length) return null;
    const v = dec.decode(data.subarray(p, p + n)).replace(/\0+$/, "").trim();
    p += n;
    return v;
  };
  const name = str(128);
  const symbol = str(64);
  const uri = str(512);
  if (name == null || symbol == null || uri == null) return null;
  return { name, symbol, uri };
}
