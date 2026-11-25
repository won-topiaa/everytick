import test from "node:test";
import assert from "node:assert/strict";
import https from "node:https";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { publicResource, publicUrl } from "./public-resource.ts";

test("public resources permit the default web ports and reject credentials and non-public destinations", () => {
  assert.ok(publicUrl("https://example.org:443/logo"));
  assert.ok(publicUrl("http://example.org/logo"));
  for (const url of ["file:///icon.png", "https://example.org:8080/icon", "https://name@example.org/icon", "https://192.0.2.2/logo", "https://[2001:db8::5]/logo"]) {
    assert.equal(publicUrl(url), null);
  }
  assert.equal(publicUrl("http://example.org/", true), null);
});

test("a bounded public read checks redirect policy and counts streamed bytes", async t => {
  const pages: { status: number; headers: Record<string,string>; chunks: string[] }[] = [];
  let calls = 0;
  t.mock.method(https, "get", (_url: unknown, options: {lookup: unknown}, cb: (r: unknown) => void) => {
    const page = pages.shift()!;
    const stream = Object.assign(Readable.from(page.chunks.map(chunk => Buffer.from(chunk))), { statusCode: page.status, headers: page.headers });
    assert.equal(typeof options.lookup, "function"); calls++;
    queueMicrotask(() => cb(stream));
    return new EventEmitter();
  });
  const read = (prefix = false) => publicResource("https://example.org/img", {bytes:4,timeout:2000,accept:"image/*",prefix});
  pages.push({status:302,headers:{location:"/icon"},chunks:[]},{status:200,headers:{},chunks:["ab","cd"]});
  assert.equal((await read())?.bytes.toString(), "abcd");
  pages.push({status:302,headers:{location:"https://example.org:8080/icon"},chunks:[]});
  assert.equal(await read(), null); assert.equal(calls,3);
  pages.push({status:200,headers:{},chunks:["abc","de"]});assert.equal(await read(),null);
  pages.push({status:200,headers:{},chunks:["abc","de"]});assert.equal((await read(true))?.bytes.toString(),"abcd");
});
