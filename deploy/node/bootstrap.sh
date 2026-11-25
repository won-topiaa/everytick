#!/usr/bin/env bash
# everytick Solana RPC node bootstrap (Ubuntu 24.04, i4i.8xlarge: 2x NVMe -> RAID0 at /mnt/solana).
# Runs once as user-data. Idempotent enough to re-run by hand.
set -euxo pipefail
exec > >(tee -a /var/log/et-bootstrap.log) 2>&1

export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y mdadm xfsprogs curl jq htop iotop nvme-cli chrony ufw unzip bzip2 git build-essential pkg-config libssl-dev libudev-dev llvm libclang-dev protobuf-compiler

# --- storage: RAID0 of all instance-store NVMe (not the EBS root) ---
ROOTDEV=$(lsblk -no PKNAME "$(findmnt -no SOURCE /)" | head -1)
NVMES=()
for d in /dev/nvme*n1; do
  [ "$(basename "$d")" = "$ROOTDEV" ] && continue
  lsblk -no MOUNTPOINT "$d" | grep -q . && continue
  NVMES+=("$d")
done
if [ ! -e /dev/md0 ] && [ ${#NVMES[@]} -ge 1 ]; then
  if [ ${#NVMES[@]} -ge 2 ]; then
    mdadm --create --verbose /dev/md0 --level=0 --raid-devices=${#NVMES[@]} "${NVMES[@]}" --run
    mdadm --detail --scan >> /etc/mdadm/mdadm.conf
    update-initramfs -u
    DEV=/dev/md0
  else
    DEV=${NVMES[0]}
  fi
  mkfs.xfs -f "$DEV"
  mkdir -p /mnt/solana
  echo "$DEV /mnt/solana xfs defaults,noatime,nofail 0 0" >> /etc/fstab
fi
mkdir -p /mnt/solana
mountpoint -q /mnt/solana || mount /mnt/solana || true
mkdir -p /mnt/solana/{ledger,accounts,snapshots}

# --- kernel tuning (per Anza docs) ---
cat > /etc/sysctl.d/21-agave-validator.conf <<'SYS'
net.core.rmem_default = 134217728
net.core.rmem_max = 134217728
net.core.wmem_default = 134217728
net.core.wmem_max = 134217728
vm.max_map_count = 1000000
fs.nr_open = 1000000
SYS
sysctl -p /etc/sysctl.d/21-agave-validator.conf
cat > /etc/security/limits.d/90-solana-nofiles.conf <<'LIM'
* - nofile 1000000
LIM
mkdir -p /etc/systemd/system.conf.d
printf '[Manager]\nDefaultLimitNOFILE=1000000\n' > /etc/systemd/system.conf.d/90-solana.conf
systemctl daemon-reexec

# --- sol user + agave ---
# NOTE: the Anza install script ships the CLI only (no agave-validator since 2.x); the validator is built
# from source by deploy/node/build-agave.sh (tag = mainnet `getVersion`). XDP is off: ENA on AWS rejects
# XDP_UMEM_REG. The dynamic port range must span >= 27 ports on 4.4.
id sol >/dev/null 2>&1 || useradd -m -s /bin/bash sol
chown -R sol:sol /mnt/solana
AGAVE_VERSION="${AGAVE_VERSION:-stable}"
su - sol -c "sh -c \"\$(curl -sSfL https://release.anza.xyz/${AGAVE_VERSION}/install)\""
echo 'export PATH="$HOME/.local/share/solana/install/active_release/bin:$PATH"' >> /home/sol/.bashrc
su - sol -c 'export PATH="$HOME/.local/share/solana/install/active_release/bin:$PATH"; agave-validator --version; [ -f ~/validator-keypair.json ] || solana-keygen new -o ~/validator-keypair.json --no-bip39-passphrase -s'

# --- validator (non-voting RPC) service ---
cat > /home/sol/start-rpc.sh <<'RUN'
#!/usr/bin/env bash
export PATH="$HOME/.local/share/solana/install/active_release/bin:$PATH"
export RUST_LOG=solana=info,solana_metrics=warn
GEYSER=""
[ -f /home/sol/geyser/config.json ] && GEYSER="--geyser-plugin-config /home/sol/geyser/config.json"
exec agave-validator \
  --identity /home/sol/validator-keypair.json \
  --no-voting \
  --ledger /mnt/solana/ledger \
  --accounts /mnt/solana/accounts \
  --snapshots /mnt/solana/snapshots \
  --rpc-port 8899 \
  --rpc-bind-address 0.0.0.0 \
  --private-rpc \
  --full-rpc-api \
  --enable-rpc-transaction-history \
  --enable-extended-tx-metadata-storage \
  --account-index program-id \
  --account-index-include-key EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih \
  --dynamic-port-range 8000-8030 \
  --entrypoint entrypoint.mainnet-beta.solana.com:8001 \
  --entrypoint entrypoint2.mainnet-beta.solana.com:8001 \
  --entrypoint entrypoint3.mainnet-beta.solana.com:8001 \
  --entrypoint entrypoint4.mainnet-beta.solana.com:8001 \
  --entrypoint entrypoint5.mainnet-beta.solana.com:8001 \
  --known-validator 7Np41oeYqPefeNQEHSv1UDhYrehxin3NStELsSKCT4K2 \
  --known-validator GdnSyH3YtwcxFvQrVVJMm1JhTS4QVX7MFsX56uJLUfiZ \
  --known-validator DE1bawNcRJB9rVm3buyMVfr8mBEoyyu73NBovf2oXJsJ \
  --known-validator CakcnaRDHka2gXyfbEd2d3xsvkJkqsLw2akB3zsN1D2S \
  --only-known-rpc \
  --expected-genesis-hash 5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d \
  --wal-recovery-mode skip_any_corrupted_record \
  --limit-ledger-size 50000000 \
  --no-port-check \
  --no-xdp \
  --log - \
  $GEYSER
RUN
chmod +x /home/sol/start-rpc.sh; chown sol:sol /home/sol/start-rpc.sh

cat > /etc/systemd/system/agave-rpc.service <<'SVC'
[Unit]
Description=Agave RPC node (everytick)
After=network-online.target
Wants=network-online.target
StartLimitIntervalSec=0

[Service]
Type=simple
User=sol
Restart=always
RestartSec=5
LimitNOFILE=1000000
LogRateLimitIntervalSec=0
Environment=PATH=/home/sol/.local/share/solana/install/active_release/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
ExecStart=/home/sol/start-rpc.sh

[Install]
WantedBy=multi-user.target
SVC
systemctl daemon-reload
systemctl enable agave-rpc
# start only when the ledger disk is really mounted (instance store, not root)
if mountpoint -q /mnt/solana; then systemctl start agave-rpc; fi
echo "BOOTSTRAP_DONE $(date -u +%FT%TZ)"
