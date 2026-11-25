import test from "node:test";
import assert from "node:assert/strict";
import { readObjectBody, readTextBody } from "./request-body.ts";
const request = (body: string) => new Request("https://example.org", {method:"POST", body});
test("body limit counts bytes and object endpoints require JSON objects", async () => {
  assert.deepEqual(await readTextBody(request("봉봉"), 6), {ok:true,value:"봉봉"});
  assert.deepEqual(await readTextBody(request("봉봉"), 5), {ok:false,status:413});
  for (const raw of ["null", "[]", "1", "{"]) assert.deepEqual(await readObjectBody(request(raw), 32), {ok:false,status:400});
  assert.deepEqual(await readObjectBody(request('{"n":2}'), 32), {ok:true,value:{n:2}});
});
