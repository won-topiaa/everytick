// The open-account card (owner, 30 Nov 2026: "make paying for and opening the Phoenix account easy for first-time
// users"), end to end against fixtures: no trading service, no chain. A wallet-standard test wallet holding a
// throwaway key connects; the relay (/api/tx), the sender (/api/send) and the account read are answered here. Checked:
// the card shows for a wallet with no account (desk and phone), says the cost, opens through "fund-payer" (the wallet
// signs one transfer to the one-off key) and the registration that key signs (not the wallet), then says it is open
// and goes away; the relay's sponsor opening it asks nothing of the wallet; "Later" hides it for the visit; a wallet
// without SOL or USDC is told to add some.
// Usage: node --experimental-strip-types scripts/check-open-account.mjs http://127.0.0.1:PORT OUTPUT_DIR
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { chromium } from "playwright-core";

const { Keypair, PublicKey, SystemProgram, Transaction, VersionedTransaction } = createRequire(import.meta.url)("@solana/web3.js");
const bs58 = createRequire(import.meta.url)("bs58");
const [origin, out] = process.argv.slice(2);
if (!/^https?:\/\/[\w.:-]+$/.test(origin) || !out) throw Error("Usage: node --experimental-strip-types scripts/check-open-account.mjs http://127.0.0.1:PORT OUTPUT_DIR");
await mkdir(out, { recursive: true });

const btc = { symbol: "BTC", name: "Bitcoin", logo: null, tags: [], category: "Crypto", mark: 59_485, mid: 59_485, oracle: 59_485, prev: 59_000, change: .008, openInterest: 1e6, volume: 9e8, dp: 0, tick: 1, maxLeverage: 20, funding: .0001, fundingInterval: 3600, postOnly: false, hours: null, session: null, earnings: null, baseLotsDecimals: 3, takerFee: 0, makerFee: 0, maintenanceBps: 0, fundingStart: 0 };
const sol = { ...btc, symbol: "SOL", name: "Solana", mark: 140, mid: 140, oracle: 140, prev: 139, dp: 2, tick: .01 };
const markets = [btc, sol];
const b64 = (u8) => Buffer.from(u8).toString("base64");
const hash = () => Keypair.generate().publicKey.toBase58();

