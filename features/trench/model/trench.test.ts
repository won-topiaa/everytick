import { floorTokenAmount, safeExternalUrl, sanitizeDecimalInput } from "./trench.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {
  chartScale,
  compactUsd,
  filterExploreAssets,
  isPureMemecoin,
  formatSpotPrice,
  mcTierClass,
  normalizePreIpoToken,
  normalizePulseToken,
  normalizeStockToken,
  shortCa,
} from "./trench.ts";

test("trench formatters match Click & GMGN specs (zero-compressed price, MC color tiers, CA)", () => {
  assert.equal(shortCa("5mjPoDdLsfVyQV5hmRm8sWaNNeviEhVU9y9DJfPMpump"), "5mjP..ump");
  assert.equal(compactUsd(15_699_342), "$15.70M");
  assert.equal(compactUsd(23_380), "$23.38K");
  assert.equal(mcTierClass(15_000), "mc-lo");
  assert.equal(mcTierClass(88_590), "mc-mid");
  assert.equal(mcTierClass(2_500_000), "mc-hi");
  assert.equal(formatSpotPrice(151.368), "$151.37");
  assert.equal(formatSpotPrice(0.0000834), "$0.0₄834");
});

test("normalizers map real pulse memecoins, xStocks, and Pre-IPO tokens without synthetic fields", () => {
  const meme = normalizePulseToken(
    {
      mint: "MintMeme111pump",
      symbol: "Suki",
      name: "Sukicoin",
      launchpad: "pump.fun",
      price: 0.000057,
      mcap: 5730,
      vol1h: 1530,
      buys1h: 18,
      sells1h: 10,
      holders: 28,
      top10_pct: 18.2,
      dev_pct: 2.1,
      mintRenounced: true,
      freezeRenounced: true,
    },
    "new",
  );
  assert.equal(meme.assetClass, "meme");
  assert.equal(meme.stage, "new");
  assert.equal(meme.top10Pct, 18.2);
  assert.equal(meme.devPct, 2.1);

  const stock = normalizeStockToken(
    {
      mint: "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh",
      symbol: "NVDAx",
      ticker: "NVDA",
      company: "NVIDIA",
      issuer: "xStocks",
      sector: "AI & Semis",
      price: 151.36,
      change24h: -0.012,
      liquidity: 2_966_201,
      volume24h: 14_086_535,
    },
    { NVDA: { holders: 234846, mcap: 80_093_955, vol1h: 490_910, buys1h: 1567, sells1h: 1940 } },
  );
  assert.equal(stock.assetClass, "stock");
  assert.equal(stock.holders, 234846);
  assert.equal(Math.round(stock.change24h! * 10) / 10, -1.2);

  const pre = normalizePreIpoToken({
    mint: "PreweJYECqtQwBtpxHL171nL2K6umo692gTm7Q3rpgF",
    symbol: "OPENAI",
    company: "OpenAI",
    price: 884.24,
    change24h: 1.22,
    liquidity: 832_166,
    volume24h: 355_690,
    mcap: 1_818_807,
    holders: 86477,
  });
  assert.equal(pre.assetClass, "preipo");
  assert.equal(pre.sector, "Pre-IPO");

  const aiList = filterExploreAssets({
    memes: [meme],
    stocks: [stock],
    preipo: [pre],
    category: "ai",
    subFilter: "volume",
    watchlist: new Set(),
    query: "",
  });
  assert.equal(aiList.length, 2);
  assert.equal(aiList[0].symbol, "NVDAx");
});

test("a share's chart opens on its price, a meme's and a Pre-IPO's on market cap", () => {
  assert.equal(chartScale({ assetClass: "stock" }), "price");
  assert.equal(chartScale({ assetClass: "meme" }), "mcap");
  assert.equal(chartScale({ assetClass: "preipo" }), "mcap");
});

test("audit regressions: stock dayReference.change exact ratio, Pre-IPO 9 decimals, floorTokenAmount, sanitizeDecimalInput", () => {
  const st = normalizeStockToken({
    mint: "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh",
    symbol: "NVDAx",
    ticker: "NVDA",
    dayReference: { price: 146.5, change: -0.0489 },
  });
  assert.equal(st.decimals, 8);
  assert.equal(st.mintRenounced, null);
  assert.ok(Math.abs((st.change24h ?? 0) - -4.89) < 1e-6);

  const stPct = normalizeStockToken(
    {
      mint: "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB",
      symbol: "TSLAx",
      ticker: "TSLA",
      change24h: 0.012,
    },
    { TSLA: { change24h: 1.2 } },
  );
  assert.equal(stPct.change24h, 1.2);

  const pi = normalizePreIpoToken({
    mint: "PreweJYECqtQwBtpxHL171nL2K6umo692gTm7Q3rpgF",
    symbol: "OPENAI",
    company: "OpenAI",
    price: 864.35,
    change24h: -0.92,
  });
  assert.equal(pi.decimals, 9);
  assert.equal(pi.mintRenounced, null);

  assert.equal(floorTokenAmount(0.0001999, 6), 0.000199);
  assert.ok(floorTokenAmount(0.0001999, 6) <= 0.0001999);
  assert.equal(sanitizeDecimalInput("12.34.56abc"), "12.3456");
});

