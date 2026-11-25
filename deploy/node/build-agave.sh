#!/usr/bin/env bash
# Build agave-validator from source on the node (run as root). VER = mainnet `getVersion` (solana-core).
set -euxo pipefail
VER="${VER:-v4.4.0}"
systemctl stop agave-rpc || true
apt-get install -y clang cmake make libssl-dev pkg-config libudev-dev protobuf-compiler llvm libclang-dev zlib1g-dev
su - sol -c "
set -eux
export PATH=\$HOME/.cargo/bin:\$PATH
[ -x \$HOME/.cargo/bin/cargo ] || curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal
source \$HOME/.cargo/env
cd \$HOME
[ -d agave ] || git clone --depth 1 --branch $VER https://github.com/anza-xyz/agave.git
cd agave && git fetch --depth 1 origin tag $VER && git checkout $VER
OUT=\$HOME/.local/share/solana/install/releases/$VER/solana-release
mkdir -p \$OUT
./scripts/cargo-install-all.sh --validator-only \$OUT
ln -sfn \$OUT \$HOME/.local/share/solana/install/active_release
\$OUT/bin/agave-validator --version
"
systemctl start agave-rpc
echo BUILD_DONE
