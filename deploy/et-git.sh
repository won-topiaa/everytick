#!/usr/bin/env bash
# Team Internal Git & Zero-Regression Deploy CLI for everytick-web (zero-SSH, AWS CLI + SSM + S3)
#
# Commands:
#   et-git.sh clone [dir]          Clone internal repo from S3 bundle into [dir] (default: ./everytick-web)
#   et-git.sh pull                 Pull latest main + tags from internal Git bundle (fast-forward only)
#   et-git.sh push [branch]        Push branch to et-node bare repo (runs pre-receive tests + tsc + secret scan)
#                                  and syncs Tokyo et-web mirror automatically
#   et-git.sh status               Compare Git HEAD and live releases across Frankfurt et-node, Tokyo et-web, and S3
#   et-git.sh deploy [ref]         Build & verify exact Git commit on et-node, ship byte-identical release to Tokyo
#                                  et-web, tag release/<id>, sync Git mirrors, and invalidate CloudFront
#   et-git.sh rollback [rel_id]    Roll back both Frankfurt et-node and Tokyo et-web to previous/specified release
set -euo pipefail

PRIMARY_REGION="${ET_PRIMARY_REGION:-eu-central-1}"
PRIMARY_ID="${ET_PRIMARY_ID:?Set ET_PRIMARY_ID to the primary instance ID}"
STANDBY_REGION="${ET_STANDBY_REGION:-ap-northeast-1}"
STANDBY_ID="${ET_STANDBY_ID:?Set ET_STANDBY_ID to the standby instance ID}"
S3_BUCKET="${ET_S3_BUCKET:?Set ET_S3_BUCKET to the deployment bucket}"
S3_REGION="${ET_S3_REGION:-ap-northeast-1}"
S3_GIT="s3://${S3_BUCKET}/transfer/state/git"
S3_REL="s3://${S3_BUCKET}/transfer/state/releases"
CF_DIST="${ET_CF_DIST:?Set ET_CF_DIST to the CloudFront distribution ID}"

need() { command -v "$1" >/dev/null 2>&1 || { echo "Missing required command: $1" >&2; exit 1; }; }
need aws; need git; need python3

ssm_exec() {
  local region="$1" iid="$2" script="$3" timeout="${4:-1200}"
  local b64 params_file cid st rc
  b64=$(printf '%s' "$script" | base64 | tr -d '\n')
  params_file=$(mktemp)
  python3 - "$b64" "$timeout" "$params_file" << 'PY'
import json, sys
b64, timeout, out = sys.argv[1:4]
cmd = f"printf '%s' '{b64}' | base64 -d > /tmp/_et_git_ssm.sh && bash /tmp/_et_git_ssm.sh; rc=$?; rm -f /tmp/_et_git_ssm.sh; exit $rc"
json.dump({"commands": [cmd], "executionTimeout": [timeout]}, open(out, "w"))
PY
  cid=$(aws ssm send-command --region "$region" --instance-ids "$iid" --document-name AWS-RunShellScript --parameters "file://${params_file}" --query "Command.CommandId" --output text)
  rm -f "$params_file"
  while true; do
    sleep 2
    local raw
    raw=$(aws ssm get-command-invocation --region "$region" --command-id "$cid" --instance-id "$iid" --output json)
    st=$(python3 -c 'import json,sys; print(json.load(sys.stdin)["Status"])' <<< "$raw")
    case "$st" in
      Success|Failed|Cancelled|TimedOut)
        python3 -c 'import json,sys; d=json.load(sys.stdin); sys.stdout.write(d.get("StandardOutputContent","")); err=d.get("StandardErrorContent",""); err and sys.stderr.write(err)' <<< "$raw"
        rc=$(python3 -c 'import json,sys; print(json.load(sys.stdin).get("ResponseCode",1))' <<< "$raw")
        [ "$st" = "Success" ] && return 0 || return "${rc:-1}"
        ;;
    esac
  done
}

cmd_clone() {
  local dir="${1:-everytick-web}"
  [ ! -e "$dir" ] || { echo "Target directory already exists: $dir" >&2; exit 1; }
  local tmp; tmp=$(mktemp -d); echo "Temporary files will be retained at $tmp for explicit cleanup" >&2
  echo "== Downloading internal git bundle from S3 =="
  aws s3 cp "$S3_GIT/everytick-web.bundle" "$tmp/everytick-web.bundle" --region "$S3_REGION" --only-show-errors
  git clone -b main "$tmp/everytick-web.bundle" "$dir"
  git -C "$dir" remote remove origin
  git -C "$dir" config branch.main.remote origin
  git -C "$dir" config branch.main.merge refs/heads/main
  echo "== Cloned everytick-web into $dir ($(git -C "$dir" rev-parse --short HEAD)) =="
}

