import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { tuneSqlite } from "./sqlite-tuning.ts";

test("tuneSqlite enables WAL, synchronous=NORMAL, memory temp_store, and role-aware busy_timeout", () => {
  const dir = mkdtempSync(join(tmpdir(), "everytick-sqlite-tune-"));
  const file = join(dir, "test.sqlite");
  const w = new DatabaseSync(file);
  tuneSqlite(w, { role: "worker", cacheKb: 8000 });
  assert.equal((w.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode.toLowerCase(), "wal");
  assert.equal(Number((w.prepare("PRAGMA synchronous").get() as { synchronous: number }).synchronous), 1);
  assert.equal(Number((w.prepare("PRAGMA temp_store").get() as { temp_store: number }).temp_store), 2);
  assert.equal(Number((w.prepare("PRAGMA busy_timeout").get() as { timeout: number }).timeout), 5000);
  w.exec("CREATE TABLE kv (k TEXT PRIMARY KEY, v TEXT); INSERT INTO kv VALUES ('a', '1');");
  w.close();

  const webRw = new DatabaseSync(file);
  tuneSqlite(webRw, { role: "web" });
  assert.equal(Number((webRw.prepare("PRAGMA busy_timeout").get() as { timeout: number }).timeout), 400);
  webRw.close();

  const webRo = new DatabaseSync(file, { readOnly: true });
  tuneSqlite(webRo, { role: "web", readOnly: true });
  assert.equal(Number((webRo.prepare("PRAGMA busy_timeout").get() as { timeout: number }).timeout), 150);
  assert.equal((webRo.prepare("SELECT v FROM kv WHERE k='a'").get() as { v: string }).v, "1");
  webRo.close();
});