const browser = process.env.CDP_URL ? await chromium.connectOverCDP(process.env.CDP_URL) : await chromium.launch();
async function run({ width = 1280, height = 800, touch = false, holdings, sponsor = false }) {
  const wallet = Keypair.generate(), owner = wallet.publicKey.toBase58();
  const st = { exists: false, funded: false, payer: null, kinds: [], registerSignedByPayer: false, walletSignedRegistration: false, sends: [] };
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch, deviceScaleFactor: 2, serviceWorkers: "block" });
  await context.addInitScript(() => {
    if (!sessionStorage.getItem("seeded")) {
      sessionStorage.setItem("seeded", "1");
      localStorage.setItem("os-look", "night");
      localStorage.setItem("et-venue-guide-v1:trade", JSON.stringify({ step: 0, closed: true }));
      // a board with only the ticket (the default board's other blocks want feeds these fixtures do not have)
      const ws = { id: "ws-open", name: "Trade", template: "os-trade", links: { a: "BTC", b: "BTC", c: "BTC", d: "BTC" }, createdAt: 1795782000000, updatedAt: 1795782000000,
        widgets: [{ id: "ticket", kind: "order", link: "a", x: 0, y: 0, w: 8, h: 20 }] };
      localStorage.setItem("et-ws:" + ws.id, JSON.stringify(ws));
      localStorage.setItem("os-boards", JSON.stringify([ws.id]));
      localStorage.setItem("os-board", ws.id);
    }
  });
  // a wallet-standard wallet: connect hands over the address, signTransaction is signed by the node side's key
  await context.exposeFunction("__etTestSign", (txB64) => {
    const tx = Transaction.from(Buffer.from(txB64, "base64"));
    tx.partialSign(wallet);
    return b64(tx.serialize({ requireAllSignatures: false, verifySignatures: false }));
  });
  await context.addInitScript((address) => {
    const account = { address, publicKey: new Uint8Array(32), chains: ["solana:mainnet"], features: ["solana:signTransaction"] };
    const toB64 = (u8) => btoa(String.fromCharCode(...u8));
    const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
    const testWallet = {
      version: "1.0.0", name: "Test Wallet", icon: "data:image/svg+xml;base64,PHN2Zy8+", chains: ["solana:mainnet"], accounts: [account],
      features: {
        "standard:connect": { version: "1.0.0", connect: async () => ({ accounts: [account] }) },
        "standard:events": { version: "1.0.0", on: () => () => undefined },
        "solana:signTransaction": { version: "1.0.0", supportedTransactionVersions: ["legacy", 0], signTransaction: async (...inputs) => Promise.all(inputs.map(async (i) => ({ signedTransaction: fromB64(await window.__etTestSign(toB64(i.transaction))) }))) },
      },
    };
    const register = (api) => api.register(testWallet);
    window.addEventListener("wallet-standard:app-ready", (e) => register(e.detail));
    window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: register }));
  }, owner);
  await context.routeWebSocket("**/*", (ws) => ws.close());
  await context.route("**/*", async (route) => {
    const req = route.request(), u = new URL(req.url()), p = u.pathname;
    if (u.origin === origin && !p.startsWith("/api/")) return route.continue();
    if (u.origin !== origin) return route.fulfill({ status: 204, body: "" });
    if (p === "/api/live/stream") return route.fulfill({ contentType: "text/event-stream", body: "data: " + JSON.stringify({ type: "hello", ready: true, markets, market: btc, book: { bids: [[59_484, 1]], asks: [[59_486, 1]], mid: 59_485 }, trades: [] }) + "\n\n" });
    if (p.endsWith("/stream")) return route.fulfill({ contentType: "text/event-stream", body: ": fixture\n\n" });
    if (p === "/api/live/account") return route.fulfill({ json: { exists: st.exists, authority: owner, subaccounts: [], positions: [], orders: [] } });
    if (p === "/api/wallet/holdings") return route.fulfill({ json: { owner, phoenixUsdc: 0, ...holdings } });
    if (p === "/api/send") {
      const body = JSON.parse(req.postData() || "{}"), raw = Buffer.from(body.tx, "base64");
      const sig = bs58.encode(VersionedTransaction.deserialize(raw).signatures[0]);
      const tx = Transaction.from(raw);
      st.sends.push(tx.instructions.map((ix) => ix.programId.toBase58().slice(0, 6)).join(","));
      // the transfer to the one-off key, signed by the wallet, really signed
      if (st.payer && tx.instructions.some((ix) => ix.programId.equals(SystemProgram.programId) && ix.keys[1]?.pubkey.toBase58() === st.payer)) {
        assert.ok(tx.verifySignatures(), "the wallet's transfer carries a valid signature");
        st.funded = true;
      }
      return route.fulfill({ json: { signature: sig, status: "confirmed", landed: true } });
    }
    if (p === "/api/send/status") return route.fulfill({ json: { status: "confirmed", landed: true } });
    if (p === "/api/tx") {
      const body = JSON.parse(req.postData() || "{}");
      st.kinds.push(body.kind);
      if (body.kind === "register") {
        assert.ok(typeof body.payer === "string" && body.payer !== owner, "a wallet of its own opens through a one-off key");
        st.payer = body.payer;
        if (st.exists) return route.fulfill({ json: { ok: true, already: true, confirmed: true } });
        // the relay's sponsor opened it (the wallet holds USDC to pay it back from the first deposit)
        if (sponsor) { st.exists = true; return route.fulfill({ json: { ok: true, already: true, confirmed: true, sponsored: true, rentRepayUsdc: 1.96 } }); }
        if (!st.funded) {
          const tx = new Transaction({ feePayer: wallet.publicKey, recentBlockhash: hash() });
          tx.add(SystemProgram.transfer({ fromPubkey: wallet.publicKey, toPubkey: new PublicKey(body.payer), lamports: 27_929_040 }));
          return route.fulfill({ json: { ok: true, code: "fund-payer", fundTx: b64(tx.serialize({ requireAllSignatures: false, verifySignatures: false })), lamports: 27_929_040, rent: 27_879_040, payer: body.payer } });
        }
        // the registration: the one-off key pays and signs; the wallet is in it but does not sign
        const reg = new Transaction({ feePayer: new PublicKey(body.payer), recentBlockhash: hash() });
        reg.add(SystemProgram.transfer({ fromPubkey: new PublicKey(body.payer), toPubkey: wallet.publicKey, lamports: 1 }));
        return route.fulfill({ json: { ok: true, tx: b64(reg.serialize({ requireAllSignatures: false, verifySignatures: false })), payer: body.payer, needsCosign: true } });
      }
      if (body.kind === "submit-account") {
        const tx = Transaction.from(Buffer.from(body.tx, "base64"));
        st.registerSignedByPayer = body.payer === st.payer && tx.verifySignatures();
        st.walletSignedRegistration = tx.signatures.some((s) => s.publicKey.equals(wallet.publicKey));
        st.exists = true;
        return route.fulfill({ json: { ok: true, confirmed: true } });
      }
      if (body.kind === "payer-refund") return route.fulfill({ json: { ok: true, empty: true } });
      return route.fulfill({ json: { ok: false, message: "fixture" } });
    }
    const json = p === "/api/points/alpha/me" ? { seats: 200, confirmed: 0, left: 200, gate: false, me: null, pass: true }
      : p === "/api/live/markets" ? { ready: true, markets, rows: [] } : { items: [], rows: [], markets: [], venues: [], assets: [] };
    return route.fulfill({ json });
  });
  const page = await context.newPage(), errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && process.env.DEBUG_CONSOLE) console.log("console:", m.text().slice(0, 300)); });
  page.setDefaultTimeout(15_000);
  await page.goto(origin + "/os", { waitUntil: "domcontentloaded" });
  // the header settles after the first reads (its buttons are drawn again once or twice): press when it holds still
  await page.waitForLoadState("load");
  await page.waitForTimeout(1500);
  if (process.env.DEBUG_SHOTS) await page.screenshot({ path: path.join(out, "debug-" + width + ".png") });
  for (let i = 0; i < 5; i++) {
    const ok = await page.getByRole("button", { name: "Connect", exact: true }).first().click({ timeout: 3000 }).then(() => true, () => false);
    if (ok && await page.getByRole("button", { name: "Test Wallet" }).isVisible().catch(() => false)) break;
    await page.waitForTimeout(800);
  }
  if (errors.length) console.log("page errors:", errors.slice(0, 3));
  if (process.env.DEBUG_SHOTS) { await page.waitForTimeout(500); await page.screenshot({ path: path.join(out, "debug-after-connect-" + width + ".png") }); console.log("dialogs:", await page.locator('[role="dialog"]').allInnerTexts()); }
  await page.getByRole("button", { name: "Test Wallet" }).click();
  return { context, page, errors, st, owner };
}

