#!/usr/bin/env bash
# Install or update the everytick terminal on an Ubuntu/Debian host (run as root, e.g. through SSM).
#
#   SRC=s3://bucket/transfer/terminal/src.tgz DOMAIN=everytick.xyz bash install-terminal.sh
#
# SRC      tarball of the repo's web/ directory (made by `tar czf src.tgz -C web .` without node_modules)
#          either an s3:// URL (aws cli on the host) or a local path
# DOMAIN   public host name; nginx serves it on :80 and certbot adds :443 (skip TLS with TLS=0)
#
# Releases: each run builds into /opt/everytick/releases/<utc time>, load-tests that build on spare ports
# (scripts/loadtest.mjs: 100k tokens, hundreds of users) and only then points /opt/everytick/current at it and
# restarts worker → web. If the new web process is not healthy within 90 s the previous release is restored.
# The last three releases are kept. Data and env files are never touched.
#
# Second origin (standby): the primary packs the release it just verified (SHIP=<presigned PUT url>) and the
# standby installs that exact build (RELEASE=<s3:// or https url> STANDBY=1): no build and no load test on the
# standby host, and both origins serve byte-identical assets, so a page from one loads its scripts from either.
set -euo pipefail

RELEASE="${RELEASE:-}"                 # prebuilt release tarball made by SHIP on the primary
SHIP="${SHIP:-}"                       # presigned PUT url: upload this release after it went live
[ -n "$RELEASE" ] || SRC="${SRC:?SRC=s3://... or /path/src.tgz (or RELEASE=<prebuilt release>)}"
DOMAIN="${DOMAIN:-everytick.xyz}"
TLS="${TLS:-1}"
BASE=/opt/everytick
APP=$BASE/current                      # symlink to the live release
REL=$BASE/releases/$(date -u +%Y%m%d%H%M%S)
DATA=$BASE/data
GATE="${GATE:-1}"                      # load-test the build before it goes live (GATE=0 to skip in an emergency)
STANDBY="${STANDBY:-0}"                # 1 = second origin: no maker, never the place points are written first
ENVDIR=/etc/everytick
NODE_MAJOR=22

log() { printf '\n== %s\n' "$*"; }

# Debian/Ubuntu (apt, sites-enabled) or Amazon Linux / RHEL (dnf, conf.d)
if command -v dnf >/dev/null; then PKG="dnf install -y"; NGINX_SITE=/etc/nginx/conf.d/everytick-xyz.conf; NODESETUP=rpm
else PKG="apt-get install -y"; NGINX_SITE=/etc/nginx/sites-available/everytick-xyz; NODESETUP=deb; fi

log "node $NODE_MAJOR"
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt "$NODE_MAJOR" ]; then
  curl -fsSL "https://${NODESETUP}.nodesource.com/setup_${NODE_MAJOR}.x" | bash -
  $PKG nodejs
fi
node -v

log "swap (next build needs ~2 GB)"
if [ "$(free -m | awk '/Mem:/{print $2}')" -lt 3500 ] && [ ! -f /swapfile ]; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
  grep -q /swapfile /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

mkdir -p "$DATA" "$ENVDIR" "$BASE/static/_next/static" "$BASE/bin" "$BASE/releases"
PREV=$(readlink -f "$APP" 2>/dev/null || true)
[ -d "${PREV:-/nonexistent}" ] || PREV=$( [ -d "$BASE/web/.next" ] && echo "$BASE/web" || true )
tmp=$(mktemp -d)

if [ -n "$RELEASE" ]; then
log "prebuilt release"
case "$RELEASE" in
  s3://*) aws s3 cp "$RELEASE" "$tmp/release.tgz" --only-show-errors ;;
  http*) curl -fsS -m 900 -o "$tmp/release.tgz" "$RELEASE" ;;
  *) cp "$RELEASE" "$tmp/release.tgz" ;;
esac
INC="$BASE/releases/.incoming"; rm -rf "$INC"; mkdir -p "$INC"
tar xzf "$tmp/release.tgz" -C "$INC"; rm -rf "$tmp"
ID=$(cat "$INC/.release-id"); case "$ID" in ''|*[!0-9]*) echo "release has no id"; exit 1 ;; esac
REL="$BASE/releases/$ID"
if [ "$PREV" = "$REL" ]; then echo "release $ID is already live"; rm -rf "$INC"; exit 0; fi
rm -rf "$REL"; mv "$INC" "$REL"; cd "$REL"
[ -f .next/standalone/server.js ] || { echo "release has no build"; exit 1; }
# runtime packages for the order relay (the web server carries its own inside the build)
REAL_PREV_NM=$([ -n "$PREV" ] && readlink -f "$PREV/node_modules" 2>/dev/null || true)
if [ -n "$REAL_PREV_NM" ] && [ -d "$REAL_PREV_NM" ] && cmp -s package-lock.json "$PREV/package-lock.json"; then cp -al "$REAL_PREV_NM" node_modules
else npm ci --omit=dev --no-audit --no-fund --legacy-peer-deps; fi
GATE=0
else

