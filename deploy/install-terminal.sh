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
# Releases are retained for explicit, separately reviewed cleanup. Data and env files are never touched.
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
ID=$(date -u +%Y%m%d%H%M%S)
[[ "$ID" =~ ^[0-9]{14}$ ]] || { echo "Invalid generated release ID" >&2; exit 1; }
DATA=$BASE/data
GATE="${GATE:-1}"                      # load-test the build before it goes live (GATE=0 to skip in an emergency)
STANDBY="${STANDBY:-0}"                # 1 = second origin: no maker, never the place points are written first
ENVDIR=/etc/everytick
NODE_MAJOR=22

log() { printf '\n== %s\n' "$*"; }

# New installers cooperate on this host; legacy installers do not use this lock.
[ ! -L "$BASE" ] || { echo "Deployment root is a symlink" >&2; exit 1; }
mkdir -p "$BASE/releases"
[ ! -L "$BASE/releases" ] && [ ! -L "$BASE/.install.lock" ] || { echo "Unsafe release directory or lock" >&2; exit 1; }
command -v flock >/dev/null || { echo "flock is required" >&2; exit 1; }
exec 9>"$BASE/.install.lock"
flock -n 9 || { echo "Another install holds the deployment lock" >&2; exit 1; }

check_space() {
  local available
  available=$(df -Pk "$1" | awk 'NR==2 {print $4}')
  [[ "$available" =~ ^[0-9]+$ ]] && [ "$available" -ge 5242880 ] || {
    echo "Insufficient or unreadable free space at $1: at least 5 GiB is required" >&2; return 1;
  }
}
check_space "$BASE/releases"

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
case "$PREV" in
  "$BASE"/releases/.pending.*) echo "Current release is an unfinished staging deployment; inspect before retrying" >&2; exit 1 ;;
esac
# On the release filesystem, outside releases/: /tmp can be a small tmpfs (as on the Tokyo standby).
tmp=$(mktemp -d "$BASE/.install-tmp.XXXXXXXX")
echo "Temporary install files will be retained at $tmp for explicit cleanup" >&2
check_space "$tmp"

if [ -n "$RELEASE" ]; then
log "prebuilt release"
case "$RELEASE" in
  s3://*) aws s3 cp "$RELEASE" "$tmp/release.tgz" --only-show-errors ;;
  http*) curl -fsS -m 900 -o "$tmp/release.tgz" "$RELEASE" ;;
  *) cp "$RELEASE" "$tmp/release.tgz" ;;
esac
# The wrapper passes the hash and id the primary shipped, so the standby installs exactly that artifact.
if [ -n "${EXPECT_SHA256:-}" ]; then
  [[ "$EXPECT_SHA256" =~ ^[0-9a-f]{64}$ ]] || { echo "Invalid expected release hash" >&2; exit 1; }
  actual_sha=$(python3 -c 'import hashlib, sys; print(hashlib.sha256(open(sys.argv[1], "rb").read()).hexdigest())' "$tmp/release.tgz")
  [ "$actual_sha" = "$EXPECT_SHA256" ] || { echo "ARTIFACT MISMATCH: sha256 $actual_sha, expected $EXPECT_SHA256"; exit 1; }
  echo "artifact sha256 verified $actual_sha"
fi
REL=$(mktemp -d "$BASE/releases/.pending.XXXXXXXX")
echo "Prebuilt staging will be retained at $REL for explicit cleanup" >&2
tar xzf "$tmp/release.tgz" -C "$REL"
rm -f -- "$tmp/release.tgz"
ID=$(cat "$REL/.release-id"); [[ "$ID" =~ ^[0-9]{14}$ ]] || { echo "release has an invalid id"; exit 1; }
if [ -n "${EXPECT_RELEASE_ID:-}" ] && [ "$ID" != "$EXPECT_RELEASE_ID" ]; then
  echo "ARTIFACT MISMATCH: release id $ID, expected $EXPECT_RELEASE_ID; staging retained at $REL"; exit 1
fi
FINAL="$BASE/releases/$ID"
if [ "$PREV" = "$FINAL" ]; then echo "release $ID is already live; staging retained at $REL"; exit 0; fi
[ ! -e "$FINAL" ] && [ ! -L "$FINAL" ] || { echo "release $ID already exists; staging retained at $REL"; exit 1; }
chmod 755 "$REL"
cd "$REL"
[ -f .next/standalone/server.js ] || { echo "release has no build"; exit 1; }
# runtime packages for the order relay (the web server carries its own inside the build)
REAL_PREV_NM=$([ -n "$PREV" ] && readlink -f "$PREV/node_modules" 2>/dev/null || true)
if [ -n "$REAL_PREV_NM" ] && [ -d "$REAL_PREV_NM" ] && cmp -s package-lock.json "$PREV/package-lock.json"; then cp -al "$REAL_PREV_NM" node_modules
else npm ci --omit=dev --no-audit --no-fund --legacy-peer-deps; fi
GATE=0
else

