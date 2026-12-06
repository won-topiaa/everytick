#!/usr/bin/env bash
# everytick asset check. Requests every build asset of the live release (and every asset the main pages
# reference) and fails unless each one answers 200 with a script/style/font type — an HTML error page under
# an asset URL is exactly what broke pages for visitors once.
#   everytick-verify.sh local   through this host's nginx (used by the installer right after a release)
#   everytick-verify.sh public  through DNS + CDN, what a visitor gets (used by the watchdog)
set -u
MODE=${1:-local}; DOMAIN=${DOMAIN:-everytick.xyz}; APP=${APP:-/opt/everytick/current}
RESOLVE=(); [ "$MODE" = local ] && RESOLVE=(--resolve "$DOMAIN:443:127.0.0.1")
TMP=$(mktemp -d)
trap 'rm -f "$TMP/urls" "$TMP/page" "$TMP/bad" "$TMP/all" "$TMP/candles"; rmdir "$TMP"' EXIT
( cd "$APP/.next/static" 2>/dev/null && find . -type f \( -name '*.js' -o -name '*.css' -o -name '*.woff2' \) | sed 's#^\./#/_next/static/#' ) > "$TMP/urls"
# The product is one screen (/os) and the front page: both must answer, and their scripts are checked below.
for p in / /os /docs /docs/perps; do
  code=$(curl -s -m 15 "${RESOLVE[@]}" -o "$TMP/page" -w '%{http_code}' "https://$DOMAIN$p")
  [ "$code" = 200 ] || echo "PAGE $p $code" >> "$TMP/bad"
  grep -o '/_next/static/[^"'"'"' )\\]*' "$TMP/page" 2>/dev/null >> "$TMP/urls"
done
# The pages the site had are addresses now: each must send its visitor into the one screen (lib/sitemap.ts OLD_PAGES).
for p in /home /trade /tokens /stocks /portfolio /points /account /markets /earn /alerts; do
  out=$(curl -s -m 15 "${RESOLVE[@]}" -o /dev/null -w '%{http_code} %{redirect_url}' "https://$DOMAIN$p")
  case "$out" in
    30[1278]\ *"/os"*) ;;
    *) echo "PAGE $p -> $out (expected a redirect into /os)" >> "$TMP/bad" ;;
  esac
done
# /trade answers by its query. Two different links must get two different answers, and the answer must say it is
# never to be stored (the edge keys this path without the query: a stored answer goes to every later visitor).
a=$(curl -s -m 15 "${RESOLVE[@]}" -o /dev/null -w '%{redirect_url}' "https://$DOMAIN/trade?market=SOL")
b=$(curl -s -m 15 "${RESOLVE[@]}" -o /dev/null -w '%{redirect_url}' "https://$DOMAIN/trade?tab=maker")
case "$a" in *"market=SOL"*) ;; *) echo "PAGE /trade?market=SOL -> $a" >> "$TMP/bad" ;; esac
case "$b" in *"add=maker"*) ;; *) echo "PAGE /trade?tab=maker -> $b" >> "$TMP/bad" ;; esac
curl -s -m 15 "${RESOLVE[@]}" -o /dev/null -D - "https://$DOMAIN/trade?market=SOL" | grep -qi '^cache-control:.*no-store' || echo "PAGE /trade may be stored by the edge (no no-store)" >> "$TMP/bad"
sort -u "$TMP/urls" | grep -E '\.(js|css|woff2)$' > "$TMP/all"
check() {
  out=$(curl -g -s -m 15 "$@" -o /dev/null -w '%{http_code} %{content_type}' "https://$DOMAIN$U")
  case "$out" in
    "200 application/javascript"*|"200 text/javascript"*|"200 text/css"*|"200 font/"*|"200 application/font"*|"200 application/octet-stream"*) ;;
    *) echo "ASSET $U -> $out" ;;
  esac
}
export -f check; export DOMAIN
while read -r U; do export U; check "${RESOLVE[@]}" & while [ "$(jobs -r | wc -l)" -ge 12 ]; do wait -n; done; done < "$TMP/all" >> "$TMP/bad"
wait
# The charts a visitor gets, through the CDN: the default markets' 1-minute candles must be there, reach the
# current minute and say which source they are from. (The terminal's own audit covers every market from inside.)
if [ "$MODE" = public ]; then
  for sym in SOL BTC NVDA; do
    curl -s -m 15 "https://$DOMAIN/api/live/candles?symbol=$sym&interval=60" -o "$TMP/candles"
    python3 - "$TMP/candles" "$sym" >> "$TMP/bad" 2>/dev/null <<'PY' || echo "CHART $sym could not be read" >> "$TMP/bad"
import json, sys, time
j = json.load(open(sys.argv[1])); t = j["cols"]["t"]; sym = sys.argv[2]
if len(t) < 100: print("CHART", sym, "has", len(t), "bars")
elif time.time() - t[-1] > 240: print("CHART", sym, "stops", int(time.time() - t[-1]), "s before now")
elif any(b <= a for a, b in zip(t, t[1:])): print("CHART", sym, "bars out of order")
elif not j.get("feed"): print("CHART", sym, "names no source")
PY
  done
fi
n=$(wc -l < "$TMP/all"); b=0; [ -s "$TMP/bad" ] && b=$(wc -l < "$TMP/bad")
if [ "$b" -gt 0 ]; then echo "verify $MODE: $b of $n bad"; head -8 "$TMP/bad"; exit 1; fi
echo "verify $MODE: $n assets ok"
