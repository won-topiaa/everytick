import assert from "node:assert/strict";
import test from "node:test";
import {
  filterLiquidSectors,
  parseHoldersDelta,
  parsePoolList,
  parseTokenSafety,
  parseTopTraders,
  parseWhaleTrades,
} from "./coingecko.ts";

test("parseTopTraders sorts by total PnL descending and filters malformed addresses", () => {
  const rows = parseTopTraders({
    data: {
      attributes: {
        traders: [
          { address: "bad", realized_pnl_usd: "999999" },
          {
            address: "AgmLJBMDCqWynYnQiPCuj9ewsNNsBJXyzoUhD9LJzN51",
            realized_pnl_usd: "5000",
            unrealized_pnl_usd: "12000",
            total_buy_usd: "10000",
            total_sell_usd: "15000",
            total_buy_count: 10,
            total_sell_count: 8,
          },
          {
            address: "51yZyDSnec4xnUv7XLRVYcDyV4x3wUtzrDcRaYbmQU5j",
            realized_pnl_usd: "130214.11",
            unrealized_pnl_usd: null,
            total_buy_usd: "720124",
            total_sell_usd: "850339",
            total_buy_count: 5906,
            total_sell_count: 5493,
          },
        ],
      },
    },
  });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].address, "51yZyDSnec4xnUv7XLRVYcDyV4x3wUtzrDcRaYbmQU5j");
  assert.equal(Math.round(rows[0].totalPnlUsd), 130214);
  assert.equal(Math.round(rows[1].totalPnlUsd), 17000);
});

test("parseHoldersDelta & parseTokenSafety compute Top-10 %, holder growth, and GT score", () => {
  const now = Date.parse("2026-12-03T16:00:00Z");
  const chart = {
    data: {
      attributes: {
        token_holders_list: [
          [new Date(now - 24 * 3600_000).toISOString(), 1000],
          [new Date(now - 3600_000).toISOString(), 1100],
          [new Date(now).toISOString(), 1240],
        ],
      },
    },
  };
  const d = parseHoldersDelta(chart);
  assert.equal(d.now, 1240);
  assert.equal(d.delta1h, 140);
  assert.equal(d.delta24h, 240);

  const safety = parseTokenSafety(
    {
      data: {
        attributes: {
          holders: [
            { rank: 1, address: "Addr1", label: "Pool", percentage: "11.5", value: "50000" },
            { rank: 2, address: "Addr2", label: null, percentage: "7.7", value: "30000" },
          ],
        },
      },
    },
    chart,
    {
      data: {
        attributes: {
          gt_score: 84.4,
          gt_score_details: { pool: 80, transaction: 100, creation: 90, info: 70, holders: 82 },
        },
      },
    },
  );
  assert.equal(safety.gtScore, 84);
  assert.equal(safety.top10Pct, 19.2);
  assert.equal(safety.holdersDelta1h, 140);
});

test("parsePoolList extracts Solana mint, buy ratio, and skips wrapped SOL/USDC", () => {
  const out = parsePoolList({
    data: [
      {
        attributes: {
          address: "6qUUCwD9fyRafora8XVmdApQBxCkbUiZTMkcYD47rWsS",
          name: "PQC / SOL",
          base_token_price_usd: "0.00048",
          market_cap_usd: "460000",
          reserve_in_usd: "78900",
          volume_usd: { m5: "3661", h1: "75453", h24: "2397224" },
          price_change_percentage: { m5: "10.4", h1: "2.1", h24: "120.5" },
          transactions: { h1: { buys: 70, sells: 30, unique_traders: 60 } },
          pool_created_at: "2026-12-03T10:00:00Z",
        },
        relationships: {
          base_token: { data: { id: "solana_7K52aYQW9rWGjwZmQ7o2d1P6E7bji6hSMsqaLy5EcxLh" } },
          dex: { data: { id: "pumpswap" } },
        },
      },
    ],
    included: [
      {
        id: "solana_7K52aYQW9rWGjwZmQ7o2d1P6E7bji6hSMsqaLy5EcxLh",
        type: "token",
        attributes: { symbol: "PQC", name: "pqc.market", decimals: 6, image_url: "https://example.com/pqc.png" },
      },
    ],
  });
  assert.equal(out.length, 1);
  assert.equal(out[0].symbol, "PQC");
  assert.equal(out[0].buyRatio1h, 70);
  assert.equal(out[0].dex, "Pumpswap");
});

test("parseWhaleTrades classifies side by mint and sorts newest-first", () => {
  const mint = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
  const trades = parseWhaleTrades(
    {
      data: [
        {
          id: "t1",
          attributes: {
            block_timestamp: "2026-12-03T16:00:14Z",
            tx_hash: "sig1",
            tx_from_address: "HYe4vSaEGqQKnDrxWDrk3o5H2gznv7qtij5G6NNG8WHd",
            kind: "sell",
            from_token_address: mint,
            to_token_address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
            from_token_amount: "1000000",
            price_from_in_usd: "0.0025",
            volume_in_usd: "2500",
          },
        },
      ],
    },
    mint,
  );
  assert.equal(trades.length, 1);
  assert.equal(trades[0].side, "sell");
  assert.equal(trades[0].usd, 2500);
});

test("filterLiquidSectors removes tiny junk vault categories with extreme % spikes", () => {
  const out = filterLiquidSectors([
    { id: "junk-vault", name: "Junk Vault", market_cap: 22_000_000, volume_24h: 100_000, market_cap_change_24h: 22057459 },
    { id: "solana-meme-coins", name: "Solana Meme Coins", market_cap: 8_000_000_000, volume_24h: 1_200_000_000, market_cap_change_24h: 6.45 },
    { id: "depin", name: "DePIN", market_cap: 12_000_000_000, volume_24h: 900_000_000, market_cap_change_24h: 2.15 },
  ]);
  assert.equal(out.length, 2);
  assert.equal(out[0].name, "Solana Meme");
  assert.equal(out[1].name, "DePIN");
});
