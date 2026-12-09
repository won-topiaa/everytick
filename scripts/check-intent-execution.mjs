// Local browser regression: all APIs are fixtures; the wallet refuses signatures and builders return 422.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { viewAs } from "./feel-wallet.mjs";
import { compileUniversalIntent } from "../features/intent/model/universal-compiler.ts";
import { SOL_MINT } from "../features/wallet/model/send.ts";
import { USDC_MINT } from "../features/wallet/model/usdg.ts";

const origin = new URL(process.argv[2]).origin;
assert.equal(new URL(origin).hostname, "127.0.0.1");
const markets = [{ symbol: "ETH", mark: 3000 }, { symbol: "SOL", mark: 125 }];
const compile = (text) => compileUniversalIntent(text, { markets, lendPools: [], multiplyPools: [], predictEvents: [] });
const browser = await chromium.launch({ channel: "chrome" });
try {
  const context = await browser.newContext({ serviceWorkers: "block", bypassCSP: true });
  await viewAs(context, "11111111111111111111111111111111");
  await context.routeWebSocket("**/*", s => s.close());
  const quotes = [], orders = [], builds = [], compiles = [];
  await context.route("**/*", async r => {
    const req = r.request(), url = new URL(req.url()), path = url.pathname;
    if (url.origin !== origin) return r.abort();
    if (!path.startsWith("/api/")) return req.method() === "GET" ? r.continue() : r.abort();
    if (path === "/api/swap/txi/compile") { compiles.push(r); return; }
    if (path === "/api/swap/quote") {
      const q = Object.fromEntries(url.searchParams);
      quotes.push(q);
      return r.fulfill(q.in && q.out ? { json: { inputMint: q.in, outputMint: q.out, requested: q.amount,
        inAmount: q.amount, outAmount: "49000000", slippageBps: Number(q.slippageBps) } } : { status: 400, json: { error: "bad params" } });
    }
    if (path === "/api/tx" || path === "/api/swap/tx") {
      (path === "/api/tx" ? orders : builds).push(req.postDataJSON());
      return r.fulfill({ status: 422, json: { error: "Fixture stopped before building.", message: "Fixture stopped before building." } });
    }
    if (path === "/api/rpc") return r.fulfill({ json: { result: { value: [] } } });
    return r.fulfill({ status: 503, json: { error: "No fixture" } });
  });
  const page = await context.newPage();
  await page.clock.install();
  await page.goto(origin + "/intent", { waitUntil: "domcontentloaded" });
  await page.locator(".uim-connect").click();
  await page.getByRole("button", { name: "Viewer (test)" }).click();
  const input = page.locator(".uim-input"), exec = page.locator(".uim-exec");
  const submit = page.getByRole("button", { name: "Compile intent" });
  async function request(text, button = submit) {
    if (await input.inputValue() !== text) await input.fill(text);
    const got = page.waitForRequest(r => new URL(r.url()).pathname === "/api/swap/txi/compile");
    await button.click(); await got;
    while (!compiles.length) await new Promise(resolve => setTimeout(resolve, 10));
    return compiles.shift();
  }
  const eth = "ETH 5x long $300", sol = "sell SOL $50 spot, no leverage";
  const pending = await request(eth);
  const pendingBlocked = await exec.isDisabled();
  await pending.fulfill({ status: 503, json: { error: "Fixture unavailable" } });
  await page.waitForFunction(() => !document.querySelector(".uim-exec")?.disabled ||
    /retry live compile/i.test(document.querySelector(".uim-actions")?.textContent ?? ""));
  if (await exec.isEnabled()) { await exec.click(); await page.locator(".uim-result").waitFor(); }
  console.log("503:", { pendingBlocked, disabled: await exec.isDisabled(), prepared: orders.map(o => ({ mark: o.mark, quantity: o.quantity })) });
  const retry = page.getByRole("button", { name: /retry live compile/i });
  const hasRetry = await retry.count();
  const prior = await request(eth, hasRetry ? retry : submit);
  const latest = await request(sol);
  await latest.fulfill({ json: compile(sol) });
  await page.waitForFunction(() => document.querySelector(".uim-sentence")?.textContent.includes("$125"));
  await prior.fulfill({ json: compile(eth) });
  await exec.click(); await page.locator(".uim-result").waitFor();
  console.log("Sell:", quotes, "builders:", builds.length);
  assert.deepEqual(quotes, [{ in: SOL_MINT, out: USDC_MINT, amount: "400000000", slippageBps: "100" }]);
  assert.equal(builds.length, 1);
  assert.ok(pendingBlocked && hasRetry && orders.length === 0);
  await input.fill(eth);
  assert.equal(await exec.isEnabled(), false);
  await input.fill(sol);
  assert.equal(await exec.isEnabled(), false, "editing back must not restore the old plan");
  const malformed = await request(eth);
  await malformed.fulfill({ json: { tokens: [] } });
  await retry.waitFor(); assert.equal(await exec.isEnabled(), false);
  const good = await request(eth, retry);
  await good.fulfill({ json: compile(eth) });
  await exec.click(); await page.locator(".uim-result").waitFor();
  assert.deepEqual(orders.map(o => ({ mark: o.mark, quantity: o.quantity })), [{ mark: 3000, quantity: 0.5 }]);
  await page.clock.fastForward(31_000);
  await retry.waitFor();
  assert.equal(await exec.isEnabled(), false);
  console.log("Stale and malformed plans blocked; retried live ETH plan alone reached the mock order builder.");
} finally { await browser.close(); }
