#!/usr/bin/env python3
"""Writes the two SSM parameter files for a release, on the operator's machine.

  /tmp/d.json  primary (et-node, eu-central-1): fetch src-<hash>.tgz, build, load-test gate, switch, ship the build
  /tmp/s.json  standby (et-web, ap-northeast-1): install the build the primary shipped

Usage (credentials come from AWS_SHARED_CREDENTIALS_FILE; nothing secret is printed):
  aws s3 cp everytick-src-<hash>.tgz s3://everytick-deploy-230167091759-apne1/transfer/terminal/src-<hash>.tgz --region ap-northeast-1
  python3 deploy/mkdeploy.py <hash>
  aws ssm send-command --region eu-central-1   --instance-ids i-09f0f04863ca19423 --document-name AWS-RunShellScript --parameters file:///tmp/d.json
  # when that has succeeded:
  aws ssm send-command --region ap-northeast-1 --instance-ids i-0016f08d50866db2d --document-name AWS-RunShellScript --parameters file:///tmp/s.json
  aws cloudfront create-invalidation --distribution-id E3KOS3KC2FYLML --paths "/*"

The instance role cannot write to the bucket, so the upload of the finished build uses a presigned PUT (1 h).
Both scripts refuse to start while another install is running: two at once once took the service down.
"""
import json, sys
import boto3
from botocore.config import Config

h = sys.argv[1]
assert h.isalnum() and 6 <= len(h) <= 12, "short git hash expected"
B, R = "everytick-deploy-230167091759-apne1", "ap-northeast-1"
s3 = boto3.client("s3", region_name=R, config=Config(signature_version="s3v4"))
ship = s3.generate_presigned_url("put_object", Params={"Bucket": B, "Key": f"transfer/terminal/release-{h}.tgz"}, ExpiresIn=3600)
# what a release prints back: its milestones and, when it is refused, why (the gate's summary line, a build error).
# A failed install used to end the script before this ran, so a refused release said nothing at all.
show = "grep -v '^$' /var/log/et-install.log | grep -E 'verify|done|active|NOT HEALTHY|BROKEN|rolling|nginx config|\"pass\"|shipped|SHIP FAILED|FAILED|failed the gate|Type error|Failed to compile|error TS|npm ERR|retained|already exists|invalid id|RECOVERY|NGINX|RELEASE_ID=|RELEASE_SHA256=' | cut -c1-900 | tail -12"
guard = "if pgrep -f install-terminal.sh >/dev/null; then echo 'an install is already running'; exit 1; fi"
fresh = """TMP=$(mktemp -d /tmp/etrel.XXXXXXXX); trap 'echo "Temporary files retained at $TMP for explicit cleanup" >&2' EXIT; cd "$TMP" """
primary = [
    "set -e", guard, fresh,
    f"aws s3 cp s3://{B}/transfer/terminal/src-{h}.tgz src.tgz --region {R} --only-show-errors",
    "tar xzf src.tgz deploy/install-terminal.sh",
    f"""SHIP='{ship}' SRC="$TMP/src.tgz" DOMAIN=everytick.xyz TLS=0 bash deploy/install-terminal.sh > /var/log/et-install.log 2>&1 || rc=$?; echo exit=${{rc:-0}}; {show}; exit ${{rc:-0}}""",
]
standby = [
    "set -e", guard, fresh,
    f"aws s3 cp s3://{B}/transfer/terminal/release-{h}.tgz release.tgz --region {R} --only-show-errors",
    "tar xzf release.tgz ./deploy/install-terminal.sh",
    f"""RELEASE="$TMP/release.tgz" STANDBY=1 DOMAIN=everytick.xyz TLS=0 bash deploy/install-terminal.sh > /var/log/et-install.log 2>&1 || rc=$?; echo exit=${{rc:-0}}; {show}; exit ${{rc:-0}}""",
]
json.dump({"commands": primary, "executionTimeout": ["1800"]}, open("/tmp/d.json", "w"))
json.dump({"commands": standby, "executionTimeout": ["900"]}, open("/tmp/s.json", "w"))
print("ok", h)
