import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dayText, pickIdentity, readMint, type Power } from "./about.ts";

// Mint accounts as mainnet returned them (getMultipleAccounts, jsonParsed) and rows of Ticking's reviewed list,
// both read on 2026-11-11.
/* eslint-disable @typescript-eslint/no-explicit-any */
const load = (name: string): any => JSON.parse(readFileSync(new URL("./fixtures/about/" + name + ".json", import.meta.url), "utf8"));
const mints = load("mints"), ticking = load("ticking");
const ANTHROPIC = "Pren1FvFX6J3E4kXhJuCiAD5aDmGEb7qJRncwA8Lkhw", JUP = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", NVDAX = "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh";
const ISSUER = "WV9PJN7XTmTLVwbutCLFxp8TyePee6Xq5mRq6Fti5Wc";
const NOW = Date.UTC(2026, 10, 11);
const row = (ps: Power[], key: string) => ps.find((p) => p.key === key);

test("a pre-IPO token: every power its issuer holds, and the fee in force", () => {
  const m = readMint(mints.anthropic, 1052, NOW);
  assert.ok(m);
  assert.equal(m.program, "token-2022");
  assert.equal(m.decimals, 9);
  assert.deepEqual(m.powers.map((p) => [p.key, p.level, p.value]), [
    ["mint", "mid", "Yes"],
    ["freeze", "mid", "Yes"],
    ["delegate", "high", "Yes"],
    ["pause", "mid", "Yes"],
    ["fee", "mid", "1%, can be changed"],
    ["scale", "info", "×10, can be changed"],
  ]);
  for (const p of m.powers) assert.equal(p.by, ISSUER, p.key);
  // before the newer rate's epoch (1050) the older one, 5%, was what holders paid
  assert.equal(row(readMint(mints.anthropic, 1049, NOW)!.powers, "fee")?.value, "5%, can be changed");
  // epoch unknown: the newer rate
  assert.equal(row(readMint(mints.anthropic, null, NOW)!.powers, "fee")?.value, "1%, can be changed");
  // before the multiplier took effect (5 Nov) balances were shown as they are
  assert.equal(row(readMint(mints.anthropic, 1052, Date.UTC(2026, 10, 1))!.powers, "scale")?.value, "×1, can be changed");
});

test("plain tokens with everything given up", () => {
  for (const name of ["jup", "fartcoin"]) {
    const m = readMint(mints[name], 1052, NOW);
    assert.ok(m, name);
    assert.equal(m.program, "spl");
    assert.deepEqual(m.powers.map((p) => [p.key, p.level, p.value, p.by]), [["mint", "ok", "No, given up", null], ["freeze", "ok", "No, given up", null]], name);
  }
});

test("a tokenized share and two dollar tokens", () => {
  const nvda = readMint(mints.nvdax, 1052, NOW)!;
  assert.deepEqual(nvda.powers.map((p) => p.key), ["mint", "freeze", "delegate", "pause", "scale"]);
  // different keys hold different powers: each row names its own
  assert.equal(row(nvda.powers, "mint")?.by, "7pt9tkctJPK7PPNQJ77GKg8ZffSF6QxoMiCFYHxrtaCj");
  assert.equal(row(nvda.powers, "delegate")?.by, "5aMNNLQJwAEeoemTEMkv5NVjqKwvvefRYCQ5Z67HFvEq");
  assert.equal(row(nvda.powers, "scale")?.value, "×1.001701, can be changed");
  // USDC: the old token program, mint and freeze kept
  assert.deepEqual(readMint(mints.usdc, 1052, NOW)!.powers.map((p) => [p.key, p.level]), [["mint", "mid"], ["freeze", "mid"]]);
  // PYUSD: a fee mechanism set to zero is not a fee, but it can be turned on
  const py = readMint(mints.pyusd, 1052, NOW)!;
  assert.deepEqual([row(py.powers, "fee")?.level, row(py.powers, "fee")?.value], ["info", "None now, can be set"]);
  assert.equal(row(py.powers, "delegate")?.level, "high");
});

