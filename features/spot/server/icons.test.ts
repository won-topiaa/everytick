import { test } from "node:test";
import assert from "node:assert/strict";
import { candidates } from "./icons.ts";

test("an icon wrapped in a Google Lens link is fetched from the picture inside it", () => {
  const lens = "https://lens.google.com/uploadbyurl?url=https://gmgn.ai/external-res/83c06a623ad7dbee340f2ba620756bf0_v2.webp";
  assert.deepEqual(candidates(lens), ["https://gmgn.ai/external-res/83c06a623ad7dbee340f2ba620756bf0_v2.webp", lens]);
  assert.deepEqual(candidates("https://example.com/a.png"), ["https://example.com/a.png"]);
  assert.equal(candidates("ipfs://bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy")[0].startsWith("https://pump.mypinata.cloud/ipfs/"), true);
});
test("a CID served from a subdomain gateway (a closed one too) is asked of the gateways that work", () => {
  const c = candidates("https://bafkreig55mf3lazzbgndiqyqvdmchdsykvvebww7cqlws6ywgog5xfdzta.ipfs.nftstorage.link/");
  assert.ok(c[0].startsWith("https://pump.mypinata.cloud/ipfs/bafkreig55mf3lazzbgndiqyqvdmchdsykvvebww7cqlws6ywgog5xfdzta/"));
  assert.ok(c.includes("https://ipfs.io/ipfs/bafkreig55mf3lazzbgndiqyqvdmchdsykvvebww7cqlws6ywgog5xfdzta/"));
});
