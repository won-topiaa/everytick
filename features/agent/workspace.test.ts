import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {capabilities,searchTasks,sourceTools,responseAction,facts} from "./tasks.ts";
import {decisionCommand} from "../scout/model/decisionCommand.ts";
import {studyScope} from "./research.ts";
import {propose} from "../os/model/ask.ts";
test("workspace covers every Scout Cloud scope and only registered read tools",()=>{
  const scopes=capabilities.flatMap(c=>"scope" in c.job?[c.job.scope]:[]);
  assert.equal(new Set(scopes).size,18);
  for(const scope of scopes)assert.equal(decisionCommand("/scout "+scope)?.scope,scope);
  const registered=readFileSync(new URL("../scout/server/tools.ts",import.meta.url),"utf8").split("export async function runTool")[0];
  for(const tool of sourceTools){assert.match(registered,new RegExp('name: ?"' + tool + '"'));assert.match(tool,/^(get_|test_stop_rule$)/);}
  assert.ok(!sourceTools.includes("draft_order"));
  assert.equal(capabilities.length,new Set(capabilities.map(c=>c.label)).size);
});
test("research is isolated by board, block and wallet, with bounded readable evidence",()=>{
  assert.notEqual(studyScope("a","b","c"),studyScope("a","b",null));
  assert.notEqual(studyScope("a/b","c",null),studyScope("a","b/c",null));
  assert.match(facts('{"openInterestUsd":10,"mark":null}'),/Interest Usd  10/);
  assert.equal(responseAction({kind:"error"},"SOL"),undefined);
  assert.equal(responseAction({kind:"lens",symbol:"BTC"},"SOL")?.hasOwnProperty("proposal"),true);
  assert.deepEqual(propose("add an agent workspace block",["SOL"]),{do:"add",block:"agent"});
});

test("task search works with English, Korean and mixed query terms",()=>{
  assert.equal(searchTasks("Scout 랜딩")[0].label,"Lending & borrowing");
  assert.ok(searchTasks("유사 구간").some(t=>t.label==="Historical chart matches"));
  assert.equal(searchTasks("market quote")[0].label,"Market quote");
  assert.equal(searchTasks("").length,capabilities.length);
});
