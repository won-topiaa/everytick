#!/usr/bin/env bash
# Go back to another kept release on this host: /opt/everytick/current is pointed at it, the worker and the web
# process are restarted, and the switch is written into the change ledger with the command that undoes it.
#
#   everytick-rollback            # the newest kept release other than the live one
#   everytick-rollback <id>       # a given one (ls /opt/everytick/releases)
# Run by hand, or by the watchdog when the ops engine finds an app part still down after a restart and a release
# went live just before (AUTO_ROLLBACK=0 in /etc/everytick/watch.env turns that off).
set -euo pipefail
BASE=/opt/everytick
CUR=$(readlink -f "$BASE/current")
if [ -n "${1:-}" ]; then TO="$BASE/releases/$1"
else TO=$(ls -1dt "$BASE"/releases/*/ 2>/dev/null | sed 's#/$##' | grep -vx "$CUR" | grep -E '/[0-9]+$' | head -1 || true); fi
[ -n "$TO" ] && [ -f "$TO/.next/standalone/server.js" ] || { echo "no other release to go back to"; exit 1; }
echo "rolling back: $(basename "$CUR") -> $(basename "$TO")"
ln -sfn "$TO" "$BASE/current.new" && mv -T "$BASE/current.new" "$BASE/current"
systemctl restart everytick-worker
for i in $(seq 1 60); do curl -fsS -m 2 http://127.0.0.1:3111/api/ping 2>/dev/null | grep -q '"ok":true' && break; sleep 1; done
systemctl restart everytick
ok=0; for i in $(seq 1 90); do curl -fsS -m 2 http://127.0.0.1:3110/api/ping 2>/dev/null | grep -Eq '"markets":[1-9]' && { ok=1; break; }; sleep 1; done
systemctl is-enabled -q everytick-maker 2>/dev/null && systemctl restart everytick-maker || true
"$BASE/bin/et-change" repair "rollback to $(basename "$TO") (from $(basename "$CUR"))" "$BASE/bin/everytick-rollback $(basename "$CUR")" || true
[ "$ok" = 1 ] && echo "release $(basename "$TO") is live and healthy" || { echo "release $(basename "$TO") is live but not healthy yet"; exit 1; }
