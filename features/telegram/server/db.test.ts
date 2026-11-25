import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

test("only the prepared message reaches the confirmation queue, once, on its own intent", async () => {
  if (!process.execArgv.includes("--conditions=react-server")) {
    const child = spawnSync(process.execPath, ["--conditions=react-server", "--experimental-strip-types", fileURLToPath(import.meta.url)], { encoding: "utf8" });
    assert.equal(child.status, 0, child.stderr + child.stdout);
    return;
  }
  const { tgdb, newIntent, rememberMessage, recordSignature, finishReceipt, unsaid, checking, takeLinkToken, linkToken } = await import("./db.ts");
  const root = mkdtempSync(join(tmpdir(), "et-receipt-")); process.env.TG_DB = join(root, "bot.db");
  try {
    const a = newIntent(1, "wallet", {}), b = newIntent(2, "wallet", {});
    assert.equal(rememberMessage(a.id, "digest"), true);
    assert.equal(rememberMessage(b.id, "digest"), false);
    assert.equal(recordSignature(a.id, "another", "sig"), false);
    assert.equal(recordSignature(b.id, "digest", "sig"), false);
    assert.equal(recordSignature(a.id, "digest", "sig"), true);
    assert.equal(recordSignature(a.id, "digest", "sig"), true);
    assert.equal(recordSignature(a.id, "digest", "other"), false);
    assert.equal(unsaid().length, 0); assert.equal(checking("").length, 1);
    finishReceipt(a.id, "sent"); finishReceipt(a.id, "failed");
    assert.equal(unsaid()[0].status, "sent");
    assert.equal(rememberMessage(b.id, "new"), true);
    assert.equal(recordSignature(b.id, "new", "sig"), false);
    assert.equal(recordSignature(b.id, "new", "valid", b.expires + 1), false);
    const legacy = newIntent(3, "wallet", {});
    tgdb().prepare("UPDATE intents SET signature = ?, status = 'sent' WHERE id = ?").run("historical", legacy.id);
    assert.equal(recordSignature(legacy.id, "digest", "historical"), false);
    assert.equal(unsaid().find(row => row.id === legacy.id)?.receipt_digest, null);
    const token = linkToken(47, null); assert.equal(takeLinkToken(token)?.chat,47); assert.equal(takeLinkToken(token),null);
  } finally { tgdb().close(); delete process.env.TG_DB; rmSync(root,{recursive:true,force:true}); }
});