const card = (page) => page.locator("aside.os-open");
const result = {};
try {
  // 1. desk: shown with the cost, opened in one approval through the one-off key, then gone
  {
    const { context, page, errors, st, owner } = await run({ holdings: { sol: 0.2, solUsd: 28, rows: [] } });
    await card(page).waitFor();
    const text = await card(page).innerText();
    assert.match(text, /Open your trading account/);
    assert.match(text, /0\.028 SOL \(about \$3\.92\)/, "the cost, in SOL and dollars");
    await page.screenshot({ path: path.join(out, "open-desk.png") });
    await card(page).getByRole("button", { name: "Open account" }).click();
    await page.locator("aside.os-open.done").waitFor();
    await page.screenshot({ path: path.join(out, "open-desk-done.png") });
    assert.ok(st.funded, "the wallet sent the rent to the one-off key");
    assert.ok(st.registerSignedByPayer, "the one-off key signed the registration");
    assert.equal(st.walletSignedRegistration, false, "the wallet was not asked to sign the registration");
    assert.deepEqual([...new Set(st.kinds)], ["register", "submit-account"], "register, then the registration handed to Phoenix");
    assert.equal(await page.evaluate((k) => localStorage.getItem(k), "et-open-payer-v1:" + owner), null, "the one-off key is forgotten once the account is open");
    await card(page).waitFor({ state: "detached", timeout: 8000 });
    assert.deepEqual(errors, []);
    result.desk = { kinds: st.kinds, sends: st.sends };
    await context.close();
  }
  // 2. phone: the card sits above the tabs; "Later" hides it for this visit
  {
    const { context, page, errors } = await run({ width: 390, height: 844, touch: true, holdings: { sol: 0.2, solUsd: 28, rows: [] } });
    await card(page).waitFor();
    const box = await card(page).boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= 390 && box.y + box.height <= 844 - 56, "inside the phone, above the tabs");
    await page.screenshot({ path: path.join(out, "open-phone.png") });
    await card(page).getByRole("button", { name: "Later" }).click();
    await card(page).waitFor({ state: "detached" });
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForTimeout(2500);
    assert.equal(await card(page).count(), 0, "hidden for the rest of the visit");
    assert.deepEqual(errors, []);
    await context.close();
  }
  // 3. the relay's sponsor opens it: nothing to approve, the wallet sends nothing
  {
    const { context, page, errors, st } = await run({ holdings: { sol: 0.001, solUsd: 0.14, rows: [{ mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", amount: 25, usd: 25 }] }, sponsor: true });
    await card(page).waitFor();
    assert.ok(await card(page).getByRole("button", { name: "Open account" }).isEnabled(), "USDC is enough to start");
    await card(page).getByRole("button", { name: "Open account" }).click();
    await page.locator("aside.os-open.done").waitFor();
    assert.equal(st.funded, false, "no transfer asked of the wallet");
    assert.deepEqual(st.sends, [], "nothing sent from the page");
    assert.deepEqual(errors, []);
    await context.close();
  }
  // 4. a wallet with neither SOL nor USDC: told to add SOL; the button waits
  {
    const { context, page, errors } = await run({ holdings: { sol: 0.001, solUsd: 0.14, rows: [] } });
    await card(page).waitFor();
    assert.match(await card(page).innerText(), /Add about 0\.029 SOL or a few dollars of USDC/);
    assert.ok(await card(page).getByRole("button", { name: "Open account" }).isDisabled());
    await page.screenshot({ path: path.join(out, "open-no-sol.png") });
    assert.deepEqual(errors, []);
    await context.close();
  }
  console.log(JSON.stringify({ ok: true, ...result }));
} finally {
  await browser.close();
}
