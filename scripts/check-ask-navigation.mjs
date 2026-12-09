// Run against an isolated local build with server instrumentation disabled. Never pass requests to a live API.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { encodeCandles } from "../features/charts/model/columns.ts";

const origin = process.argv[2];
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) throw Error("Pass a loopback test server URL.");
const mint = "XsNVDA111111111111111111111111111111111111";
const stock = { mint, symbol: "NVDAx", ticker: "NVDA", name: "NVIDIA xStock", company: "NVIDIA", decimals: 8, multiplier: 1.0025, program: "token-2022", price: 185, liquidity: 1e7, volume24h: 1e7, verified: true, socials: {}, flags: [], change24h: .02 };
const browser = await chromium.launch({ channel: "chrome", args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"] });
async function check(name, run) {
  const c = await browser.newContext({ serviceWorkers: "block", viewport: { width: 1440, height: 900 } });
  const asks = [], unexpectedPosts = [], pageErrors = [];
  await c.addInitScript(() => {
    localStorage.setItem("et-product-tour-v1", "done");
    if (!localStorage.getItem("et-search-recent")) localStorage.setItem("et-search-recent", JSON.stringify([
      {kind:"market", id:"NVDA", label:"Old perp"}, {kind:"share", id:"NVDA", label:"Old ticker-only share"},
    ]));
    const fetch = window.fetch;
    window.fetch = function(url, init) {
      if (url === "/api/points/ask" && init?.method === "POST" && JSON.parse(init.body).question === "Cancel me") {
        return Promise.resolve(new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{"t":"Still writing"}\n'));
            init.signal.addEventListener("abort", () => { window.fixtureAskAborted = true; controller.error(init.signal.reason); });
          },
        })));
      }
      return fetch.call(this, url, init);
    };
  });
  await c.routeWebSocket("**/*", s => s.close());
  await c.route("**/*", r => {
    const req = r.request(), u = new URL(req.url()), p = u.pathname;
    if (u.origin !== origin) return r.abort();
    if (p === "/api/rpc" && req.method() === "POST" && req.postDataJSON()?.method === "getAccountInfo") {
      return r.fulfill({ json: { result: { value: { data: { parsed: { type:"mint", info:{decimals:8,extensions:[
        {extension:"scaledUiAmountConfig",state:{multiplier:"1.0025"}}]}}}}}} });
    }
    if (req.method() !== "GET" && !(p === "/api/points/ask" && req.method() === "POST")) { unexpectedPosts.push(p); return r.abort(); }
    if (!p.startsWith("/api/")) return r.continue();
    const json = data => r.fulfill({ json: data });
    if (p === "/api/points/alpha/me") return json({ gate: false, pass: false });
    if (p === "/api/tokens/stocks") return json({ companies: [stock], sectors: [], rows: [] });
    if (p === "/api/tokens/" + mint) return json(stock);
    if (p.endsWith("/candles")) {
      const step = Number(u.searchParams.get("interval")) || 900, end = Math.floor(Date.now()/1000/step)*step;
      return json({ cols: encodeCandles(Array.from({ length: 120 }, (_,i) => ({ time:end-(119-i)*step, open:185, high:188, low:180, close:184, volume:500, baseVolume:3 }))), more:false, feed:"trades" });
    }
    if (p === "/api/points/ask" && req.method() === "GET") return json({ ready:true, signedIn:true, left:10, max:10 });
    if (p === "/api/points/ask") {
      const body = req.postDataJSON(); asks.push(body);
      const lines = body.question === "First" ? [{t:"Fixture fragment"}, {error:"Fixture interruption"}, {done:true}]
        : body.question === "Truncated" ? [{t:"Unfinished EOF"}]
        : body.question === "Cut" ? [{t:"Provider limit"}, {done:true,incomplete:true}]
        : body.question === "Refused" ? [{error:"Fixture refusal"}, {done:true}]
        : [{t:"Complete reply"}, {done:true}];
      return r.fulfill({ contentType:"application/x-ndjson", body:[{id:"fixture",left:9}, ...lines].map(v=>JSON.stringify(v)).join("\n")+"\n" });
    }
    if (p.endsWith("/stream")) return r.fulfill({contentType:"text/event-stream",body:": fixture\n\n"});
    return json({ rows:[], markets:[], events:[], trades:[], items:[], positions:[], holders:[], pairs:[], top:[], points:[], ready:false });
  });
  const page = await c.newPage();
  page.on("pageerror", e => pageErrors.push(e.message));
  page.setDefaultTimeout(5000);
  const go = path => page.goto(origin+path, {waitUntil:"domcontentloaded"});
  try { await run({page,go,asks}); assert.deepEqual(unexpectedPosts, []); assert.deepEqual(pageErrors, []); console.log("PASS", name); }
  catch(e) { process.exitCode = 1; console.error("FAIL", name, e.stack); }
  finally { await c.close(); }
}
try {
  await check("legacy links, first entry and Back/Forward", async ({ page, go }) => {
    for (const [url, label, expected] of [["/earn", "Earn","/os?unavailable=Earn"], ["/trade?market=NVDA", "NVDA","/os?market=NVDA"], ["/markets", "Markets","/os?unavailable=Markets"]]) {
      await go(url);
      const notice = page.getByRole("region", {name:"Destination unavailable"});
      await notice.waitFor(); assert.ok((await notice.innerText()).includes(label));
      const first = page.url(); assert.equal(first, origin+expected);
      assert.equal(await page.locator(".tr-nav button.on, #tr-amt-input").count(), 0);
      await page.getByRole("button", {name:/^Stocks & Pre-IPO/}).first().click();
      await page.waitForURL(origin+"/os?tab=stocks"); assert.equal(await notice.count(),0);
      await page.goBack(); await notice.waitFor(); assert.equal(page.url(),first);
      await page.goForward(); await page.locator(".tr-nav button.on", {hasText:"Stocks & Pre-IPO"}).waitFor();
      console.log(" ",url,"→",expected,"→ Stocks → Back (unavailable) → Forward (Stocks)");
    }
    await go("/stocks"); await page.locator(".tr-nav button.on", {hasText:"Stocks & Pre-IPO"}).waitFor();
  });
  await check("landing search advertises supported destinations and opens exact share mint", async ({page,go}) => {
    await go("/"); await page.getByRole("button",{name:"Search",exact:true}).click();
    const search = page.getByRole("dialog",{name:"Search"}), q = search.getByRole("textbox");
    await q.waitFor();
    assert.deepEqual(await search.getByRole("tab").allTextContents(), ["All","Stocks","Spot"]);
    assert.equal(await search.getByRole("button",{name:/Old perp|Old ticker-only share/}).count(),0);
    for (const term of ["earn","markets"]) {
      await q.fill(term); await search.getByText(/^Nothing matches/).waitFor();
    }
    await q.fill("portfolio"); await search.getByRole("button",{name:/^Portfolio/}).click();
    await page.locator(".tr-nav button.on",{hasText:"Portfolio"}).waitFor();
    await page.goBack(); await page.getByRole("button",{name:"Search",exact:true}).click();
    await q.fill("NVDA"); await search.getByRole("button",{name:/NVDA.*Share/}).click();
    await page.getByRole("button",{name:"Change symbol (NVDAx)"}).waitFor();
    assert.equal(new URL(page.url()).searchParams.get("token"), mint);
  });
  await check("Ask partial/error + done, EOF, successful history and cancellation", async ({page,go,asks}) => {
    await go("/os?tab=stocks&token="+mint); const askTab=page.getByRole("tab",{name:"Ask",exact:true});
    await askTab.click(); await page.getByText("Today 10/10 left", {exact:false}).waitFor();
    const q=page.getByRole("textbox",{name:"Question"});
    const ask=async text=>{await q.fill(text); await q.press("Enter");};
    await ask("First"); await page.getByText("Fixture fragment",{exact:true}).waitFor();
    const failed=page.getByRole("alert").filter({hasText:"Fixture interruption"});
    await failed.waitFor(); assert.match(await failed.innerText(),/partial|incomplete/i);
    assert.equal(await page.getByRole("button",{name:"Report this answer"}).count(),0,"partial answer has no completed-answer actions");
    await ask("Second"); await page.getByRole("button",{name:"Report this answer"}).waitFor();
    assert.equal(asks[0].interval,900); assert.ok(!asks[1].history.some(t=>t.role==="assistant"));
    await ask("Truncated"); await page.getByText("Unfinished EOF",{exact:true}).waitFor();
    await page.getByRole("alert").filter({hasText:/stream was interrupted/i}).waitFor();
    await ask("Cut"); await page.getByRole("alert").filter({hasText:/partial answer:.*did not finish/i}).waitFor();
    await ask("Refused"); await page.getByRole("alert").filter({hasText:/no answer:.*fixture refusal/i}).waitFor();
    await ask("Continue"); await page.getByRole("button",{name:"Report this answer"}).nth(1).waitFor();
    assert.deepEqual(asks.at(-1).history.filter(t=>t.role==="assistant").map(t=>t.text),["Complete reply"]);
    await ask("Cancel me"); await page.getByText("Still writing",{exact:true}).waitFor();
    await page.getByRole("tab",{name:/^Trades \(/}).click(); await page.waitForFunction(()=>window.fixtureAskAborted === true);
    await askTab.click(); await q.waitFor(); assert.equal(await page.locator('[aria-live="polite"] [role="alert"]').count(),0,"cancellation did not create an Ask error");
  });
} finally { await browser.close(); }
