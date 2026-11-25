import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { LOCAL_LOGOS, logoSources } from "./marketlogos.ts";

test("the list of shipped logos is the folder", () => {
  const files = readdirSync(new URL("../../../public/logos/markets/", import.meta.url)).filter((f) => f.endsWith(".png")).map((f) => f.slice(0, -4)).sort();
  assert.deepEqual([...LOCAL_LOGOS].sort(), files);
});

test("a market we have no file for is asked from the venue first, and from nobody when the venue has none", () => {
  assert.deepEqual(logoSources("NVDA", "https://venue.example/nvda.svg"), ["/logos/markets/NVDA.png", "https://venue.example/nvda.svg"]);
  assert.deepEqual(logoSources("NEWLISTING", "https://venue.example/new.svg"), ["https://venue.example/new.svg"]);
  assert.deepEqual(logoSources("NEWLISTING", null), []);
  assert.deepEqual(logoSources("NEWLISTING", "javascript:alert(1)"), []);
  assert.deepEqual(logoSources("1000BONK", undefined).length <= 1, true);
});
