import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spotQuoteRequest } from "../model/spot-quote.ts";
import type { CompiledUniversalIntent } from "../model/universal-compiler.ts";

test("worker compile reads web prices, never its unpriced disk hub or an expired web snapshot", async (t) => {
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const fixtures: Record<string, string> = {
    "server-only": "",
    "@/features/intent/server/token": "export const resolveSpotToken = async () => null;",
    "@/features/earn/server/lend/all": "export const earnBook = async () => ({ stake: [{ id: 'jitosol', symbol: 'JitoSOL', apy: 0.075 }] });",
    "@/features/earn/server/multipool": "export const listMultiPoolAtomicMarkets = async () => [{ protocol: 'kamino', symbol: 'JitoSOL', maxLeverage: 5 }];",
    "@/features/predict/server/events": "export const getPredictEvents = async () => ({ events: [] });",
    "@/lib/server/ratelimit": "export const allow = () => true; export const clientIp = () => 'test';",
  };
  const hook = registerHooks({
    resolve(spec, ctx, next) {
      if (spec in fixtures) return { url: "data:text/javascript," + encodeURIComponent(fixtures[spec]), shortCircuit: true };
      const base = spec.startsWith("@/") ? join(root, spec.slice(2))
        : spec.startsWith(".") && ctx.parentURL?.startsWith("file:") ? fileURLToPath(new URL(spec, ctx.parentURL)) : null;
      if (base === join(root, "features/perps/server/live")) {
        return { url: "data:text/javascript," + encodeURIComponent("export const live = () => ({ list: () => [{ symbol: 'SOL', mark: 0 }] }); export const matchSymbol = s => s;"), shortCircuit: true };
      }
      if (base) {
        const file = [base, base + ".ts", join(base, "index.ts")].find((f) => existsSync(f) && f.endsWith(".ts"));
        if (file) return { url: pathToFileURL(file).href, shortCircuit: true };
      }
      return next(spec, ctx);
    },
  });
  t.after(() => hook.deregister());
  const oldRole = process.env.ET_ROLE;
  process.env.ET_ROLE = "worker";
  t.after(() => { if (oldRole === undefined) delete process.env.ET_ROLE; else process.env.ET_ROLE = oldRole; });
  let now = Date.now(), price = 125, status = 200, reads = 0;
  t.mock.method(Date, "now", () => now);
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request) => {
    assert.equal(String(url), (process.env.WEB_URL || "http://127.0.0.1:3110").replace(/\/$/, "") + "/api/live/markets");
    reads++;
    return Response.json({ markets: [{ symbol: "SOL", mark: price, maxLeverage: 25 }] }, { status });
  });
  const { POST } = await import("../../../app/api/swap/txi/compile/route.ts");
  const compile = (text: string) => POST(new Request("http://localhost/api/swap/txi/compile", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }),
  }));
  const sell = async () => {
    const r = await compile("sell SOL $50 spot, no leverage");
    assert.equal(r.status, 200);
    return await r.json() as CompiledUniversalIntent;
  };
  const plan = await sell();
  assert.equal(reads, 1, "cold worker awaits web, without warming /api/live/markets on the worker");
  assert.equal(plan.execution.spotPriceUsd, 125);
  assert.equal(plan.execution.amount, 50);
  assert.equal(plan.execution.unit, "USDC");
  assert.deepEqual(spotQuoteRequest(plan.execution, plan.execution.amount), {
    inputMint: "So11111111111111111111111111111111111111112",
    outputMint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    amount: "400000000", slippageBps: 100,
  });
  const trigger = await compile("$68 오면 SOL 5배 롱 $300");
  assert.equal(trigger.status, 200);
  assert.equal((await trigger.json()).execution.route, "perp_price_trigger");
  const pipeline = await compile("buy SOL $500 then stake JitoSOL then loop 3x");
  assert.equal(pipeline.status, 200);
  assert.deepEqual((await pipeline.json()).steps.map((s: CompiledUniversalIntent) => s.execution.route),
    ["spot_swap", "lend_txl", "multiply_open"]);

  now += 13_000;
  status = 503;
  const failed = await compile("sell SOL $50 spot, no leverage");
  assert.equal(failed.status, 503, "an expired cached price cannot make an unavailable web feed executable");
  assert.deepEqual(await failed.json(), { error: "Live market or route details are unavailable. Retry the compile." });
  status = 200;
  price = 100;
  assert.equal(spotQuoteRequest((await sell()).execution, 50).amount, "500000000", "recovery uses the new mark");
});