cmd_pull() {
  git rev-parse --is-inside-work-tree >/dev/null 2>&1 || { echo "Run inside a git repository." >&2; exit 1; }
  local tmp; tmp=$(mktemp -d); echo "Temporary files will be retained at $tmp for explicit cleanup" >&2
  echo "== Fetching latest internal git bundle from S3 =="
  aws s3 cp "$S3_GIT/everytick-web.bundle" "$tmp/everytick-web.bundle" --region "$S3_REGION" --only-show-errors
  git fetch --prune "$tmp/everytick-web.bundle" "refs/heads/*:refs/remotes/origin/*" "refs/tags/*:refs/tags/*"
  local cur; cur=$(git rev-parse --abbrev-ref HEAD)
  if [ "$cur" = "main" ]; then
    git merge --ff-only origin/main || {
      echo "Local main diverged from origin/main. Run: git rebase origin/main" >&2
      exit 1
    }
  else
    echo "Fetched origin/main ($(git rev-parse --short origin/main)). Current branch is '$cur'; run 'git rebase origin/main' before pushing."
  fi
}

cmd_push() {
  git rev-parse --is-inside-work-tree >/dev/null 2>&1 || { echo "Run inside a git repository." >&2; exit 1; }
  local branch="${1:-$(git rev-parse --abbrev-ref HEAD)}"
  if ! git diff --quiet || ! git diff --cached --quiet; then
    echo "Working tree has uncommitted changes. Commit or stash before pushing." >&2
    exit 1
  fi
  local tmp; tmp=$(mktemp -d); echo "Temporary files will be retained at $tmp for explicit cleanup" >&2

  echo "== Checking remote main on S3/et-node =="
  aws s3 cp "$S3_GIT/HEAD.json" "$tmp/HEAD.json" --region "$S3_REGION" --only-show-errors
  local remote_head local_head
  remote_head=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["commit"])' "$tmp/HEAD.json")
  local_head=$(git rev-parse "$branch")
  if [ "$remote_head" = "$local_head" ]; then
    echo "Already up to date with main (${local_head:0:8})."
    return 0
  fi
  if ! git merge-base --is-ancestor "$remote_head" "$local_head" 2>/dev/null; then
    echo "REJECTED locally: your branch ($branch=${local_head:0:8}) does not include latest main (${remote_head:0:8})." >&2
    echo "Run: bash deploy/et-git.sh pull && git rebase origin/main" >&2
    exit 1
  fi

  local key="incoming/$(date -u +%Y%m%d%H%M%S)-${local_head:0:8}.bundle"
  echo "== Packing incremental bundle (${remote_head:0:8}..${local_head:0:8}) =="
  git bundle create "$tmp/push.bundle" "${remote_head}..${local_head}" "$branch"
  aws s3 cp "$tmp/push.bundle" "$S3_GIT/$key" --region "$S3_REGION" --only-show-errors

  echo "== Pushing to Frankfurt et-node (running pre-receive anti-regression gate: tests + tsc + secret scan) =="
  local push_script
  push_script=$(cat << EOF
set -euo pipefail
TMP=\$(mktemp -d)
trap 'echo "Temporary files retained at \$TMP for explicit cleanup" >&2' EXIT
aws s3 cp "${S3_GIT}/${key}" "\$TMP/push.bundle" --region "${S3_REGION}" --only-show-errors
git clone --bare /opt/everytick/git/everytick-web.git "\$TMP/stage.git" >/dev/null 2>&1
git -C "\$TMP/stage.git" fetch "\$TMP/push.bundle" "refs/heads/${branch}:refs/heads/main"
git -C "\$TMP/stage.git" push /opt/everytick/git/everytick-web.git refs/heads/main:refs/heads/main
EOF
)
  if ! ssm_exec "$PRIMARY_REGION" "$PRIMARY_ID" "$push_script" 600; then
    aws s3 rm "$S3_GIT/$key" --region "$S3_REGION" --only-show-errors >/dev/null 2>&1 || true
    echo "== Push REJECTED by et-node anti-regression gate ==" >&2
    exit 1
  fi
  aws s3 rm "$S3_GIT/$key" --region "$S3_REGION" --only-show-errors >/dev/null 2>&1 || true

  echo "== Syncing Tokyo standby Git mirror =="
  ssm_exec "$STANDBY_REGION" "$STANDBY_ID" "/opt/everytick/bin/et-git-mirror-sync" 180
  echo "== Push accepted and mirrored to Frankfurt + Tokyo (${local_head:0:8}) =="
}