test("states that are not in the real accounts: paused, frozen by default, capped fee, a transfer program", () => {
  const acct = (extensions: any[], more: object = {}) => ({ owner: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", data: { parsed: { type: "mint", info: { decimals: 6, mintAuthority: null, freezeAuthority: null, extensions, ...more } } } });
  const m = readMint(acct([
    { extension: "pausableConfig", state: { authority: ISSUER, paused: true } },
    { extension: "defaultAccountState", state: { accountState: "frozen" } },
    { extension: "transferFeeConfig", state: { newerTransferFee: { epoch: 10, maximumFee: 5_000_000, transferFeeBasisPoints: 25 }, olderTransferFee: { epoch: 9, maximumFee: 0, transferFeeBasisPoints: 0 }, transferFeeConfigAuthority: null } },
    { extension: "transferHook", state: { authority: null, programId: "HookProgram11111111111111111111111111111111" } },
    { extension: "nonTransferable", state: {} },
    { extension: "interestBearingConfig", state: { currentRate: 450, rateAuthority: ISSUER } },
  ]), 20, NOW)!;
  assert.deepEqual(m.powers.map((p) => [p.key, p.level, p.label, p.value]), [
    ["mint", "ok", "Create more tokens", "No, given up"],
    ["freeze", "ok", "Freeze a holder's account", "No, given up"],
    ["pause", "high", "Transfers", "Paused now"],
    ["frozen", "high", "New holders start frozen", "Yes, until unfrozen"],
    ["fixed", "high", "Can be transferred", "No"],
    ["fee", "mid", "Fee on every transfer", "0.25%, at most 5 tokens, fixed"],
    ["hook", "mid", "Every transfer runs a program", "Hook…1111"],
    ["interest", "info", "Shown balance grows by", "4.5% a year"],
  ]);
});

test("what is not a mint is not read as one", () => {
  const wallet = { owner: "11111111111111111111111111111111", data: ["", "base64"] };
  const tokenAccount = { owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", data: { parsed: { type: "account", info: { mint: JUP, owner: ISSUER } } } };
  for (const x of [null, undefined, "x", {}, wallet, tokenAccount, { ...mints.jup, owner: "SomeOtherProgram111111111111111111111111111" }]) assert.equal(readMint(x, 1, NOW), null);
});

test("identity comes from the reviewed row of this very mint", () => {
  assert.deepEqual(pickIdentity(ticking.anthropic, ANTHROPIC), {
    name: "Anthropic PreStocks", category: "RWA", issuer: "PreStocks", website: "https://prestocks.com/", site: "prestocks.com", x: null,
    underlying: null, reviewedAt: "2026-11-04", maxSupply: null,
  });
  const jup = pickIdentity(ticking.jup, JUP)!;
  assert.deepEqual([jup.name, jup.category, jup.issuer, jup.site, jup.x, jup.maxSupply], ["Jupiter", "DeFi", null, "jup.ag", "JupiterExchange", 10_000_000_000]);
  const nvda = pickIdentity(ticking.nvdax, NVDAX)!;
  assert.deepEqual([nvda.issuer, nvda.site, nvda.underlying], ["xStocks", "xstocks.fi", { symbol: "NVDA", exchange: "NASDAQ" }]);
  // another mint's row, an exchange instrument, an unreviewed row
  assert.equal(pickIdentity(ticking.anthropic, JUP), null);
  assert.equal(pickIdentity(ticking.exchange, JUP), null);
  assert.equal(pickIdentity({ ...ticking.jup, verification: { status: "pending" } }, JUP), null);
  for (const x of [null, "x", {}, []]) assert.equal(pickIdentity(x, JUP), null);
});

test("a link that is not a plain https address is not a link", () => {
  const id = (more: object) => pickIdentity({ ...ticking.jup, ...more }, JUP)!;
  for (const website of ["javascript:alert(1)", "http://jup.ag", "https://user:pw@jup.ag", "https://localhost", "jup.ag", 7, null]) assert.equal(id({ website }).website, null, String(website));
  for (const x of ["https://x.com/JupiterExchange/status/1", "https://evil.com/JupiterExchange", "https://x.com/", "https://x.com/a b", "http://x.com/jup", null]) assert.equal(id({ x }).x, null, String(x));
  assert.equal(id({ x: "https://twitter.com/JupiterExchange/" }).x, "JupiterExchange");
  assert.equal(id({ name: "Jup‮iter\u0000   Exchange" }).name, "Jupiter Exchange");
});

test("review dates use a consistent day and month", () => {
  assert.equal(dayText("2026-11-04"), "4 Nov 2026");
  assert.equal(dayText("soon"), "soon");
});