FINAL="$BASE/releases/$ID"
[ ! -e "$FINAL" ] && [ ! -L "$FINAL" ] || { echo "Release path already exists: $FINAL"; exit 1; }
REL=$(mktemp -d "$BASE/releases/.pending.XXXXXXXX")
chmod 755 "$REL"
log "source → $REL"
case "$SRC" in
  s3://*) aws s3 cp "$SRC" "$tmp/src.tgz" ;;
  *) cp "$SRC" "$tmp/src.tgz" ;;
esac
tar xzf "$tmp/src.tgz" -C "$REL"
rm -f -- "$tmp/src.tgz"
chmod 755 "$REL"
cd "$REL"
echo "$ID" > .release-id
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
    echo "Failed release retained at $REL for explicit cleanup."
    exit 1
  fi
fi

log "atomic promotion compatibility"
probe=$(mktemp -d "$BASE/releases/.promotion-check.XXXXXXXX")
echo "Promotion check retained at $probe for explicit cleanup" >&2
mkdir "$probe/.pending.check"
ln -s 00000000000000 "$probe/00000000000000"
python3 "$REL/deploy/promote-release.py" "$probe/.pending.check" "$probe/00000000000000"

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
chmod 755 "$BASE" "$BASE/static"; chmod -R a+rX "$BASE/static"

check_space "$BASE/releases"
check_space "$tmp"
log "switch → $REL"
ping_ok() { curl -fsS -m 2 "http://127.0.0.1:$1/api/ping" 2>/dev/null | grep -q '"ok":true'; }
web_ready() { curl -fsS -m 2 "http://127.0.0.1:3110/api/ping" 2>/dev/null | grep -Eq '"markets":[1-9]'; }
activate() { ln -sfn "$1" "$BASE/current.new" && mv -T "$BASE/current.new" "$APP"; }
# From here until the release is verified, promoted and recorded, any failure, error exit or INT/TERM/HUP puts
# the previous release back, but only while current still points at this install's release. SIGKILL cannot be
# trapped: then current may be left on hidden staging, the next install refuses, and an operator runs
# everytick-rollback <previous id>.
recover() {
  local rc=$? cur failed=0 i ready
  trap - EXIT; trap '' INT TERM HUP
  set +e
  [ "${armed:-0}" = 1 ] || exit "$rc"
  [ "$rc" != 0 ] || rc=1
  echo "RECOVERY: install failed with status $rc during the switch"
  cur=$(readlink -f "$APP" 2>/dev/null)
  if [ -n "$PREV" ] && [ "$cur" = "$PREV" ]; then
    echo "RECOVERY: current still points to the previous release $(basename "$PREV")"
  elif [ -n "$cur" ] && { [ "$cur" = "$STAGE" ] || [ "$cur" = "$FINAL" ]; }; then
    if [ -n "$PREV" ] && [ -d "$PREV/.next" ]; then
      echo "rolling back to $PREV"
      systemctl stop everytick-watch 2>/dev/null              # no watchdog rollback racing this one
      activate "$PREV" && [ "$(readlink -f "$APP")" = "$PREV" ] || { failed=1; echo "RECOVERY: could not point current back to $PREV"; }
      systemctl restart everytick-worker || failed=1
      ready=0; for i in $(seq 1 60); do ping_ok 3111 && { ready=1; break; }; sleep 1; done
      [ "$ready" = 1 ] || { failed=1; echo "RECOVERY: previous worker did not answer within 60 s"; }
      systemctl restart everytick || failed=1
      ready=0; for i in $(seq 1 90); do web_ready && { ready=1; break; }; sleep 1; done
      [ "$ready" = 1 ] || { failed=1; echo "RECOVERY: previous web did not become ready within 90 s"; }
      if [ "$maker_touched" = 1 ] && [ "$STANDBY" != "1" ]; then systemctl restart everytick-maker || failed=1; fi
      if [ "$site_backup" = 1 ] && [ -s "$NGINX_SITE.prev" ]; then
        { cp "$NGINX_SITE.prev" "$NGINX_SITE" && nginx -t && systemctl reload nginx; } || { failed=1; echo "RECOVERY: previous nginx site could not be restored"; }
      fi
      "$BASE/bin/et-change" repair "release $ID failed after the switch (status $rc); back to $(basename "$PREV")" || true
    else
      failed=1; echo "RECOVERY: previous release is unavailable; current left on $cur"
    fi
  else
    failed=1; echo "RECOVERY SKIPPED: current is ${cur:-unreadable}, not this install's release; left unchanged"
  fi
  if [ "$watch_was_active" = 1 ]; then systemctl start everytick-watch || failed=1
  else systemctl stop everytick-watch 2>/dev/null; fi
  if [ "$failed" = 0 ]; then echo "RECOVERY OK: current=$(basename "$(readlink -f "$APP")"); watchdog restored"
  else echo "RECOVERY FAILED: inspect before retrying; current=$(readlink -f "$APP" 2>/dev/null || echo unreadable)"; fi
  exit "$rc"
}
STAGE="$REL"; maker_touched=0; site_backup=0; watch_was_active=0
systemctl is-active -q everytick-watch 2>/dev/null && watch_was_active=1
trap recover EXIT; trap 'exit 130' INT; trap 'exit 143' TERM; trap 'exit 129' HUP
armed=1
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
  [ "$ok" = 1 ] && "$BASE/bin/et-change" repair "release $ID ran as root: it did not come up as user everytick" || true
