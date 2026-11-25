#!/usr/bin/env bash
# Copy static assets next to the standalone server (Next does not do this itself).
set -euo pipefail
cd "$(dirname "$0")/.."
rm -rf .next/standalone/public .next/standalone/.next/static
cp -r public .next/standalone/public
mkdir -p .next/standalone/.next && cp -r .next/static .next/standalone/.next/static
rm -rf .next/standalone/data
# native gRPC client (N-API): make sure the platform binary travels with the standalone server
for p in node_modules/@triton-one/yellowstone-grpc node_modules/@triton-one/yellowstone-grpc-napi-linux-x64-gnu; do
  if [ -d "$p" ] && [ ! -d ".next/standalone/$p" ]; then mkdir -p ".next/standalone/$(dirname "$p")"; cp -r "$p" ".next/standalone/$p"; fi
done
# sharp (token icon resizing) and its platform libs
for p in node_modules/sharp node_modules/@img; do
  if [ -d "$p" ] && [ ! -d ".next/standalone/$p" ]; then mkdir -p ".next/standalone/$(dirname "$p")"; cp -r "$p" ".next/standalone/$p"; fi
done