test("security: safeExternalUrl blocks javascript/data/http/localhost/SSRF and deep-link infers Token-2022 stocks & Pre-IPO", () => {
  for (const bad of [
    "javascript:alert(1)",
    "JAVASCRIPT:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "http://evil.com",
    "https://user:pass@x.com/a",
    "https://localhost/admin",
    "https://127.0.0.1:8925/v1/sol",
    "https://169.254.169.254/latest/meta-data/",
    "https://10.0.0.1/internal",
    "",
  ]) {
    assert.equal(safeExternalUrl(bad), null, String(bad));
  }
  assert.equal(safeExternalUrl("https://x.com/everytick"), "https://x.com/everytick");

  const sanitizedMeme = normalizePulseToken({
    mint: "So11111111111111111111111111111111111111112",
    symbol: "XSS",
    socials: { website: "javascript:alert(1)", twitter: "https://x.com/real" },
  });
  assert.equal(sanitizedMeme.socials.website, undefined);
  assert.equal(sanitizedMeme.socials.twitter, "https://x.com/real");

  // Cold deep-link to Token-2022 NVDAx & OPENAI infers stock/preipo immediately
  const nvda = normalizePulseToken({
    mint: "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh",
    symbol: "NVDAx",
    name: "NVIDIA xStock",
    decimals: 8,
    program: "token-2022",
    price: 146.7,
  });
  assert.equal(nvda.assetClass, "stock");
  assert.equal(chartScale(nvda), "price");

  const openai = normalizePulseToken({
    mint: "PreweJYECqtQwBtpxHL171nL2K6umo692gTm7Q3rpgF",
    symbol: "OPENAI",
    name: "OpenAI",
    decimals: 9,
    program: "token-2022",
    price: 864.3,
  });
  assert.equal(openai.assetClass, "preipo");
});

test("Explore Memes tab excludes ZEC, cbBTC, tokenized stocks/ETFs, and DeFi majors while keeping real memecoins", () => {
  const mk = (mint: string, symbol: string, name: string, launchpad: string | null = null) =>
    normalizePulseToken({ mint, symbol, name, launchpad, vol24h: 100_000 }, "live");
  const zec = mk("A7bdiY1111111111111111111111111111111111111", "ZEC", "Zcash");
  const cbbtc = mk("cbbtcf1111111111111111111111111111111111111", "cbBTC", "Coinbase Wrapped BTC");
  const nvdax = mk("Xsc9qv1111111111111111111111111111111111111", "NVDAx", "NVIDIA xStock");
  const sqqq = mk("SQQQAa1111111111111111111111111111111111111", "SQQQ", "ProShares UltraPro Short QQQ");
  const mu = mk("MUxEsU1111111111111111111111111111111111111", "MU", "Micron Technology - Backpack Securities");
  const jlp = mk("27G8Mt1111111111111111111111111111111111111", "JLP", "Jupiter Perps");
  const useless = mk("Dz9mQ91111111111111111111111111111111111111", "USELESS", "USELESS COIN", "letsbonk.fun");
  const pqc = mk("7K52aY1111111111111111111111111111111111111", "PQC", "Post-Quantum Cat", "pump.fun");
  const trump = mk("6p6xgH1111111111111111111111111111111111111", "TRUMP", "OFFICIAL TRUMP", null);

  assert.equal(isPureMemecoin(zec), false);
  assert.equal(isPureMemecoin(cbbtc), false);
  assert.equal(isPureMemecoin(nvdax), false);
  assert.equal(isPureMemecoin(sqqq), false);
  assert.equal(isPureMemecoin(mu), false);
  assert.equal(isPureMemecoin(jlp), false);
  assert.equal(isPureMemecoin(mk("jlUSDC1111111111111111111111111111111111111", "jlUSDC", "Jupiter Lend USDC")), false);
  assert.equal(isPureMemecoin(mk("USD1111111111111111111111111111111111111111", "USD1", "World Liberty Financial USD")), false);
  assert.equal(isPureMemecoin(mk("JupUSD1111111111111111111111111111111111111", "JupUSD", "Jupiter USD")), false);
  assert.equal(isPureMemecoin(mk("CASH111111111111111111111111111111111111111", "CASH", "CASH")), false);
  assert.equal(isPureMemecoin(mk("XAUt011111111111111111111111111111111111111", "XAUt0", "Tether Gold")), false);
  assert.equal(isPureMemecoin(mk("XMR1111111111111111111111111111111111111111", "XMR", "Monero")), false);
  assert.equal(isPureMemecoin(mk("xSOL111111111111111111111111111111111111111", "xSOL", "Hylo Leveraged SOL")), false);
  assert.equal(isPureMemecoin(mk("MET1111111111111111111111111111111111111111", "MET", "Meteora", "met-dbc")), false);
  assert.equal(isPureMemecoin(useless), true);
  assert.equal(isPureMemecoin(pqc), true);
  assert.equal(isPureMemecoin(trump), true);

  const filtered = filterExploreAssets({
    memes: [zec, cbbtc, nvdax, sqqq, mu, jlp, useless, pqc, trump],
    stocks: [],
    preipo: [],
    category: "memes",
    subFilter: "trending",
    watchlist: new Set(),
    query: "",
  });
  assert.deepEqual(
    filtered.map((x) => x.symbol).sort(),
    ["PQC", "TRUMP", "USELESS"],
  );
});
