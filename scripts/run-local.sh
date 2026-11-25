#!/usr/bin/env bash
# Local run of the standalone build with the Helius URL read from a file (never echoed).
set -euo pipefail
cd "$(dirname "$0")/../.next/standalone"
export HELIUS_RPC="$(cat "${HELIUS_FILE:-/home/claude/.helius_rpc}")"
export DATA_DIR="${DATA_DIR:-$(cd ../.. && pwd)/data}" PORT="${PORT:-3100}" HOSTNAME="${HOSTNAME:-127.0.0.1}"
exec node server.js
