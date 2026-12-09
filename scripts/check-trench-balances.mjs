// Against a loopback terminal only. All API and socket traffic is intercepted; no transaction is built.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { viewAs } from "./feel-wallet.mjs";
import { USDC_MINT as usdc, USDG_MINT as usdg } from "../features/wallet/model/usdg.ts";

const origin = new URL(process.argv[2] || "http://127.0.0.1:3100").origin;
assert.equal(new URL(origin).hostname, "127.0.0.1");
const owner = "11111111111111111111111111111111";
const mint = "XsNVDA111111111111111111111111111111111111";
const off = "OfList111111111111111111111111111111111111";
const listed = "Listed1111111111111111111111111111111111111";
const stock = { mint, symbol: "NVDAx", ticker: "NVDA", name: "NVIDIA xStock", company: "NVIDIA", decimals: 8,
  multiplier: 1.0025, program: "token-2022", price: 185, liquidity: 1e7, volume24h: 1e7, verified: true, socials: {}, flags: [] };
const rule = { id: "fixture-stop", owner, mint: off, symbol: "OFF", decimals: 6, status: "armed", preset: "custom",
  payoutUnit: "USD", entryPrice: 100, entryAmount: 1, remainingAmount: 1, peakPrice: 100, slPct: 10, trailingPct: 0, tpLevels: [] };
