#!/usr/bin/env bash
# Turn on self-hosted Jupiter once /etc/metis/metis.env has a BINARY_KEY. Safe to re-run.
set -euo pipefail
grep -Eq '^BINARY_KEY=.+' /etc/metis/metis.env || { echo "BINARY_KEY missing in /etc/metis/metis.env"; exit 1; }
# Geyser limits: Metis subscribes to every AMM account it routes through
G=/home/sol/geyser/config.json
cp $G /root/geyser-config.json.bak.$(date +%Y%m%d%H%M)
python3 - "$G" <<'PY'
import json,sys
p=sys.argv[1]; c=json.load(open(p)); g=c['grpc']
g['channel_capacity']='1_000_000'; g['max_decoding_message_size']='1_000_000_000'
f=g['filter_limits']; f['accounts'].update({'max':16,'account_max':1_000_000,'owner_max':1000})
json.dump(c,open(p,'w'),indent=2)
PY
echo "geyser limits raised; they apply at the next agave restart (Metis falls back to RPC polling meanwhile only if it must)"
systemctl daemon-reload
systemctl enable --now metis
for i in $(seq 1 60); do curl -sf -m 2 "http://127.0.0.1:8090/quote?inputMint=So11111111111111111111111111111111111111112&outputMint=EPjFWdzEgnoxSzMhCPCK3vxYrnDcY9aHTSrCtYWPt1v&amount=100000000&slippageBps=50" >/dev/null && break; sleep 5; done
curl -s -m 3 "http://127.0.0.1:8090/quote?inputMint=So11111111111111111111111111111111111111112&outputMint=EPjFWdzEgnoxSzMhCPCK3vxYrnDcY9aHTSrCtYWPt1v&amount=100000000&slippageBps=50" | head -c 200; echo
# terminal: Metis first, public Jupiter as fallback
E=/etc/everytick/terminal.env
grep -q '^JUP_SWAP_URLS=' $E && sed -i 's#^JUP_SWAP_URLS=.*#JUP_SWAP_URLS=http://127.0.0.1:8090,https://lite-api.jup.ag/swap/v1#' $E || echo 'JUP_SWAP_URLS=http://127.0.0.1:8090,https://lite-api.jup.ag/swap/v1' >> $E
systemctl restart everytick
echo done
