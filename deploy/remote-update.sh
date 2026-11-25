#!/usr/bin/env bash
# Runs ON et-web (via SSM): stop any half-finished install, refresh from the S3 tarball, rebuild, restart, report.
# Usage: SRC=s3://bucket/transfer/terminal/src.tgz DOMAIN=everytick.xyz bash remote-update.sh
set -uo pipefail
SRC="${SRC:?}"; DOMAIN="${DOMAIN:-everytick.xyz}"
pkill -f install-terminal.sh 2>/dev/null; pkill -f "next build" 2>/dev/null; pkill -f "npm ci" 2>/dev/null; sleep 2
# a placeholder key left in the env file would make Pulse call the model with a bogus key
sed -i '/EVERYTICK_AGENT_LLM_API_KEY=YOUR_KEY/d' /etc/everytick/terminal.env 2>/dev/null || true
cd /tmp && aws s3 cp "$SRC" src.tgz >/dev/null && tar xzf src.tgz deploy/install-terminal.sh
SRC="$SRC" DOMAIN="$DOMAIN" bash /tmp/deploy/install-terminal.sh 2>&1 | tail -25
echo "==SVC"; systemctl is-active everytick everytick-maker
echo "==HEALTH"; curl -s -m 8 http://127.0.0.1:3110/api/health | head -c 300; echo
echo "==AGENT"; curl -s -m 5 http://127.0.0.1:3110/api/agent; echo
echo "==443"; grep -rn -E "listen|server_name|ssl_certificate |include" /etc/nginx/nginx.conf /etc/nginx/conf.d/ 2>/dev/null
echo "==LIVE"; ls /etc/letsencrypt/live/ 2>&1; tail -6 /var/log/letsencrypt/letsencrypt.log 2>/dev/null
echo "==TLS"; curl -sk -m 8 --resolve "$DOMAIN:443:127.0.0.1" "https://$DOMAIN/api/health" | head -c 200; echo
if ! systemctl is-active -q everytick; then echo "==JOURNAL"; journalctl -u everytick -n 20 --no-pager -o cat; fi