const browser = await chromium.launch({channel: "chrome"});
const ctx = await browser.newContext({serviceWorkers: "block", viewport: {width: 1440, height: 900}});
await viewAs(ctx, owner);
await viewAs(ctx, usdc, "Second viewer");
await ctx.addInitScript(({ rule, listed }) => {
  localStorage.setItem("et-product-tour-v1", "done");
  localStorage.setItem("et-trench-tpsl-rules-v1", JSON.stringify([rule, { ...rule, id:"listed-stop", mint:listed, symbol:"LIST" }]));
}, { rule, listed });
let reads = 0, holdingsReads = 0, down = false, autoQuotes = 0, listedQuotes = 0;
const quotes = [], builds = [], unexpectedWrites = [];
await ctx.routeWebSocket("**/*", s => s.close());
await ctx.route("**/*", async r => {
  const req = r.request(), u = new URL(req.url()), p = u.pathname;
  if (u.origin !== origin) return r.abort();
  if (!p.startsWith("/api/")) return req.method() === "GET" ? r.continue() : r.abort();
  const json = (v, status = 200) => r.fulfill({ json:v, status });
  if (p === "/api/tokens/stocks") return json({companies:[stock, { ...stock, mint:listed, symbol:"LIST", ticker:"LIST", price:80 }],sectors:[]});
  if (p === "/api/tokens/"+mint) return json(stock);
  if (p === "/api/tokens/"+off) { reads++; return reads <= 2 ? json({mint:off, price:reads === 1 ? 100 : 80}) : json({error:"Unavailable"},503); }
  if (p.endsWith("/stream")) return r.fulfill({contentType:"text/event-stream",body:": fixture\n\n"});
  if (p === "/api/wallet/sol") return json({sol:2});
  if (p === "/api/wallet/holdings") {
    holdingsReads++;
    // A stale 200 payload for the wrong owner must not populate the newly connected wallet.
    return down ? json({error:"The token index is temporarily unavailable."},503) : json({owner,sol:2,phoenixUsdc:0,rows:[
      {mint:usdg,amount:100,usd:100,raw:"100000000",token:{mint:usdg,symbol:"USDG",decimals:6}},
      {mint,amount:1.0025,usd:185,raw:"100000000",token:stock},
      {mint:off,amount:1,usd:100,raw:"1000000",token:{mint:off,symbol:"OFF",decimals:6}},
      {mint:listed,amount:1,usd:80,raw:"1000000",token:{mint:listed,symbol:"LIST",decimals:6}},
    ]});
  }
  if (p === "/api/rpc") {
    const body = req.postDataJSON();
    if (body.method === "getMultipleAccounts") return json({result:{value:[null,{data:{parsed:{info:{
      owner,mint:usdg,state:"initialized",tokenAmount:{amount:"100000000",decimals:6}}}}}]}});
    if (body.method === "getTokenAccountsByOwner") return json({result:{value:body.params[1]?.mint === usdg
      ? [{account:{data:{parsed:{info:{tokenAmount:{uiAmount:100,amount:"100000000",decimals:6}}}}}}] : []}});
    if (body.method === "getAccountInfo") return json({result:{value:{data:{parsed:{type:"mint",info:{decimals:8,extensions:[{
      extension:"scaledUiAmountConfig",state:{multiplier:"1.0025"}}]}}}}}});
    if (/^(get|is)/.test(body.method)) return json({result:{value:[]}});
  }
  if (p === "/api/swap/quote") {
    const q = Object.fromEntries(u.searchParams); quotes.push(q);
    if (q.in === off) { autoQuotes++; return json({error:"Stop at auto quote."},422); }
    if (q.in === listed) { listedQuotes++; return json({error:"Stop at listed auto quote."},422); }
    return json({inputMint:q.in,outputMint:q.out,inAmount:q.amount,requested:q.amount,outAmount:"100000000",
      otherAmountThreshold:"99000000",slippageBps:Number(q.slippageBps),priceImpactPct:"0.03",
      routePlan:[{swapInfo:{inputMint:q.in,outputMint:q.out,label:"Fixture"}}],seal:"fixture",sealedAt:Date.now()});
  }
  if (p === "/api/swap/tx") { builds.push(req.postDataJSON().quote); return json({error:"Stopped before building or signing."},422); }
  if (p === "/api/tx" && req.method() === "POST") {
    const probe = req.postDataJSON();
    if (probe.kind === "harden" && probe.check === true) return json({ok:false,message:"Fixture check only."});
    unexpectedWrites.push([p,probe.kind]); return r.abort();
  }
  if (req.method() !== "GET") { unexpectedWrites.push(p); return r.abort(); }
  return json({items:[],rows:[],markets:[],events:[],trades:[],positions:[],ready:false});
});
const page = await ctx.newPage();
const click = (sel, name) => page.locator(sel).getByRole("button",{name,exact:true}).click();
const available = () => page.waitForFunction(()=>!!document.querySelector(".tr-cta:not(:disabled)") && !/Quoting|—/.test(document.querySelector(".tr-quote-box > div")?.innerText || "—"));
try {
  await page.goto(`${origin}/os?tab=stocks&token=${mint}`,{waitUntil:"domcontentloaded"});
  await page.locator("#tr-amt-input").waitFor();
  await page.locator(".tr-connect-btn").click(); await page.getByRole("button",{name:"Viewer (test)"}).click();
  await page.waitForFunction(()=>document.querySelector(".tr-bal-pill")?.textContent.includes("$100.00"));
  await available();
  const impact = await page.locator(".tr-quote-box > div").nth(1).locator("b").evaluate(el=>[el.textContent,el.classList.contains("tr-dn")]);
  const buyOutput = await page.locator(".tr-quote-box > div").first().innerText();
  await page.locator(".tr-cta.buy").click(); await page.locator(".tr-msg.err").waitFor();
  const funding = builds.map(q=>q.inputMint);
  await click(".tr-bs-seg","Sell"); await click(".tr-preset-grid","100%"); await available();
  const full = quotes.findLast(q=>q.in===mint)?.amount;
  await page.locator("#tr-amt-input").fill("0.50125"); await available();
  const partial = quotes.findLast(q=>q.in===mint)?.amount;
  await click(".tr-bs-seg","Buy");
  await page.waitForTimeout(6200);
  const stop = { reads, autoQuotes, listedQuotes };
  const previous = holdingsReads; down=true;
  for (let i=0; holdingsReads === previous && i<160;i++) await page.waitForTimeout(100);
  await page.waitForTimeout(200);
  const balance = await page.locator(".tr-bal-pill").innerText(), cta = await page.locator(".tr-cta").innerText();
  console.log(JSON.stringify({impact,buyOutput,full,partial,funding,stop,balance,cta,unexpectedWrites}));
  assert.deepEqual(impact,["3.00%",true]); assert.match(buyOutput,/1\.003|1\.0025/);
  assert.equal(full,"100000000"); assert.equal(partial,"50000000"); assert.deepEqual(funding,[usdg]);
  assert.ok(stop.reads>=3 && stop.autoQuotes===1 && stop.listedQuotes>=1); assert.match(balance,/\$100\.00/); assert.doesNotMatch(cta,/Add funds/);
  assert.equal(await page.locator(".tr-cta").isDisabled(),true);
  down=false; await page.getByRole("button",{name:"Retry balance",exact:true}).first().click(); await available();
  await page.locator("header .tr-wallet-btn").click(); await page.getByRole("button",{name:"Disconnect",exact:true}).click();
  await page.locator(".tr-connect-btn").click(); await page.getByRole("button",{name:"Second viewer"}).click();
  await page.getByRole("button",{name:"Retry balance",exact:true}).first().waitFor();
  assert.doesNotMatch(await page.locator(".tr-bal-chip").innerText(), /\$100/);
  assert.equal(await page.locator(".tr-cta").isDisabled(),true);
  assert.deepEqual(unexpectedWrites,[]); assert.notEqual(funding[0],usdc);
} finally { await browser.close(); }
