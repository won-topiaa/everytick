// Is GMX-Solana's builder fee open yet? Its store caps the fee a builder may advertise; the cap was 0 on
// 2026-11-11, so no interface could charge one. This simulates advertising the smallest rate for an existing GMX
// account (nothing is signed or sent) and prints what the program answers.
//   node scripts/gmx-builder-cap.mjs [rpc url] [a wallet that has traded on GMX]
// When the cap opens: advertise a rate with the builder wallet (set_builder_fee_factor), set GMX_BUILDER_PUBKEY
// (or leave it to EVERYTICK_BUILDER_PUBKEY) and orders carry the builder fee instead of our own transfer.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
globalThis.module ??= { require };
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "node_modules", "@gmsol-labs", "gmsol-sdk");
const sdk = await import(pathToFileURL(path.join(dir, "index_bg.js")).href);
const { instance } = await WebAssembly.instantiate(fs.readFileSync(path.join(dir, "index_bg.wasm")), { "./index_bg.js": sdk });
sdk.__wbg_set_wasm(instance.exports); instance.exports.__wbindgen_start();
const bs58 = require("bs58");

const RPC = process.argv[2] || "https://api.mainnet-beta.solana.com";
const rpc = async (method, params) => { const j = await (await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json(); if (j.error) throw new Error(JSON.stringify(j.error)); return j.result; };
const prog = sdk.default_store_program();
let wallet = process.argv[3];
if (!wallet) {
  // any wallet with a GMX user account: owner sits 16 bytes into the header
  const disc = bs58.encode(crypto.createHash("sha256").update("account:UserHeader").digest().subarray(0, 8));
  const rows = await rpc("getProgramAccounts", [prog.id, { encoding: "base64", dataSlice: { offset: 24, length: 32 }, filters: [{ memcmp: { offset: 0, bytes: disc } }] }]);
  if (!rows.length) throw new Error("no GMX user account found");
  wallet = bs58.encode(Buffer.from(rows[0].account.data[0], "base64"));
}
const bh = (await rpc("getLatestBlockhash", [{ commitment: "confirmed" }])).value.blockhash;
const tx = sdk.set_builder_fee_factor({ recent_blockhash: bh, payer: wallet, factor: 10n ** 15n }).serialize().flat()[0];
const sim = await rpc("simulateTransaction", [Buffer.from(Uint8Array.from(tx)).toString("base64"), { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" }]);
const logs = (sim.value.logs || []).join("\n");
if (!sim.value.err) console.log("OPEN: a builder can advertise at least 0.001% (simulated for " + wallet + ").");
else if (/BuilderFeeFactorExceedsMaxFactor/.test(logs)) console.log("CLOSED: the store's max builder fee factor is " + (/Left: (\d+)/.exec(logs)?.[1] ?? "?") + " (20 decimals). No builder fee can be charged yet.");
else console.log("UNKNOWN: " + JSON.stringify(sim.value.err) + "\n" + logs.split("\n").slice(-4).join("\n"));
