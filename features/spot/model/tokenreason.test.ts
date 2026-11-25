import test from "node:test";
import assert from "node:assert/strict";
import { riskReason } from "./tokenreason.ts";

test("the worst thing first, shortened to its fact", () => {
  // a real migrated token from /api/tokens/pulse, 2026-11-12
  const flags = [
    { level: "good", text: "Mint renounced" }, { level: "good", text: "Freeze renounced" },
    { level: "bad", text: "Dev holds 20.0% — one wallet can crash it" },
    { level: "warn", text: "Deployer launched 23 tokens before" }, { level: "warn", text: "No socials" },
  ];
  const r = riskReason({ risk: 40, flags });
  assert.deepEqual([r.tone, r.text], ["bad", "Dev holds 20.0%"]);
  assert.equal(r.all.split("\n").length, 5);
  assert.deepEqual(riskReason({ risk: 20, flags: flags.filter((f) => f.level !== "bad") }).text, "Deployer launched 23 tokens before");
  assert.deepEqual(riskReason({ risk: 5, flags: flags.slice(0, 2) }), { tone: "good", text: "Nothing alarming", all: "Mint renounced\nFreeze renounced" });
  assert.equal(riskReason({ risk: 10 }).text, "Not audited yet");
});

test("our own finding of launch insiders outranks the generic flags", () => {
  const r = riskReason({ risk: 70, flags: [{ level: "bad", text: "Top 10 hold 80%" }], intel: { insidersPct: 34.6 } });
  assert.deepEqual([r.tone, r.text], ["bad", "Launch insiders hold 35%"]);
  assert.equal(riskReason({ risk: 70, flags: [{ level: "bad", text: "Top 10 hold 80%" }], intel: { insidersPct: 8 } }).text, "Top 10 hold 80%");
});