fi
if [ "$ok" != 1 ]; then
  echo "NEW RELEASE NOT HEALTHY after 90 s"
  exit 1
fi
maker_touched=1
if [ "$STANDBY" = "1" ]; then systemctl disable --now everytick-maker 2>/dev/null || true
else systemctl enable everytick-maker >/dev/null 2>&1; systemctl restart everytick-maker; fi

log "nginx for $DOMAIN"
command -v nginx >/dev/null || $PKG nginx >/dev/null
mkdir -p /var/www/acme
# The canonical config needs the certificate; without one, keep whatever site file is there (certbot adds TLS below).
if [ -s "/etc/letsencrypt/live/$DOMAIN/fullchain.pem" ] || [ ! -s "$NGINX_SITE" ]; then
  if [ -s "$NGINX_SITE" ]; then cp "$NGINX_SITE" "$NGINX_SITE.prev"; site_backup=1; fi
  sed "s/everytick.xyz www.everytick.xyz/$DOMAIN www.$DOMAIN/; s#/live/everytick.xyz/#/live/$DOMAIN/#g" deploy/nginx-everytick-xyz.conf > "$NGINX_SITE"
  # the failover drill path answers 503 on the primary and 200 on the standby
  if [ "$STANDBY" = "1" ]; then sed -i 's#return 503 "primary\\n";#return 200 "standby\\n";#' "$NGINX_SITE"; fi
fi
[ "$NODESETUP" = deb ] && ln -sf "$NGINX_SITE" /etc/nginx/sites-enabled/everytick-xyz
nginx_ok=0
if nginx -t 2>/dev/null; then systemctl enable --now nginx && systemctl reload nginx && nginx_ok=1
else echo "nginx config rejected; restoring the previous site file"; [ -s "$NGINX_SITE.prev" ] && cp "$NGINX_SITE.prev" "$NGINX_SITE" && nginx -t && systemctl reload nginx && nginx_ok=1; fi
[ "$nginx_ok" = 1 ] || { echo "NGINX RELOAD FAILED: release $ID is not kept"; exit 1; }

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
    exit 1
  fi
fi

log "promote $ID"
if [ "$(readlink -f "$APP")" != "$REL" ]; then
  echo "The current release changed during verification; refusing promotion" >&2
  exit 1
fi
if ! python3 -c 'import os, sys; os.symlink(sys.argv[1], sys.argv[2])' "$ID" "$FINAL"; then
  echo "Release ID already reserved: $FINAL" >&2; exit 1
fi
if ! python3 "$REL/deploy/promote-release.py" "$REL" "$FINAL"; then
  echo "Atomic promotion failed" >&2; exit 1
fi
# Running processes may hold paths under the staging name, now a link to the release: the link is retained.
activate "$FINAL"
REL="$FINAL"
if [ "$(readlink -f "$APP")" != "$REL" ]; then
  echo "The current release changed during promotion" >&2
  exit 1
fi
systemctl start everytick-watch
"$BASE/bin/et-change" release "release $ID went live (was $(basename "${PREV:-none}"))" "$BASE/bin/everytick-rollback $(basename "${PREV:-none}")" || echo "WARNING: could not record release $ID" >&2
armed=0; trap - EXIT INT TERM HUP
echo "RELEASE_ID=$ID"
echo "Releases retained; deploy/release-cleanup.py reports candidates for review only."
df -h "$BASE/releases" || echo "WARNING: could not report release disk usage" >&2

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
  ship_file="$tmp/et-release.tgz"; shipped=0; ship_sha=
  if tar czf "$ship_file" --anchored --exclude=./node_modules --exclude=./.next/cache --exclude=./shots -C "$REL" .; then
    ship_sha=$(python3 -c 'import hashlib, sys; print(hashlib.sha256(open(sys.argv[1], "rb").read()).hexdigest())' "$ship_file") || ship_sha=
    if [[ "$ship_sha" =~ ^[0-9a-f]{64}$ ]]; then
      case "$SHIP" in
        s3://*) aws s3 cp "$ship_file" "$SHIP" --region ap-northeast-1 --only-show-errors && shipped=1 ;;
        *) curl -fsS -m 900 -T "$ship_file" "$SHIP" -o /dev/null && shipped=1 ;;
      esac
    fi
  fi
  [ "$shipped" = 1 ] && echo "shipped $(du -h "$ship_file" | cut -f1)" && echo "RELEASE_SHA256=$ship_sha"
  rm -f "$ship_file"
  # The release is verified and live here, but the standby must not install anything from this run.
  [ "$shipped" = 1 ] || { echo "SHIP FAILED (release $ID is live here; the standby was not updated)"; exit 1; }
fi
echo "done: https://$DOMAIN  release $ID"
