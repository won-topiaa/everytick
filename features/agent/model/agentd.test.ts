import { test } from "node:test";
import assert from "node:assert/strict";
import { runSpec } from "./sandbox.ts";
// @ts-expect-error a plain ES module, run by root on the node
import { spec } from "../daemon/agentd.mjs";

test("the root daemon's fixed sandbox is the spec the model describes", () => {
  const id = "w0123456789abcdef0123-abcdef";
  assert.deepEqual(spec(id), runSpec({ rootfs: "/var/lib/et-agent/rootfs", app: "/opt/et-agent/app", cgroup: "/et-agent/" + id }));
});