log "source → $REL"
mkdir -p "$REL"
case "$SRC" in
  s3://*) aws s3 cp "$SRC" "$tmp/src.tgz" ;;
  *) cp "$SRC" "$tmp/src.tgz" ;;
esac
tar xzf "$tmp/src.tgz" -C "$REL"
rm -rf "$tmp"
cd "$REL"
basename "$REL" > .release-id
[ -n "${GIT_COMMIT:-}" ] && echo "$GIT_COMMIT" > .git-commit || true

log "build"
# same lockfile as the live release: reuse its node_modules (hard links, instant) instead of a fresh install
REAL_PREV_NM=$([ -n "$PREV" ] && readlink -f "$PREV/node_modules" 2>/dev/null || true)
if [ -n "$REAL_PREV_NM" ] && [ -d "$REAL_PREV_NM" ] && cmp -s package-lock.json "$PREV/package-lock.json"; then cp -al "$REAL_PREV_NM" node_modules
else npm ci --no-audit --no-fund --legacy-peer-deps; fi
# NEXT_PUBLIC_* settings (Privy app id…) are baked into the client bundle at build time
if [ -s "$ENVDIR/terminal.env" ]; then
  public_line=0
  while IFS= read -r line || [ -n "$line" ]; do
    public_line=$((public_line + 1))
    case "$line" in NEXT_PUBLIC_*=*)
      key="${line%%=*}"; value="${line#*=}"
      if [[ ! "$key" =~ ^NEXT_PUBLIC_[A-Z0-9_]+$ ]]; then
        echo "Invalid NEXT_PUBLIC setting on line $public_line" >&2; exit 1
      fi
      case "$value" in \"*\"|\'*\') value="${value:1:${#value}-2}" ;; esac
      if [[ "$value" == *\"* || "$value" == *\'* || "$value" == *\\* || "$value" == *$'\r'* || "$value" == *" #"* ]]; then
        echo "Unsupported NEXT_PUBLIC quoting, escape or comment on line $public_line" >&2; exit 1
      fi
      export "$key=$value"
    ;; esac
  done < "$ENVDIR/terminal.env"
fi
if [ "${SKIP_TESTS:-0}" != "1" ]; then
  log "unit tests"
  npm test
fi
NEXT_TELEMETRY_DISABLED=1 npm run build
bash scripts/assemble.sh
fi

if [ "$GATE" = "1" ]; then
  log "gate (load test on spare ports)"
  CORES=$(nproc)
  USERS=$([ "$CORES" -ge 8 ] && echo 300 || echo 80); STREAMS=$([ "$CORES" -ge 8 ] && echo 100 || echo 30); TOKENS=$([ "$CORES" -ge 8 ] && echo 100000 || echo 40000)
  GENV=$(grep -E '^(SOLANA_RPC|GEYSER_URL|DATA_API_URL|DATA_WS_URL)=' "$ENVDIR/terminal.env" 2>/dev/null | xargs || true)
  if ! env $GENV node scripts/loadtest.mjs --tokens "$TOKENS" --users "$USERS" --streams "$STREAMS" --seconds 40; then
    echo "GATE FAILED: this build is not going live. The running release is untouched."
    cd /; rm -rf "$REL"
    exit 1
  fi
fi

log "env files"
# shared secret between the web app and the maker service
if [ ! -s "$ENVDIR/shared.env" ]; then
  echo "MAKER_SECRET=$(openssl rand -hex 24)" > "$ENVDIR/shared.env"
fi
# maker key store master key; paper only until MAKER_LIVE=1 is added here
if [ ! -s "$ENVDIR/maker.env" ]; then
  echo "MAKER_MASTER_KEY=$(openssl rand -base64 32)" > "$ENVDIR/maker.env"
fi
# settings an operator may edit (RPC list, builder key, LLM key); created once, never overwritten
if [ ! -s "$ENVDIR/terminal.env" ]; then
  cat > "$ENVDIR/terminal.env" <<EOF
# comma separated; the first is preferred, the rest take over on errors or 429s
SOLANA_RPC=https://api.mainnet.solana.com,https://solana-rpc.publicnode.com
# HELIUS_RPC=https://mainnet.helius-rpc.com/?api-key=...
# EVERYTICK_BUILDER_PUBKEY=
# Privy (email/Google/X logins + embedded Solana wallet). Public app id from dashboard.privy.io; without it the
# plain wallet-standard connect (Phantom/Solflare/Backpack) is used.
# NEXT_PUBLIC_PRIVY_APP_ID=
# Swap fee: bps and the SOL treasury that receives it
# SWAP_FEE_BPS=100
# SWAP_TREASURY_PUBKEY=
# Pulse model: anthropic | openai | <OpenAI-compatible base URL>; without a key Pulse runs on rules only
# EVERYTICK_AGENT_LLM_PROVIDER=anthropic
# EVERYTICK_AGENT_LLM_API_KEY=
# EVERYTICK_AGENT_LLM_MODEL=claude-haiku-5-5
POINTS_DB=$DATA/points.sqlite
DATA_DIR=$DATA
NEWS_CACHE=$DATA/news-thumbs
EOF
fi
chmod 600 "$ENVDIR"/*.env

log "systemd"
install -m 644 deploy/everytick.service /etc/systemd/system/everytick.service
install -m 644 deploy/everytick-worker.service /etc/systemd/system/everytick-worker.service
install -m 644 deploy/everytick-maker.service /etc/systemd/system/everytick-maker.service
install -m 644 deploy/everytick-watch.service /etc/systemd/system/everytick-watch.service
install -m 755 deploy/everytick-watch.sh "$BASE/bin/everytick-watch.sh"
install -m 755 deploy/everytick-verify.sh "$BASE/bin/everytick-verify.sh"
install -m 755 deploy/everytick-rollback.sh "$BASE/bin/everytick-rollback"
install -m 755 deploy/et-change.sh "$BASE/bin/et-change"; ln -sf "$BASE/bin/et-change" /usr/local/bin/et-change; ln -sf "$BASE/bin/everytick-rollback" /usr/local/bin/everytick-rollback
# A standby shares its host with other services: it gets a memory ceiling, a smaller token registry, no
# special treatment from the OOM killer, and says so in /api/ping.
for u in everytick everytick-worker; do
  if [ "$STANDBY" = "1" ]; then
    mkdir -p "/etc/systemd/system/$u.service.d"
    { echo "[Service]"; echo "Environment=ET_STANDBY=1"; echo "OOMScoreAdjust=0"
      if [ "$u" = everytick-worker ]; then echo "Environment=TOKENS_MAX_TRACKED=40000"; echo "MemoryMax=3G"; else echo "MemoryMax=2500M"; fi
    } > "/etc/systemd/system/$u.service.d/standby.conf"
  else rm -f "/etc/systemd/system/$u.service.d/standby.conf"; fi
done
if [ "$STANDBY" = "1" ]; then touch "$ENVDIR/watch.env"; grep -q '^WATCH_PUBLIC=' "$ENVDIR/watch.env" || echo "WATCH_PUBLIC=0" >> "$ENVDIR/watch.env"; fi
sed -i "s|/opt/everytick-terminal/data|$DATA|g" /etc/systemd/system/everytick-maker.service
grep -q terminal.env /etc/systemd/system/everytick-maker.service || sed -i "s|^EnvironmentFile=/etc/everytick/shared.env|EnvironmentFile=/etc/everytick/shared.env\nEnvironmentFile=-/etc/everytick/terminal.env|" /etc/systemd/system/everytick-maker.service
# Unprivileged services (NONROOT=0 to keep root): web, worker and maker run as the system user everytick; only
# et-agentd (gVisor sandboxes for the personal agent) and the watchdog stay root. What the services write: the data
# dir (and the old /opt/everytick-terminal one where it still exists), /var/lib/everytick (ops state), each
# release's .next/cache. If the new release does not come up this way, the switch below puts root back first.
NONROOT="${NONROOT:-1}"
nonroot_on() {
  id everytick >/dev/null 2>&1 || useradd --system --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin everytick
  # Next's image cache: under the release, and under .next/standalone, where the server moves its working directory
  mkdir -p "$DATA" /var/lib/everytick "$REL/.next/cache" "$REL/.next/standalone/.next/cache"
  # only what is not theirs yet: the data dir holds every tape and report, and a full walk each release is minutes
  for d in "$DATA" "$REL/.next/cache" "$REL/.next/standalone/.next/cache" /opt/everytick-terminal; do
    [ -d "$d" ] && find "$d" \( ! -user everytick -o ! -group everytick \) -exec chown -h everytick:everytick {} +
  done
  chgrp -R everytick /var/lib/everytick && chmod -R g+rwX /var/lib/everytick && chmod g+s /var/lib/everytick
  for u in everytick everytick-worker everytick-maker; do
    mkdir -p "/etc/systemd/system/$u.service.d"
    # the maker's own unit is already stricter (ProtectSystem=strict with its data dir writable): a drop-in that
    # said "full" would loosen it, so the maker gets the user alone
    if [ "$u" = everytick-maker ]; then printf '[Service]\nUser=everytick\nGroup=everytick\n' > "/etc/systemd/system/$u.service.d/nonroot.conf"
    else printf '[Service]\nUser=everytick\nGroup=everytick\nProtectSystem=full\nProtectHome=true\nPrivateTmp=true\n' > "/etc/systemd/system/$u.service.d/nonroot.conf"; fi
  done
  echo "AGENTD_GID=$(getent group everytick | cut -d: -f3)" > "$ENVDIR/agentd.env"
}
nonroot_off() {
  rm -f /etc/systemd/system/everytick.service.d/nonroot.conf /etc/systemd/system/everytick-worker.service.d/nonroot.conf /etc/systemd/system/everytick-maker.service.d/nonroot.conf
  systemctl daemon-reload
}
if [ "$NONROOT" = "1" ]; then nonroot_on; else nonroot_off; fi
systemctl daemon-reload

log "static assets (kept across releases)"
cp -r .next/static/. "$BASE/static/_next/static/"
find "$BASE/static/_next/static" -type f -mtime +14 -delete 2>/dev/null || true
chmod 755 "$BASE" "$BASE/static"; chmod -R a+rX "$BASE/static"

log "switch → $REL"
ping_ok() { curl -fsS -m 2 "http://127.0.0.1:$1/api/ping" 2>/dev/null | grep -q '"ok":true'; }
web_ready() { curl -fsS -m 2 "http://127.0.0.1:3110/api/ping" 2>/dev/null | grep -Eq '"markets":[1-9]'; }
activate() { ln -sfn "$1" "$BASE/current.new" && mv -T "$BASE/current.new" "$APP"; }
activate "$REL"
# the daemon runs the live release's own program: started once the new release is the live one
systemctl stop everytick-watch 2>/dev/null || true          # no watchdog restarts in the middle of a deploy
systemctl enable everytick everytick-worker everytick-watch >/dev/null 2>&1
systemctl restart everytick-worker
for i in $(seq 1 60); do ping_ok 3111 && break; sleep 1; done
systemctl restart everytick
ok=0; for i in $(seq 1 90); do web_ready && { ok=1; break; }; sleep 1; done
if [ "$ok" != 1 ] && [ "$NONROOT" = "1" ]; then
  echo "not healthy as user everytick: trying the same release as root before rolling back"
  nonroot_off; systemctl restart everytick-worker; for i in $(seq 1 60); do ping_ok 3111 && break; sleep 1; done
  systemctl restart everytick; for i in $(seq 1 90); do web_ready && { ok=1; break; }; sleep 1; done
  [ "$ok" = 1 ] && "$BASE/bin/et-change" repair "release $(basename "$REL") ran as root: it did not come up as user everytick" || true
fi
if [ "$ok" != 1 ]; then
  echo "NEW RELEASE NOT HEALTHY after 90 s"
  if [ -n "$PREV" ] && [ -d "$PREV/.next" ]; then
    echo "rolling back to $PREV"
    activate "$PREV"; systemctl restart everytick-worker everytick
    "$BASE/bin/et-change" repair "release $(basename "$REL") failed to start; back to $(basename "$PREV")" || true
  fi
  systemctl start everytick-watch || true
  exit 1
fi
if [ "$STANDBY" = "1" ]; then systemctl disable --now everytick-maker 2>/dev/null || true
else systemctl enable everytick-maker >/dev/null 2>&1; systemctl restart everytick-maker; fi
systemctl start everytick-watch
"$BASE/bin/et-change" release "release $(basename "$REL") went live (was $(basename "${PREV:-none}"))" "$BASE/bin/everytick-rollback $(basename "${PREV:-none}")" || true
# keep the three newest releases
ls -1dt "$BASE"/releases/* 2>/dev/null | tail -n +4 | xargs -r rm -rf

log "nginx for $DOMAIN"
command -v nginx >/dev/null || $PKG nginx >/dev/null
mkdir -p /var/www/acme
# The canonical config needs the certificate; without one, keep whatever site file is there (certbot adds TLS below).
if [ -s "/etc/letsencrypt/live/$DOMAIN/fullchain.pem" ] || [ ! -s "$NGINX_SITE" ]; then
  [ -s "$NGINX_SITE" ] && cp "$NGINX_SITE" "$NGINX_SITE.prev"
  sed "s/everytick.xyz www.everytick.xyz/$DOMAIN www.$DOMAIN/; s#/live/everytick.xyz/#/live/$DOMAIN/#g" deploy/nginx-everytick-xyz.conf > "$NGINX_SITE"
  # the failover drill path answers 503 on the primary and 200 on the standby
  if [ "$STANDBY" = "1" ]; then sed -i 's#return 503 "primary\\n";#return 200 "standby\\n";#' "$NGINX_SITE"; fi
fi
[ "$NODESETUP" = deb ] && ln -sf "$NGINX_SITE" /etc/nginx/sites-enabled/everytick-xyz
if nginx -t 2>/dev/null; then systemctl enable --now nginx && systemctl reload nginx
else echo "nginx config rejected; restoring the previous site file"; [ -s "$NGINX_SITE.prev" ] && cp "$NGINX_SITE.prev" "$NGINX_SITE" && nginx -t && systemctl reload nginx; fi

if [ "$TLS" = "1" ]; then
  log "tls"
  command -v certbot >/dev/null || $PKG certbot python3-certbot-nginx >/dev/null 2>&1 || { $PKG python3-pip augeas-libs >/dev/null 2>&1; pip3 install -q certbot certbot-nginx; }
  certbot --nginx --non-interactive --agree-tos --register-unsafely-without-email --redirect -d "$DOMAIN" -d "www.$DOMAIN" || echo "certbot failed: DNS may not have reached this host yet; re-run with the same command later"
fi

log "assets"
# Every script and stylesheet of the new release must load through nginx before the release is kept.
if [ -s "/etc/letsencrypt/live/$DOMAIN/fullchain.pem" ]; then
  if ! DOMAIN="$DOMAIN" APP="$APP" "$BASE/bin/everytick-verify.sh" local; then
    echo "NEW RELEASE SERVES BROKEN ASSETS"
    if [ -n "$PREV" ] && [ -d "$PREV/.next" ]; then
      echo "rolling back to $PREV"
      activate "$PREV"; systemctl restart everytick-worker; sleep 5; systemctl restart everytick
      "$BASE/bin/et-change" repair "release $(basename "$REL") served broken files; back to $(basename "$PREV")" || true
    fi
    exit 1
  fi
fi

log "health"
curl -fsS http://127.0.0.1:3110/api/health | head -c 400 || true
echo
# warm the pages so the first visitor does not pay for module loading
for p in / /home /tokens /stocks /trade /portfolio /points; do curl -s -o /dev/null -m 20 -w "warm $p %{http_code} %{time_total}s\n" "http://127.0.0.1:3110$p"; done
curl -s -m 5 http://127.0.0.1:3111/api/worker/health | head -c 300; echo
systemctl is-active everytick everytick-worker everytick-watch $([ "$STANDBY" = "1" ] || echo everytick-maker) | tr '\n' ' '; echo
echo "runs as: web $(ps -o user= -p "$(systemctl show -p MainPID --value everytick)" 2>/dev/null), worker $(ps -o user= -p "$(systemctl show -p MainPID --value everytick-worker)" 2>/dev/null); agentd $(systemctl is-active et-agentd 2>/dev/null)"
if [ -n "$SHIP" ]; then
  log "ship release to the standby store"
  if tar czf /tmp/et-release.tgz --anchored --exclude=./node_modules --exclude=./.next/cache --exclude=./shots -C "$REL" .; then
    case "$SHIP" in
      s3://*) aws s3 cp /tmp/et-release.tgz "$SHIP" --region ap-northeast-1 --only-show-errors && echo "shipped $(du -h /tmp/et-release.tgz | cut -f1)" || echo "SHIP FAILED (the release itself is live)" ;;
      *) curl -fsS -m 900 -T /tmp/et-release.tgz "$SHIP" -o /dev/null && echo "shipped $(du -h /tmp/et-release.tgz | cut -f1)" || echo "SHIP FAILED (the release itself is live)" ;;
    esac
  else
    echo "SHIP FAILED (the release itself is live)"
  fi
  rm -f /tmp/et-release.tgz
fi
echo "done: https://$DOMAIN  release $(basename "$REL")"
