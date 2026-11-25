#!/usr/bin/env bash
# everytick watchdog. Every 5 s it asks each process for /api/ping (no upstream calls: it answers as fast as
# the event loop allows). A process that fails or takes longer than 2 s four times in a row (20 s) is
# restarted, and an alert goes out. It also watches the Solana node and the order relay and alerts on those
# (it never restarts the node). Every 2 minutes it also loads every page asset the way a visitor does, and every
# minute it asks the terminal whether its charts are drawn right (/api/live/charthealth: the terminal checks and
# mends its own charts; this alerts when a fault has outlived the repairs, or when that checking has stopped). Alerts: ALERT_WEBHOOK (JSON POST {text}) and/or TELEGRAM_BOT_TOKEN +
# TELEGRAM_CHAT_ID in /etc/everytick/watch.env. Everything is also written to the journal.
# Every minute it also reads the ops engine (/api/ops: every part of everytick judged, each with its first step and
# its undo) and alerts on a check that failed two readings in a row, and again when it recovers. The last reading
# is kept in /var/lib/everytick/ops.json for whoever looks next.
# The engine groups failing checks into incidents (one cause, what follows from it, the change it most likely came
# from and its undo) and plans repairs. This script carries out only the safe ones: restarting our own processes
# (everytick, everytick-worker, everytick-maker, et-holders) and, when an app part is still down after a restart
# right after a release, going back to the previous release (AUTO_ROLLBACK=0 here turns that off). Each repair is
# written into the change ledger (et-change), so the engine knows what was already tried. Everything else is told.
# With ALERT_EMAIL in terminal.env, alerts also go out by mail (/api/ops/mail).
set -u
[ -f /etc/everytick/watch.env ] && { set -a; . /etc/everytick/watch.env; set +a; }
HOST=$(hostname -s)
INTERVAL=${WATCH_INTERVAL:-5}; LIMIT=${WATCH_FAILS:-4}; SLOW=${WATCH_SLOW_S:-2}
declare -A fails=( [everytick]=0 [everytick-worker]=0 ) port=( [everytick]=3110 [everytick-worker]=3111 ) grace=( [everytick]=0 [everytick-worker]=0 )
declare -A opsbad=() opsalerted=()
mkdir -p /var/lib/everytick
node_bad=0; node_alerted=0; lag_bad=0; tick=0; assets_alerted=0; charts_bad=0; charts_alerted=0

opskey() { grep -hE '^(OPS_KEY|ALPHA_SECRET)=' /etc/everytick/terminal.env /etc/everytick/shared.env 2>/dev/null | sort | head -1 | cut -d= -f2-; }
alert() {
  local text="[everytick/$HOST] $1"
  echo "ALERT $text"
  [ -n "${ALERT_WEBHOOK:-}" ] && curl -s -m 5 -o /dev/null -H 'content-type: application/json' -d "{\"text\":\"${text//\"/\\\"}\"}" "$ALERT_WEBHOOK"
  [ -n "${TELEGRAM_BOT_TOKEN:-}" ] && [ -n "${TELEGRAM_CHAT_ID:-}" ] && curl -s -m 5 -o /dev/null "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage" --data-urlencode "chat_id=${TELEGRAM_CHAT_ID}" --data-urlencode "text=${text}"
  # by mail, through the web process (it holds the mail key); answers "not sent" when ALERT_EMAIL is not set
  local k; k=$(opskey)
  [ -n "$k" ] && python3 -c 'import json,sys; print(json.dumps({"text": sys.argv[1]}))' "$text" | curl -s -m 10 -o /dev/null -H "x-ops-key: $k" -H 'content-type: application/json' --data-binary @- "http://127.0.0.1:3110/api/ops/mail"
  return 0
}
ledger() { /opt/everytick/bin/et-change "$@" >/dev/null 2>&1 || true; }
# An ops incident can span a process restart. Avoid acting on the old relay's samples.
relay_repair_needed() {
  python3 - "$1" "$2" <<'PYRELAY'
import json, sys, time, urllib.request
web, relay = ("http://127.0.0.1:" + port for port in sys.argv[1:])
def read(url):
    try:
        with urllib.request.urlopen(url, timeout=2) as response:
            return json.load(response)
    except (OSError, ValueError):
        return {}
age = read(web + "/api/ping").get("up")
if type(age) in (int, float) and 0 <= age < 150:
    sys.exit(1)
for attempt in range(2):
    if read(relay + "/ready").get("ready") is True and read(web + "/api/health").get("checks", {}).get("relay", {}).get("ok") is True:
        sys.exit(1)
    if attempt == 0:
        time.sleep(2)
sys.exit(0)
PYRELAY
}
declare -A lastfix=() told=()
last_rollback=0

