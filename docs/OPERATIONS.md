# Deployment and operations

[Repository guide](../README.md#repository-guide) · [Architecture](ARCHITECTURE.md)

A **GitHub Release** identifies a public source revision. A **live release**
is a separately built and promoted artifact with its own release ID. Publishing
a tag is not the production deployment procedure. Use the
[development guide](DEVELOPMENT.md) to run locally without touching either host.

## How a live release is promoted

Both the deployment wrapper and `deploy/mkdeploy.py` require `ET_S3_BUCKET`
to name the operator's deployment bucket; there is no built-in bucket value.
The wrapper also requires `ET_PRIMARY_ID`, `ET_STANDBY_ID` and `ET_CF_DIST`
(the primary and standby instance IDs and the CloudFront distribution ID).
They share `ET_S3_REGION` (default: `ap-northeast-1`). For example, set
`ET_S3_BUCKET="<deployment-bucket>"` and `ET_S3_REGION="<bucket-region>"`
in the operator's environment before running either tool. Missing or empty
`ET_S3_BUCKET` stops the tool before any AWS operation.

1. For a separately authorized deployment, the operator uses the
   [deployment wrapper](../deploy/et-git.sh). Its `deploy` subcommand resolves
   a ref in the **internal** Git repository, not the public GitHub repository.
   Check the intended commit before promoting it; the two `main` refs can differ.
2. The primary host stages the source. The [installer](../deploy/install-terminal.sh)
   runs tests, builds the app and normally load-tests it before switching services.
   It checks health and, when a certificate is present, verifies assets before
   recording a successful promotion.
3. The wrapper verifies the primary's release ID and commit. The standby installs
   the shipped artifact rather than rebuilding from Git; its release ID and SHA-256
   must match the primary's. If shipment fails, the primary may already be live while
   the standby is still on the previous release.

## What to check

| Question | Where to look |
| --- | --- |
| Which release is running? | Authorized operators can use `bash deploy/et-git.sh status` to compare primary and standby. Do not infer this from a GitHub tag. |
| Is the trading path ready? | Public `GET /api/health` returns `ok` and HTTP 200 or 503. [Readiness](../app/api/health/route.ts) requires markets, the relay and RPC. The Phoenix stats probe is reported separately and is not by itself fatal. |
| Why is one panel empty? | A healthy trading path does not cover every integration. Check the relevant worker feed, upstream provider or paid-feature configuration. Detailed [worker diagnostics](../app/api/worker/health/route.ts) are not public. |
| How is access controlled for judging? | The [alpha gate](../features/points/server/alphapass.ts) is off unless `ALPHA_GATE=1`. Restricting access again requires a usable signing configuration. This does not replace wallet authorization. |

For a failed switch, check which release each host actually serves. The
installer attempts recovery during the switch; do not assume recovery
succeeded. If an operator rollback is authorized, the wrapper's `rollback`
subcommand accepts a previous live release ID. Preserve the previous release,
shared assets and persistent data for recovery. Never include live environment
files, wallet material or database copies in a source release.