cmd_status() {
  echo "=== S3 Canonical HEAD ==="
  aws s3 cp "$S3_GIT/HEAD.json" - --region "$S3_REGION" 2>/dev/null || echo "(unavailable)"
  echo "=== Frankfurt Primary (et-node) ==="
  ssm_exec "$PRIMARY_REGION" "$PRIMARY_ID" "/opt/everytick/bin/et-git-status" 60
  echo "=== Tokyo Standby (et-web) ==="
  ssm_exec "$STANDBY_REGION" "$STANDBY_ID" "/opt/everytick/bin/et-git-status" 60
}

cmd_deploy() {
  local ref="${1:-main}"
  echo "== Deploying Git ref '${ref}' to Frankfurt (primary) -> Tokyo (standby) =="
  local deploy_primary
  deploy_primary=$(cat << EOF
set -euo pipefail
if pgrep -f install-terminal.sh >/dev/null; then echo "An install is already running"; exit 1; fi
BARE=/opt/everytick/git/everytick-web.git
COMMIT=\$(git -C "\$BARE" rev-parse "${ref}")
SHORT=\${COMMIT:0:10}
TMP=\$(mktemp -d /tmp/et-deploy.XXXXXX)
trap 'echo "Temporary files retained at \$TMP for explicit cleanup" >&2' EXIT
mkdir -p "\$TMP/src"
git -C "\$BARE" archive "\$COMMIT" | tar -x -C "\$TMP/src"
echo "\$COMMIT" > "\$TMP/src/.git-commit"
tar czf "\$TMP/src.tgz" -C "\$TMP/src" .
SHIP_S3="${S3_REL}/release-\${SHORT}.tgz"
SRC="\$TMP/src.tgz" SHIP="\$SHIP_S3" GIT_COMMIT="\$COMMIT" DOMAIN=everytick.xyz TLS=0 bash "\$TMP/src/deploy/install-terminal.sh" > /var/log/et-install.log 2>&1 || rc=\$?
rc=\${rc:-0}
grep -v '^$' /var/log/et-install.log | grep -E '== |tests |pass |fail |verify|done:|active|NOT HEALTHY|BROKEN|rolling|shipped|SHIP FAILED|FAILED|GATE FAILED|Type error|Failed to compile|retained|already exists|invalid id|RECOVERY|ARTIFACT|NGINX|RELEASE_ID=|RELEASE_SHA256=' | tail -n 30 || true
if [ "\$rc" != 0 ]; then exit "\$rc"; fi
REL_ID=\$(grep -E '^RELEASE_ID=[0-9]{14}\$' /var/log/et-install.log | tail -n 1 | cut -d= -f2 || true)
REL_SHA=\$(grep -E '^RELEASE_SHA256=[0-9a-f]{64}\$' /var/log/et-install.log | tail -n 1 | cut -d= -f2 || true)
[ -n "\$REL_ID" ] && [ -n "\$REL_SHA" ] || { echo "Install did not report its release id and shipped artifact hash"; exit 1; }
[ "\$(readlink -f /opt/everytick/current)" = "/opt/everytick/releases/\$REL_ID" ] || { echo "Live release differs from installed release \$REL_ID"; exit 1; }
[ "\$(cat /opt/everytick/current/.git-commit)" = "\$COMMIT" ] || { echo "Live commit differs from \$COMMIT"; exit 1; }
git -C "\$BARE" tag -a "release/\${REL_ID}" "\$COMMIT" -m "Deployed release \${REL_ID} (\${SHORT})" 2>/dev/null || true
/opt/everytick/git/everytick-web.git/hooks/post-receive </dev/null || true
echo "DEPLOYED_COMMIT=\$COMMIT"
echo "DEPLOYED_SHORT=\$SHORT"
echo "DEPLOYED_RELEASE=\$REL_ID"
echo "DEPLOYED_SHA256=\$REL_SHA"
EOF
)
  local out
  if ! out=$(ssm_exec "$PRIMARY_REGION" "$PRIMARY_ID" "$deploy_primary" 1800); then
    echo "$out"
    echo "Frankfurt primary deploy failed; Tokyo standby was not attempted" >&2
    exit 1
  fi
  echo "$out"
  local short release sha
  short=$(grep -E '^DEPLOYED_SHORT=[0-9a-f]{10}$' <<< "$out" | tail -n 1 | cut -d= -f2 || true)
  release=$(grep -E '^DEPLOYED_RELEASE=[0-9]{14}$' <<< "$out" | tail -n 1 | cut -d= -f2 || true)
  sha=$(grep -E '^DEPLOYED_SHA256=[0-9a-f]{64}$' <<< "$out" | tail -n 1 | cut -d= -f2 || true)
  [ -n "$short" ] && [ -n "$release" ] && [ -n "$sha" ] || {
    echo "Primary deploy did not return its commit, release and artifact hash; Tokyo standby was not attempted" >&2; exit 1;
  }

  echo "== Installing byte-identical verified release (${short}) on Tokyo standby (et-web) =="
  local deploy_standby
  deploy_standby=$(cat << EOF
set -euo pipefail
if pgrep -f install-terminal.sh >/dev/null; then echo "An install is already running"; exit 1; fi
TMP=\$(mktemp -d /tmp/et-standby.XXXXXX)
trap 'rm -f -- "\$TMP/release.tgz"; echo "Temporary files retained at \$TMP for explicit cleanup" >&2' EXIT
aws s3 cp "${S3_REL}/release-${short}.tgz" "\$TMP/release.tgz" --region "${S3_REGION}" --only-show-errors
echo "${sha}  \$TMP/release.tgz" | sha256sum -c --status || { echo "ARTIFACT MISMATCH: the Tokyo download is not the Frankfurt release ${release}"; exit 1; }
echo "artifact sha256 verified ${sha}"
tar xzf "\$TMP/release.tgz" -C "\$TMP" ./deploy/install-terminal.sh
RELEASE="\$TMP/release.tgz" STANDBY=1 EXPECT_SHA256=${sha} EXPECT_RELEASE_ID=${release} DOMAIN=everytick.xyz TLS=0 bash "\$TMP/deploy/install-terminal.sh" > /var/log/et-install.log 2>&1 || rc=\$?
rc=\${rc:-0}
grep -v '^$' /var/log/et-install.log | grep -E '== |verify|done:|active|NOT HEALTHY|BROKEN|rolling|FAILED|retained|already exists|invalid id|RECOVERY|ARTIFACT|NGINX|RELEASE_ID=' | tail -n 25 || true
if [ "\$rc" != 0 ]; then exit "\$rc"; fi
[ "\$(readlink -f /opt/everytick/current)" = "/opt/everytick/releases/${release}" ] || { echo "Tokyo live release differs from ${release}"; exit 1; }
echo "STANDBY_RELEASE=${release}"
echo "STANDBY_SHA256=${sha}"
/opt/everytick/bin/et-git-mirror-sync || true
EOF
)
  ssm_exec "$STANDBY_REGION" "$STANDBY_ID" "$deploy_standby" 900

  echo "== Invalidating CloudFront (${CF_DIST}) =="
  aws cloudfront create-invalidation --distribution-id "$CF_DIST" --paths "/*" --query "Invalidation.Id" --output text
  echo "== Deploy complete across Frankfurt + Tokyo! =="
  cmd_status
}

cmd_rollback() {
  local target="${1:-}"
  echo "== Rolling back Frankfurt primary (et-node) =="
  ssm_exec "$PRIMARY_REGION" "$PRIMARY_ID" "/opt/everytick/bin/everytick-rollback ${target}" 300
  echo "== Rolling back Tokyo standby (et-web) =="
  ssm_exec "$STANDBY_REGION" "$STANDBY_ID" "/opt/everytick/bin/everytick-rollback ${target}" 300
  aws cloudfront create-invalidation --distribution-id "$CF_DIST" --paths "/*" --query "Invalidation.Id" --output text
  cmd_status
}

case "${1:-help}" in
  clone) shift; cmd_clone "$@" ;;
  pull) shift; cmd_pull "$@" ;;
  push) shift; cmd_push "$@" ;;
  status) shift; cmd_status "$@" ;;
  deploy) shift; cmd_deploy "$@" ;;
  rollback) shift; cmd_rollback "$@" ;;
  *)
    sed -n '2,12p' "$0"
    ;;
esac