echo "watching web:3110 worker:3111 every ${INTERVAL}s (restart after ${LIMIT} misses)"
while true; do
  now=$(date +%s)
  for svc in everytick everytick-worker; do
    systemctl is-enabled -q "$svc" 2>/dev/null || continue
    [ "$now" -lt "${grace[$svc]}" ] && continue
    out=$(curl -s -m "$SLOW" "http://127.0.0.1:${port[$svc]}/api/ping" 2>/dev/null)
    if echo "$out" | grep -q '"ok":true'; then
      [ "${fails[$svc]}" -ge 2 ] && echo "$svc recovered after ${fails[$svc]} misses"
      fails[$svc]=0
      # long event-loop pauses that did not (yet) fail a ping: worth knowing about
      lag=$(echo "$out" | sed -n 's/.*"max":\([0-9]*\).*/\1/p')
      if [ "$svc" = everytick ] && [ "${lag:-0}" -gt 1500 ]; then lag_bad=$((lag_bad + 1)); [ "$lag_bad" -eq 3 ] && alert "web event loop paused ${lag} ms (no restart yet)"; else [ "$svc" = everytick ] && lag_bad=0; fi
    else
      fails[$svc]=$((fails[$svc] + 1))
      echo "$svc miss ${fails[$svc]}/$LIMIT"
      if [ "${fails[$svc]}" -ge "$LIMIT" ]; then
        alert "$svc did not answer for $((LIMIT * INTERVAL)) s — restarting it"
        systemctl restart "$svc"
        ledger repair "restart $svc (did not answer for $((LIMIT * INTERVAL)) s)"
        fails[$svc]=0; grace[$svc]=$((now + 45))
      fi
    fi
  done
  # Solana node: alert only (the terminal already routes around an unhealthy node by itself)
  if systemctl is-enabled -q agave-rpc 2>/dev/null; then
    if curl -s -m 2 http://127.0.0.1:8899 -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' | grep -q '"result":"ok"'; then
      [ "$node_alerted" = 1 ] && alert "Solana node healthy again"
      node_bad=0; node_alerted=0
    else
      node_bad=$((node_bad + 1))
      [ "$node_bad" -eq 12 ] && { alert "Solana node unhealthy for 60 s (terminal is on fallback RPC)"; node_alerted=1; }
    fi
  fi
  # What visitors actually get, through DNS and the CDN: every asset of the live release, every 2 minutes.
  tick=$((tick + 1))
  if [ $((tick % 24)) -eq 6 ] && [ -x /opt/everytick/bin/everytick-verify.sh ] && [ "${WATCH_PUBLIC:-1}" = 1 ]; then
    if out=$(timeout 60 /opt/everytick/bin/everytick-verify.sh public 2>&1); then
      [ "$assets_alerted" = 1 ] && alert "site assets healthy again"
      assets_alerted=0
    else
      echo "$out"
      [ "$assets_alerted" = 0 ] && alert "visitors are getting broken files: $(echo "$out" | head -3 | tr '\n' ' ')"
      assets_alerted=1
    fi
  fi
  # Charts: the terminal audits and mends them itself; a person hears of it only when that did not work.
  if [ $((tick % 12)) -eq 3 ] && systemctl is-enabled -q everytick 2>/dev/null && [ "$now" -ge "${grace[everytick]}" ]; then
    out=$(curl -s -m 4 "http://127.0.0.1:${port[everytick]}/api/live/charthealth" 2>/dev/null)
    if echo "$out" | grep -q '"ok":false'; then
      charts_bad=$((charts_bad + 1))
      # two readings a minute apart, so one slow pass of the audit is not an alert
      if [ "$charts_bad" -ge 2 ] && [ "$charts_alerted" = 0 ]; then
        alert "charts: $(echo "$out" | sed -n 's/.*"summary":"\([^"]*\)".*/\1/p' | cut -c1-300)"
        charts_alerted=1
      fi
    elif echo "$out" | grep -q '"ok":true'; then
      [ "$charts_alerted" = 1 ] && alert "charts are drawn right again"
      charts_bad=0; charts_alerted=0
    fi
  fi
  # The ops engine, every minute: incidents (cause first), and the repairs it planned.
  if [ $((tick % 12)) -eq 9 ] && systemctl is-enabled -q everytick 2>/dev/null && [ "$now" -ge "${grace[everytick]}" ]; then
    okey=$(opskey)
    if [ -n "$okey" ] && curl -s -m 20 -H "x-ops-key: $okey" "http://127.0.0.1:${port[everytick]}/api/ops" -o /var/lib/everytick/ops.json.new 2>/dev/null; then
      mv -f /var/lib/everytick/ops.json.new /var/lib/everytick/ops.json
      lines=$(python3 -c 'import json,sys,time
try: j=json.load(open("/var/lib/everytick/ops.json"))
except Exception: sys.exit(0)
clean=lambda s: " ".join(str(s or "").split())
for i in j.get("incidents", []):
    if i.get("status") != "fail": continue
    t = i["text"]
    s = i.get("suspect")
    if s: t += " Suspect: " + s["what"] + (" Undo: " + s["undo"] if s.get("undo") else "")
    if i.get("first"): t += " First: " + i["first"]
    print("I\t" + i["cause"] + "\t" + clean(t)[:900])
for a in j.get("plan", []):
    print("A\t" + a["do"] + "\t" + a.get("unit", "-") + "\t" + a["cause"] + "\t" + clean(a["why"])[:600])' 2>/dev/null)
      declare -A seen=()
      while IFS=$'\t' read -r kind a b c d; do
        case "$kind" in
          I)
            seen[$a]=1; opsbad[$a]=$(( ${opsbad[$a]:-0} + 1 ))
            if [ "${opsbad[$a]}" -eq 2 ] && [ -z "${opsalerted[$a]:-}" ]; then alert "$b"; opsalerted[$a]=1; fi ;;
          A)
            if [[ "$c" == relay && ( "$a" == restart || "$a" == rollback ) ]]; then
              relay_repair_needed "${port[everytick]}" "${RELAY_PORT:-8791}" || continue
            fi
            case "$a" in
              restart)
                case "$b" in everytick|everytick-worker|everytick-maker|et-holders) ;; *) continue ;; esac
                [ $(( now - ${lastfix[$b]:-0} )) -lt 600 ] && continue
                lastfix[$b]=$now
                alert "Repairing by itself: restarting $b. $d"
                systemctl restart "$b"; ledger repair "restart $b ($c)"
                case "$b" in everytick|everytick-worker) grace[$b]=$((now + 45)) ;; esac ;;
              rollback)
                if [ "${AUTO_ROLLBACK:-1}" = 0 ]; then
                  [ $(( now - ${told[$c]:-0} )) -ge 3600 ] && { alert "Needs a person: ${d% Going back*} Automatic rollback is off here: run everytick-rollback."; told[$c]=$now; }
                elif [ $(( now - last_rollback )) -ge 21600 ]; then
                  last_rollback=$now
                  alert "Repairing by itself: $d"
                  out=$(/opt/everytick/bin/everytick-rollback 2>&1 | tail -2 | tr '\n' ' ')
                  alert "Rollback: $out"
                  grace[everytick]=$((now + 60)); grace[everytick-worker]=$((now + 60))
                fi ;;
              tell)
                [ $(( now - ${told[$c]:-0} )) -ge 3600 ] && { alert "Needs a person: $d"; told[$c]=$now; } ;;
            esac ;;
        esac
      done <<< "$lines"
      for id in "${!opsbad[@]}"; do
        if [ -z "${seen[$id]:-}" ]; then [ -n "${opsalerted[$id]:-}" ] && alert "$id is healthy again"; unset "opsbad[$id]" "opsalerted[$id]" "told[$id]"; fi
      done
      unset seen
    fi
    unset okey
  fi
  sleep "$INTERVAL"
done
