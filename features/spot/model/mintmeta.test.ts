import test from "node:test";
import assert from "node:assert/strict";
import { parseMintMeta } from "./mintmeta.ts";

function mint(exts: { type: number; value: Uint8Array }[]) {
  const size = 166 + exts.reduce((s, e) => s + 4 + e.value.length, 0);
  const buf = new Uint8Array(size), view = new DataView(buf.buffer);
  buf[165] = 1;
  let o = 166;
  for (const e of exts) { view.setUint16(o, e.type, true); view.setUint16(o + 2, e.value.length, true); buf.set(e.value, o + 4); o += 4 + e.value.length; }
  return buf;
}
function meta(name: string, symbol: string, uri: string) {
  const enc = new TextEncoder(), parts = [name, symbol, uri].map((s) => enc.encode(s));
  const v = new Uint8Array(64 + parts.reduce((s, p) => s + 4 + p.length, 0)), view = new DataView(v.buffer);
  let o = 64;
  for (const p of parts) { view.setUint32(o, p.length, true); v.set(p, o + 4); o += 4 + p.length; }
  return v;
}

test("reads name, symbol and uri from the metadata extension, after other extensions", () => {
  const data = mint([{ type: 18, value: new Uint8Array(64) }, { type: 19, value: meta("Doomed Yeti", "DOOYET", "https://x.test/m.json") }]);
  assert.deepEqual(parseMintMeta(data), { name: "Doomed Yeti", symbol: "DOOYET", uri: "https://x.test/m.json" });
});

test("non-ASCII names survive", () => {
  assert.equal(parseMintMeta(mint([{ type: 19, value: meta("머스크", "머스크", "") }]))?.name, "머스크");
});

test("a plain mint, a token account, a truncated extension: null, never a throw", () => {
  assert.equal(parseMintMeta(new Uint8Array(82)), null);
  const acct = mint([{ type: 19, value: meta("a", "b", "c") }]); acct[165] = 2;
  assert.equal(parseMintMeta(acct), null);
  const cut = mint([{ type: 19, value: meta("Name", "SYM", "uri") }]).subarray(0, 240);
  assert.equal(parseMintMeta(cut), null);
  assert.equal(parseMintMeta(mint([{ type: 18, value: new Uint8Array(64) }])), null);
});
