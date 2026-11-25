#!/usr/bin/env bash
# Write one line into this host's change ledger (/var/lib/everytick/changes.jsonl), read by the ops engine to name
# the change an incident most likely came from and how to undo it (web/features/ops/model/changes.ts).
#
#   et-change <kind> "<what>" ["<undo>"] ["<part,part>"]
#   kinds: release binary settings node web-server service repair
# Every deploy, binary swap, settings edit and repair should leave a line; the engine also reads file times, so a
# change nobody wrote down is still seen, only with less said about it.
set -u
L=${OPS_LEDGER:-/var/lib/everytick/changes.jsonl}
mkdir -p "$(dirname "$L")"
python3 - "$L" "${1:?kind}" "${2:?what}" "${3:-}" "${4:-}" <<'PY'
import json, sys, time
path, kind, what, undo, touches = sys.argv[1:6]
line = {"at": int(time.time() * 1000), "kind": kind, "what": what}
if undo: line["undo"] = undo
if touches: line["touches"] = [t for t in touches.split(",") if t]
with open(path, "a") as f: f.write(json.dumps(line) + "\n")
# keep the ledger small: the last 2,000 lines
lines = open(path).read().splitlines()
if len(lines) > 2500: open(path, "w").write("\n".join(lines[-2000:]) + "\n")
PY
