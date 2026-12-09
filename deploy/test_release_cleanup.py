import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import re
import runpy
import shlex
import shutil
import subprocess
import sys
import tarfile
import tempfile
import time
import unittest
from unittest import mock


HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("release_cleanup", HERE / "release-cleanup.py")
cleanup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cleanup)
spec = importlib.util.spec_from_file_location("promote_release", HERE / "promote-release.py")
promotion = importlib.util.module_from_spec(spec)
spec.loader.exec_module(promotion)


class ReleaseCleanupTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.base = Path(self.tmp.name).resolve() / "everytick"
        self.releases = self.base / "releases"
        self.releases.mkdir(parents=True)
        self.ids = [f"2026010100000{i}" for i in range(6)]
        for i, release in enumerate(self.ids):
            path = self.releases / release
            path.mkdir()
            (path / "marker").write_text(release)
            os.utime(path, (1000 + i, 1000 + i))
        (self.base / "current").symlink_to(self.releases / self.ids[0])

    def test_report_protects_current_previous_and_three_newest(self):
        self.assertEqual(cleanup.candidates(self.base, self.ids[1]), [str(self.releases / self.ids[2])])
        self.assertEqual(sorted(p.name for p in self.releases.iterdir()), self.ids)
        for release in self.ids:
            self.assertEqual((self.releases / release / "marker").read_text(), release)

    def test_invalid_inputs_and_symlink_are_rejected(self):
        for previous in ("../escape", self.ids[0] + "0", "20260101000009"):
            with self.subTest(previous=previous), self.assertRaises(ValueError):
                cleanup.candidates(self.base, previous)
        (self.releases / "20260101000006").symlink_to(self.releases / self.ids[0])
        with self.assertRaises(ValueError):
            cleanup.candidates(self.base, self.ids[1])

    def test_current_outside_releases_is_rejected(self):
        (self.base / "current").unlink()
        (self.base / "current").symlink_to(self.base)
        with self.assertRaises(ValueError):
            cleanup.candidates(self.base, self.ids[1])

    def test_release_root_symlink_is_rejected(self):
        actual = self.base / "other"
        self.releases.rename(actual)
        self.releases.symlink_to(actual)
        with self.assertRaises(ValueError):
            cleanup.candidates(self.base, self.ids[1])

    def test_mount_is_rejected(self):
        with mock.patch.object(cleanup.os.path, "ismount", return_value=True):
            with self.assertRaises(ValueError):
                cleanup.candidates(self.base, self.ids[1])

    def test_current_change_during_inspection_is_rejected(self):
        original = Path.resolve
        current_link = self.base / "current"
        calls = 0

        def resolve(path, *args, **kwargs):
            nonlocal calls
            if path == current_link:
                calls += 1
                if calls == 2:
                    current_link.unlink()
                    current_link.symlink_to(self.releases / self.ids[3])
            return original(path, *args, **kwargs)

        with mock.patch.object(Path, "resolve", resolve), self.assertRaises(ValueError):
            cleanup.candidates(self.base, self.ids[1])
        self.assertEqual(len(list(self.releases.iterdir())), 6)


DARWIN = sys.platform == "darwin"
SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin"
HOST_PATHS = re.compile(r"(?<![\w.-])(/opt/everytick(?:-terminal)?|/etc/|/usr/local/bin/|/var/lib/everytick|/var/www/acme)")
PATH_TOKEN = re.compile(r"(?<![\w.$}/#:-])/[A-Za-z][\w./-]*")
# Absolute tokens the installer may keep: the shebang, the null device, the swap file (skipped when memory is
# large enough), the nonroot user's shell and home (NONROOT=0 here), the URL paths it warms, an awk pattern and
# the usage message.
INSTALLER_PATHS = {"/usr/bin/env", "/dev/null", "/swapfile", "/nonexistent", "/usr/sbin/nologin",
                   "/home", "/tokens", "/stocks", "/trade", "/portfolio", "/points", "/Mem", "/path/src.tgz"}


def write_exe(path, body, interpreter="/bin/sh"):
    path.write_text(f"#!{interpreter}\n{body}\n")
    path.chmod(0o755)


def add_platform_shims(bindir):
    """macOS lacks GNU mv -T, flock, sed -i, tar --anchored and sha256sum --status; Linux runs the real tools."""
    if not DARWIN:
        return
    write_exe(bindir / "mv", f"""[ "$1" = -T ] || exit 64
exec {shlex.quote(sys.executable)} -c 'import os,sys; os.replace(sys.argv[1], sys.argv[2])' "$2" "$3" """)
    write_exe(bindir / "flock", "import fcntl,sys\ntry: fcntl.flock(int(sys.argv[-1]), fcntl.LOCK_EX | fcntl.LOCK_NB)\n"
              "except BlockingIOError: sys.exit(1)", sys.executable)
    write_exe(bindir / "sed", 'if [ "$1" = -i ]; then shift; exec /usr/bin/sed -i "" "$@"; fi\nexec /usr/bin/sed "$@"')
    write_exe(bindir / "tar", 'for a; do shift; [ "$a" = --anchored ] || set -- "$@" "$a"; done\nexec /usr/bin/tar "$@"')
    write_exe(bindir / "sha256sum", 'exec /usr/bin/shasum -a 256 "$@"')


def stray_paths(text, root, allowed):
    text = re.sub(r"(?m)^\s*#.*$", "", text)
    text = re.sub(r'"\$\{?\w+\}?"', "VAR", text)
    return {token for token in PATH_TOKEN.findall(text) if not token.startswith(f"{root}/")} - allowed


def sandboxed_installer(root):
    """The installer with every host path moved under root; refuses if any other absolute path remains."""
    text = HOST_PATHS.sub(lambda m: str(root) + m.group(1), (HERE / "install-terminal.sh").read_text())
    stray = stray_paths(text, root, INSTALLER_PATHS)
    if stray:
        raise AssertionError(f"installer paths outside the sandbox: {sorted(stray)}")
    path = root / "install.sh"
    path.write_text(text)
    return path


def write_archive(path, files):
    with tarfile.open(path, "w:gz") as archive:
        for filename, content in files.items():
            data = content.encode()
            info = tarfile.TarInfo(filename)
            info.mode = 0o755
            info.size = len(data)
            archive.addfile(info, io.BytesIO(data))
    return path


def sha256(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


class InstallerRetentionTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        self.base = self.root / "opt/everytick"
        (self.base / "releases" / "20260101000000").mkdir(parents=True)
        (self.base / "current").symlink_to(self.base / "releases" / "20260101000000")
        self.bindir = self.root / "bin"
        self.bindir.mkdir()
        for name, script in {
            "node": 'case "$1" in -p) echo 22;; -v) echo v22;; *) exit 1;; esac',
            "free": 'echo "Mem: 4096 0 0 0 0 0"',
            "nproc": "echo 2",
            "npm": 'case "${FAIL_NPM:-0}" in 1) exit 7;; signal) kill -TERM "$PPID"; exit 7;; hold) touch "$HOLD_STARTED"; while [ ! -f "$HOLD_RELEASE" ]; do sleep 0.1; done; exit 7;; *) exit 0;; esac',
            "df": 'printf "Filesystem 1024-blocks Used Available Capacity Mounted on\\ntest 10000000 0 %s 0%% /\\n" "${SPACE_KB:-6000000}"',
            "systemctl": "exit 0",
            "curl": """echo '{"ok":true,"markets":1}'""",
        }.items():
            write_exe(self.bindir / name, script)
        add_platform_shims(self.bindir)
        (self.root / "tmp").mkdir()
        self.installer = sandboxed_installer(self.root)
        self.env = {"PATH": f"{self.bindir}:{SYSTEM_PATH}", "TMPDIR": str(self.root / "tmp"), "HOME": str(self.root)}

    def archive(self, name, files):
        return write_archive(self.root / name, files)

    def run_install(self, **env):
        return subprocess.run(
            ["bash", str(self.installer)], env={**self.env, **env},
            text=True, capture_output=True, timeout=30,
        )

    def test_primary_gate_failure_preserves_live_and_failed_release(self):
        src = self.archive("src.tgz", {"scripts/assemble.sh": "exit 0\n"})
        result = self.run_install(SRC=str(src))
        self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("GATE FAILED", result.stdout)
        self.assertEqual((self.base / "current").resolve().name, "20260101000000")
        self.assertEqual(len([p for p in (self.base / "releases").iterdir() if p.name.isdigit()]), 1)
        failed = next((self.base / "releases").glob(".pending.*"))
        self.assertTrue((failed / "scripts/assemble.sh").exists())

    def test_standby_collision_does_not_overwrite_existing_release(self):
        release_id = "20260101000001"
        existing = self.base / "releases" / release_id
        existing.mkdir()
        (existing / "marker").write_text("existing")
        bundle = self.archive("release.tgz", {
            ".release-id": release_id,
            ".next/standalone/server.js": "replacement",
        })
        result = self.run_install(RELEASE=str(bundle), STANDBY="1")
        self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("already exists", result.stdout + result.stderr)
        self.assertEqual((existing / "marker").read_text(), "existing")
        self.assertEqual((self.base / "current").resolve().name, "20260101000000")

    def test_interrupted_standby_stays_hidden_and_retry_uses_new_staging(self):
        release_id = "20260101000002"
        bundle = self.archive("release.tgz", {
            ".release-id": release_id,
            ".next/standalone/server.js": "interrupted",
        })
        interrupted = self.run_install(RELEASE=str(bundle), FAIL_NPM="signal", STANDBY="1")
        self.assertNotEqual(interrupted.returncode, 0)
        stages = list((self.base / "releases").glob(".pending.*"))
        self.assertEqual((stages[0] / ".next/standalone/server.js").read_text(), "interrupted")
        retry = self.run_install(RELEASE=str(bundle), FAIL_NPM="1", STANDBY="1")
        self.assertNotEqual(retry.returncode, 0)
        self.assertEqual(len(list((self.base / "releases").glob(".pending.*"))), 2)
        self.assertFalse((self.base / "releases" / release_id).exists())
        self.assertEqual((self.base / "current").resolve().name, "20260101000000")

    def test_concurrent_different_ids_and_legacy_rollback(self):
        bundles = [self.archive(f"{label}.tgz", {
            ".release-id": release_id,
            ".next/standalone/server.js": label,
        }) for label, release_id in (("first", "20260101000003"), ("second", "20260101000004"))]
        previous = self.base / "releases" / "20251231235959"
        (previous / ".next/standalone").mkdir(parents=True)
        (previous / ".next/standalone/server.js").write_text("previous")
        (self.base / "bin").mkdir()
        change = self.base / "bin/et-change"
        change.write_text("#!/bin/sh\nexit 0\n")
        change.chmod(0o755)
        started, release = self.root / "started", self.root / "release"
        first = subprocess.Popen(
            ["bash", str(self.installer)],
            env={**self.env, "RELEASE": str(bundles[0]), "FAIL_NPM": "hold", "STANDBY": "1",
                 "HOLD_STARTED": str(started), "HOLD_RELEASE": str(release)},
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
        )
        try:
            deadline = time.monotonic() + 10
            while not started.exists() and time.monotonic() < deadline and first.poll() is None:
                time.sleep(0.05)
            self.assertTrue(started.exists(), "first install did not reach staging")
            second = self.run_install(RELEASE=str(bundles[1]), FAIL_NPM="1", STANDBY="1")
            self.assertNotEqual(second.returncode, 0)
            self.assertIn("holds the deployment lock", second.stdout + second.stderr)
            stage = next((self.base / "releases").glob(".pending.*"))
            current = self.base / "current"
            current.unlink()
            current.symlink_to(stage)
            reservation = self.base / "releases" / "20260101000003"
            reservation.symlink_to(reservation.name)
            # The selector the watchdog runs; unchanged since 08abf08d.
            old = (HERE / "everytick-rollback.sh").read_text()
            legacy = self.root / "legacy-rollback.sh"
            legacy.write_text(old.replace("/opt/everytick", str(self.base)))
            rollback = subprocess.run(["bash", str(legacy)], env=self.env, text=True, capture_output=True, timeout=30)
            self.assertEqual(rollback.returncode, 0, rollback.stdout + rollback.stderr)
            self.assertEqual((self.base / "current").resolve(), previous)
            self.assertEqual(len(list((self.base / "releases").glob(".pending.*"))), 1)
        finally:
            release.touch()
            first.communicate(timeout=30)
        self.assertNotEqual(first.returncode, 0)

    def test_insufficient_space_refuses_before_creating_staging(self):
        src = self.archive("src.tgz", {"scripts/assemble.sh": "exit 0\n"})
        result = self.run_install(SRC=str(src), SPACE_KB="5242879")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Insufficient or unreadable free space", result.stdout + result.stderr)
        self.assertFalse(list((self.base / "releases").glob(".pending.*")))
        self.assertEqual((self.base / "current").resolve().name, "20260101000000")

    def test_interrupted_live_staging_requires_review(self):
        stage = self.base / "releases" / ".pending.live"
        (stage / ".next").mkdir(parents=True)
        current = self.base / "current"
        current.unlink()
        current.symlink_to(stage)
        src = self.archive("src.tgz", {"scripts/assemble.sh": "exit 0\n"})
        result = self.run_install(SRC=str(src))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("unfinished staging deployment", result.stdout + result.stderr)
        self.assertEqual(current.resolve(), stage)
        self.assertEqual(list((self.base / "releases").glob(".pending.*")), [stage])

    def test_prebuilt_invalid_release_id_does_not_create_release(self):
        bundle = self.archive("invalid.tgz", {".release-id": "../escape"})
        result = self.run_install(RELEASE=str(bundle), STANDBY="1")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("invalid id", result.stdout + result.stderr)
        self.assertEqual([p.name for p in (self.base / "releases").iterdir() if p.name.isdigit()],
                         ["20260101000000"])


PREVIOUS_ID = "20260101000000"
COMMIT = "0123456789abcdef0123456789abcdef01234567"

# Stateful stand-ins for the host. Units "run" the release current pointed to when they were (re)started;
# marker files inside a release make that release fail the matching step.
SYSTEMCTL = r"""cur=$(basename "$(readlink -f "$ET_BASE/current")")
echo "$* @$cur" >> "$ET_STATE/systemctl.log"
action=$1; shift
case "$action" in
  restart|start)
    for u; do
      [ "$u" = everytick-worker ] && [ -e "$ET_BASE/current/.test-fail-worker-restart" ] && exit 1
      echo "$cur" > "$ET_STATE/$u.running"
    done ;;
  stop) for u; do rm -f "$ET_STATE/$u.running"; done ;;
  disable) [ "$1" = --now ] && shift; for u; do rm -f "$ET_STATE/$u.running"; done ;;
  reload) [ "$1" = nginx ] && grep -q test-fail-reload "$ET_NGINX_SITE" && exit 1 ;;
  is-active)
    q=; [ "$1" = -q ] && { q=1; shift; }; rc=0
    for u; do
      if [ -e "$ET_STATE/$u.running" ]; then [ -n "$q" ] || echo active; else [ -n "$q" ] || echo inactive; rc=3; fi
    done
    exit $rc ;;
  show) echo 0 ;;
esac
exit 0"""
CURL = r"""url=
for a; do case "$a" in http://*|https://*) url=$a ;; esac; done
cur="$ET_BASE/current"
serves() { r=$(cat "$ET_STATE/$1.running" 2>/dev/null) || return 1; [ ! -e "$ET_BASE/releases/$r/$2" ]; }
case "$url" in
  *:3110/api/ping)
    [ -e "$cur/.test-term-on-health" ] && kill -TERM "$PPID"
    [ -e "$cur/.test-switch-current" ] && ln -sfn "$ET_OTHER" "$cur"
    serves everytick .test-unhealthy && echo '{"ok":true,"markets":3}' && exit 0
    exit 7 ;;
  *:3111/api/ping) serves everytick-worker .test-unhealthy-worker && echo '{"ok":true}' && exit 0; exit 7 ;;
  *) echo '{}' ;;
esac"""
NGINX = r"""[ "$1" = -t ] && grep -q test-reject-config "$ET_NGINX_SITE" 2>/dev/null && exit 1
exit 0"""
DF = r"""n=$(( $(cat "$ET_STATE/df.count" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$ET_STATE/df.count"
kb=6000000; [ -n "${LOW_SPACE_FROM:-}" ] && [ "$n" -ge "$LOW_SPACE_FROM" ] && kb=5242879
printf "Filesystem 1024-blocks Used Available Capacity Mounted on\ntest 10000000 0 %s 0%% /\n" "$kb" """
GIT = r"""while [ "$1" = -C ]; do shift 2; done
case "$1" in
  rev-parse) echo "$ET_GIT_COMMIT" ;;
  archive) cat "$ET_GIT_ARCHIVE" ;;
esac"""
VERIFY = r"""if [ -e "$APP/.test-collide" ]; then
  mkdir -p "$ET_BASE/releases/$(cat "$APP/.release-id")"; echo existing > "$ET_BASE/releases/$(cat "$APP/.release-id")/marker"
fi
[ ! -e "$APP/.test-broken-assets" ]"""
CHANGE = r"""echo "$1 @$(basename "$(readlink -f "$ET_BASE/current")") $2" >> "$ET_CHANGE_LOG" """
# aws: s3 cp against a directory; ssm send-command runs the decoded script locally against that region's
# sandbox host, with every host path moved into the sandbox; cloudfront only logs.
AWS = r"""import base64, json, os, re, subprocess, sys
args = sys.argv[1:]
state = os.environ.get("ET_AWS_STATE", "")
def opt(name):
    return args[args.index(name) + 1] if name in args else None
def log(entry):
    if state:
        with open(os.path.join(state, "aws.log"), "a") as f:
            f.write(json.dumps(entry) + "\n")
def local(url):
    return os.path.join(os.environ["ET_S3"], url[5:]) if url.startswith("s3://") else url
if args[:2] == ["s3", "cp"]:
    src, dst = args[2], args[3]
    log({"op": "s3", "src": src, "dst": dst})
    if dst.startswith("s3://") and os.environ.get("FAIL_SHIP"):
        sys.exit(1)
    try:
        data = open(local(src), "rb").read()
    except OSError:
        sys.exit(1)
    if dst == "-":
        sys.stdout.buffer.write(data)
    else:
        os.makedirs(os.path.dirname(local(dst)) or ".", exist_ok=True)
        open(local(dst), "wb").write(data)
elif args[:2] == ["ssm", "send-command"]:
    cfg = json.load(open(os.environ["ET_AWS_CONFIG"]))
    region = opt("--region")
    host = cfg["hosts"][region]
    command = json.load(open(opt("--parameters")[len("file://"):]))["commands"][0]
    script = base64.b64decode(re.search(r"printf '%s' '([^']*)'", command).group(1)).decode()
    count = len(json.load(open(os.path.join(state, "count")))) if os.path.exists(os.path.join(state, "count")) else 0
    cid = f"cmd-{count}"
    json.dump([0] * (count + 1), open(os.path.join(state, "count"), "w"))
    log({"op": "send", "region": region, "cid": cid, "script": script})
    for needle in ('bash "$TMP/src/deploy/install-terminal.sh"', 'bash "$TMP/deploy/install-terminal.sh"'):
        if needle in script:
            assert script.count(needle) == 1
            script = script.replace(needle, f'bash "{host["root"]}/install.sh"')
    script = re.sub(r"(?<![\w.-])(/opt/everytick|/var/log/|/tmp/et-)", lambda m: host["root"] + m.group(1), script)
    stray = {t for t in re.findall(r"(?<![\w.$}/#:-])/[A-Za-z][\w./-]*", re.sub(r'"\$\{?\w+\}?"', "VAR", script))
             if not t.startswith(host["root"] + "/")} - {"/dev/null"}
    if stray:
        result = {"Status": "Failed", "ResponseCode": 3, "StandardOutputContent": f"unsandboxed paths {sorted(stray)}"}
    else:
        if host.get("tamper"):
            for name in re.findall(r"release-[0-9a-f]{10}\.tgz", script):
                path = os.path.join(os.environ["ET_S3"], cfg["bucket"], "transfer/state/releases", name)
                open(path, "ab").write(b"tampered")
        run = subprocess.run(["bash", "-c", script], env={**os.environ, **host["env"]}, capture_output=True,
                             text=True, timeout=120)
        out = run.stdout
        if host.get("drop"):
            out = "".join(line for line in out.splitlines(True) if not line.startswith(host["drop"]))
        result = {"Status": "Success" if run.returncode == 0 else "Failed", "ResponseCode": run.returncode,
                  "StandardOutputContent": out, "StandardErrorContent": run.stderr}
    json.dump(result, open(os.path.join(state, cid + ".json"), "w"))
    print(cid)
elif args[:2] == ["ssm", "get-command-invocation"]:
    print(open(os.path.join(state, opt("--command-id") + ".json")).read())
elif args[:2] == ["cloudfront", "create-invalidation"]:
    log({"op": "invalidate"})
    print("I-TEST")
else:
    sys.exit(2)"""


def make_bindir(path):
    path.mkdir()
    for name, script in {
        "node": 'case "$1" in -p) echo 22;; -v) echo v22;; esac',
        "npm": "exit 0", "free": 'echo "Mem: 4096 0 0 0 0 0"', "nproc": "echo 2", "sleep": "exit 0",
        "pgrep": "exit 1", "systemctl": SYSTEMCTL, "curl": CURL, "nginx": NGINX, "df": DF, "git": GIT,
    }.items():
        write_exe(path / name, script)
    write_exe(path / "aws", AWS, sys.executable)
    add_platform_shims(path)
    return path


def source_files(markers=(), nginx_extra=""):
    real = {name: (HERE / name).read_text() for name in
            ("install-terminal.sh", "promote-release.py", "everytick-rollback.sh", "everytick-watch.sh")}
    files = {
        ".next/standalone/server.js": "new", ".next/static/chunks/app.js": "chunk", "package-lock.json": "{}",
        "scripts/assemble.sh": "exit 0\n",
        "deploy/everytick.service": "[Service]\n", "deploy/everytick-worker.service": "[Service]\n",
        "deploy/everytick-watch.service": "[Service]\n",
        "deploy/everytick-maker.service": "[Service]\nEnvironmentFile=-/etc/everytick/terminal.env\n",
        "deploy/everytick-verify.sh": "#!/bin/sh\n" + VERIFY + "\n", "deploy/et-change.sh": "#!/bin/sh\n" + CHANGE + "\n",
        "deploy/nginx-everytick-xyz.conf":
            'server_name everytick.xyz www.everytick.xyz;\nlocation /drill { return 503 "primary\\n"; }\n' + nginx_extra,
        **{f"deploy/{name}": text for name, text in real.items()},
    }
    files.update({marker: "" for marker in markers})
    return files


class Host:
    """One origin: /opt/everytick, /etc and the rest of the host under root, services simulated in state/."""

    def __init__(self, root, bindir, s3):
        self.root, self.bindir = root, bindir
        self.base = root / "opt/everytick"
        self.prev = self.base / "releases" / PREVIOUS_ID
        (self.prev / ".next/standalone").mkdir(parents=True)
        (self.prev / ".next/standalone/server.js").write_text("previous")
        (self.base / "current").symlink_to(self.prev)
        for d in ("etc/everytick", "etc/systemd/system", "etc/nginx/sites-available", "etc/nginx/sites-enabled",
                  "etc/nginx/conf.d", "usr/local/bin", "var/lib/everytick", "var/log", "tmp", "state", "opt/everytick/bin"):
            (root / d).mkdir(parents=True, exist_ok=True)
        for name in ("shared.env", "maker.env", "terminal.env"):
            (root / "etc/everytick" / name).write_text("TEST=1\n")
        write_exe(self.base / "bin/et-git-status", 'echo "status current=$(basename "$(readlink -f "$ET_BASE/current")")"')
        self.state = root / "state"
        for unit in ("everytick", "everytick-worker", "everytick-maker", "everytick-watch"):
            (self.state / f"{unit}.running").write_text(PREVIOUS_ID + "\n")
        dnf = shutil.which("dnf", path=SYSTEM_PATH)
        self.site = root / ("etc/nginx/conf.d/everytick-xyz.conf" if dnf else "etc/nginx/sites-available/everytick-xyz")
        self.installer = sandboxed_installer(root)
        self.env = {
            "PATH": f"{bindir}:{SYSTEM_PATH}", "TMPDIR": str(root / "tmp"), "HOME": str(root),
            "NONROOT": "0", "TLS": "0", "SKIP_TESTS": "1", "DOMAIN": "test.invalid",
            "ET_BASE": str(self.base), "ET_STATE": str(self.state), "ET_NGINX_SITE": str(self.site),
            "ET_S3": str(s3), "ET_CHANGE_LOG": str(self.state / "changes.log"),
        }

    def add_cert(self, domain="test.invalid"):
        cert = self.root / "etc/letsencrypt/live" / domain / "fullchain.pem"
        cert.parent.mkdir(parents=True)
        cert.write_text("cert")

    def run(self, timeout=60, **env):
        return subprocess.run(["bash", str(self.installer)], env={**self.env, **env}, text=True,
                              capture_output=True, timeout=timeout)

    def current(self):
        return Path(os.path.realpath(self.base / "current"))

    def running(self, unit):
        path = self.state / f"{unit}.running"
        return path.read_text().strip() if path.exists() else None

    def lines(self, name):
        path = self.state / name
        return path.read_text().splitlines() if path.exists() else []

    def releases(self):
        return sorted(p.name for p in (self.base / "releases").iterdir() if p.name.isdigit())

    def stages(self):
        return list((self.base / "releases").glob(".pending.*"))


class TransitionTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        self.s3 = self.root / "s3"
        self.s3.mkdir()
        self.bindir = make_bindir(self.root / "bin")
        self.host = self.new_host("primary")

    def new_host(self, name):
        root = self.root / name
        root.mkdir()
        return Host(root, self.bindir, self.s3)

    def src(self, *markers, nginx_extra=""):
        return write_archive(self.root / f"src-{len(list(self.root.glob('src-*')))}.tgz",
                             source_files(markers, nginx_extra))

    def output(self, result):
        return result.stdout + result.stderr

    def assert_recovered(self, result, watch=True):
        host, text = self.host, self.output(result)
        self.assertNotEqual(result.returncode, 0, text)
        self.assertIn("RECOVERY OK", text)
        self.assertNotIn("done:", text)
        self.assertNotIn("RELEASE_ID=", text)
        self.assertEqual(host.current(), host.prev)
        self.assertEqual(host.running("everytick-worker"), PREVIOUS_ID)
        self.assertEqual(host.running("everytick"), PREVIOUS_ID)
        self.assertEqual(host.running("everytick-watch"), PREVIOUS_ID if watch else None)
        changes = host.lines("changes.log")
        self.assertTrue(any(line.startswith(f"repair @{PREVIOUS_ID}") for line in changes), changes)
        self.assertFalse([line for line in changes if line.startswith("release ")])
        self.assertFalse([line for line in host.lines("systemctl.log") if line.startswith("start everytick-watch @.pending")])
        self.assertEqual(len(host.stages()), 1)
        self.assertTrue(host.stages()[0].is_dir() and not host.stages()[0].is_symlink())

    def test_success_switches_verifies_promotes_then_records_and_ships(self):
        host = self.host
        host.add_cert()
        result = host.run(SRC=str(self.src()), SHIP="s3://bucket/release.tgz", GIT_COMMIT=COMMIT)
        text = self.output(result)
        self.assertEqual(result.returncode, 0, text)
        release_id = re.search(r"^RELEASE_ID=([0-9]{14})$", result.stdout, re.M).group(1)
        final = host.base / "releases" / release_id
        self.assertEqual(host.current(), final)
        self.assertTrue(final.is_dir() and not final.is_symlink())
        self.assertEqual((final / ".git-commit").read_text().strip(), COMMIT)
        [stage] = host.stages()
        self.assertTrue(stage.is_symlink())
        self.assertEqual(os.readlink(stage), release_id)
        shipped = self.s3 / "bucket/release.tgz"
        self.assertIn(f"RELEASE_SHA256={sha256(shipped)}", result.stdout)
        self.assertIn(f"done: https://test.invalid  release {release_id}", result.stdout)
        calls = host.lines("systemctl.log")
        self.assertIn(f"restart everytick-worker @{stage.name}", calls)
        watch_start = calls.index(f"start everytick-watch @{release_id}")
        self.assertLess(calls.index("reload nginx @" + stage.name), watch_start)
        self.assertFalse([c for c in calls[:watch_start] if c.startswith(("start everytick-watch", "restart everytick-watch"))])
        self.assertIn(f"release @{release_id} release {release_id} went live (was {PREVIOUS_ID})", host.lines("changes.log"))
        self.assertIn("server_name test.invalid www.test.invalid", host.site.read_text())
        with tarfile.open(shipped) as archive:
            names = set(archive.getnames())
        self.assertIn("./.release-id", names)
        self.assertIn("./deploy/install-terminal.sh", names)

    def test_standby_installs_only_the_expected_artifact(self):
        result = self.host.run(SRC=str(self.src()), SHIP="s3://bucket/release.tgz")
        self.assertEqual(result.returncode, 0, self.output(result))
        release_id = re.search(r"^RELEASE_ID=([0-9]{14})$", result.stdout, re.M).group(1)
        digest = sha256(self.s3 / "bucket/release.tgz")
        standby = self.new_host("standby")
        wrong_hash = standby.run(RELEASE="s3://bucket/release.tgz", STANDBY="1", EXPECT_SHA256="0" * 64,
                                 EXPECT_RELEASE_ID=release_id)
        self.assertNotEqual(wrong_hash.returncode, 0)
        self.assertIn("ARTIFACT MISMATCH", wrong_hash.stdout)
        self.assertEqual(standby.stages(), [])
        wrong_id = standby.run(RELEASE="s3://bucket/release.tgz", STANDBY="1", EXPECT_SHA256=digest,
                               EXPECT_RELEASE_ID="20250101000000")
        self.assertNotEqual(wrong_id.returncode, 0)
        self.assertIn("ARTIFACT MISMATCH: release id", wrong_id.stdout)
        self.assertEqual(standby.current(), standby.prev)
        self.assertEqual(standby.releases(), [PREVIOUS_ID])
        self.assertEqual(standby.lines("systemctl.log"), [])
        ok = standby.run(RELEASE="s3://bucket/release.tgz", STANDBY="1", EXPECT_SHA256=digest, EXPECT_RELEASE_ID=release_id)
        self.assertEqual(ok.returncode, 0, self.output(ok))
        self.assertIn(f"artifact sha256 verified {digest}", ok.stdout)
        self.assertEqual(standby.current(), standby.base / "releases" / release_id)
        self.assertIn('return 200 "standby\\n";', standby.site.read_text())
        self.assertIsNone(standby.running("everytick-maker"))
        self.assertEqual(standby.running("everytick-watch"), release_id)

    def test_worker_restart_failure_restores_previous_release(self):
        result = self.host.run(SRC=str(self.src(".test-fail-worker-restart")))
        self.assert_recovered(result)
        self.assertIn("rolling back to", result.stdout)

    def test_nginx_reload_failure_restores_site_and_previous_release(self):
        host = self.host
        host.add_cert()
        host.site.write_text("old-site\n")
        result = host.run(SRC=str(self.src(nginx_extra="# test-fail-reload\n")))
        self.assert_recovered(result)
        self.assertIn("NGINX RELOAD FAILED", result.stdout)
        self.assertEqual(host.site.read_text(), "old-site\n")
        self.assertEqual(host.running("everytick-maker"), PREVIOUS_ID)

    def test_unhealthy_release_recovers_and_keeps_watchdog_stopped(self):
        (self.host.state / "everytick-watch.running").unlink()
        result = self.host.run(SRC=str(self.src(".test-unhealthy")))
        self.assert_recovered(result, watch=False)
        self.assertIn("NEW RELEASE NOT HEALTHY", result.stdout)

    def test_broken_assets_recover(self):
        self.host.add_cert()
        result = self.host.run(SRC=str(self.src(".test-broken-assets")))
        self.assert_recovered(result)
        self.assertIn("NEW RELEASE SERVES BROKEN ASSETS", result.stdout)

    def test_termination_during_health_check_recovers(self):
        result = self.host.run(SRC=str(self.src(".test-term-on-health")))
        self.assertEqual(result.returncode, 143, self.output(result))
        self.assert_recovered(result)

    def test_promotion_collision_recovers_and_keeps_existing_release(self):
        self.host.add_cert()
        result = self.host.run(SRC=str(self.src(".test-collide")))
        self.assert_recovered(result)
        self.assertIn("Release ID already reserved", result.stderr)
        [existing] = [p for p in self.host.releases() if p != PREVIOUS_ID]
        self.assertEqual((self.host.base / "releases" / existing / "marker").read_text(), "existing\n")

    def test_current_changed_by_another_actor_is_left_alone(self):
        other = self.host.base / "releases/20251231000000"
        (other / ".next").mkdir(parents=True)
        result = self.host.run(SRC=str(self.src(".test-switch-current")), ET_OTHER=str(other))
        text = self.output(result)
        self.assertNotEqual(result.returncode, 0, text)
        self.assertIn("RECOVERY SKIPPED", text)
        self.assertIn("RECOVERY FAILED", text)
        self.assertNotIn("rolling back", text)
        self.assertEqual(self.host.current(), other)
        self.assertEqual(self.host.releases(), ["20251231000000", PREVIOUS_ID])

    def test_ship_failure_exits_nonzero_without_done(self):
        result = self.host.run(SRC=str(self.src()), SHIP="s3://bucket/release.tgz", FAIL_SHIP="1")
        text = self.output(result)
        self.assertNotEqual(result.returncode, 0, text)
        self.assertIn("SHIP FAILED", text)
        self.assertNotIn("done:", text)
        self.assertNotIn("RELEASE_SHA256=", text)
        self.assertNotIn("RECOVERY", text)
        release_id = re.search(r"^RELEASE_ID=([0-9]{14})$", result.stdout, re.M).group(1)
        self.assertEqual(self.host.current(), self.host.base / "releases" / release_id)
        self.assertFalse((self.s3 / "bucket/release.tgz").exists())

    def test_low_space_before_switch_refuses_without_touching_services(self):
        result = self.host.run(SRC=str(self.src()), LOW_SPACE_FROM="3")
        text = self.output(result)
        self.assertNotEqual(result.returncode, 0, text)
        self.assertIn("Insufficient or unreadable free space", text)
        self.assertNotIn("RECOVERY", text)
        self.assertEqual(self.host.current(), self.host.prev)
        self.assertFalse([c for c in self.host.lines("systemctl.log") if c.split()[0] in ("restart", "start", "stop")])

    def test_atomic_promotion_keeps_current_resolvable(self):
        releases = self.host.base / "releases"
        stage = releases / ".pending.test"
        (stage / ".next").mkdir(parents=True)
        (stage / ".next/marker").write_text("stage")
        final = releases / "20260101000009"
        final.symlink_to(final.name)
        current = self.host.base / "current"
        current.unlink()
        current.symlink_to(stage)
        promotion.promote(stage, final)
        self.assertTrue(final.is_dir() and not final.is_symlink())
        self.assertEqual(os.readlink(stage), final.name)
        self.assertEqual((current / ".next/marker").read_text(), "stage")

    def test_promotion_rejects_unexpected_reservation(self):
        releases = self.host.base / "releases"
        stage = releases / ".pending.test"
        stage.mkdir()
        final = releases / "20260101000009"
        final.symlink_to(self.host.prev)
        with self.assertRaises(ValueError):
            promotion.promote(stage, final)
        self.assertTrue(stage.is_dir() and not stage.is_symlink())
        self.assertEqual(Path(os.path.realpath(final)), self.host.prev)


class DeploymentConfigTest(unittest.TestCase):
    def test_wrapper_requires_infrastructure_ids_before_aws(self):
        base = {"PATH": SYSTEM_PATH, "ET_S3_BUCKET": "deployment-test-bucket", "ET_PRIMARY_ID": "i-primary-test", "ET_STANDBY_ID": "i-standby-test", "ET_CF_DIST": "EDISTTEST"}
        for name in ("ET_PRIMARY_ID", "ET_STANDBY_ID", "ET_CF_DIST"):
            with self.subTest(name=name):
                env = {k: v for k, v in base.items() if k != name}
                result = subprocess.run(["bash", str(HERE / "et-git.sh"), "status"],
                                        env=env, text=True, capture_output=True, timeout=10)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(f"Set {name}", result.stderr)

    def test_wrapper_requires_explicit_bucket_before_aws(self):
        for bucket in (None, ""):
            with self.subTest(bucket=bucket):
                env = {"PATH": SYSTEM_PATH, "ET_PRIMARY_ID": "i-primary-test", "ET_STANDBY_ID": "i-standby-test", "ET_CF_DIST": "EDISTTEST"}
                if bucket is not None:
                    env["ET_S3_BUCKET"] = bucket
                result = subprocess.run(["bash", str(HERE / "et-git.sh"), "status"],
                                        env=env, text=True, capture_output=True, timeout=10)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("Set ET_S3_BUCKET", result.stderr)

    def test_parameter_generator_requires_explicit_bucket_before_aws(self):
        for bucket in (None, ""):
            with self.subTest(bucket=bucket):
                env = {} if bucket is None else {"ET_S3_BUCKET": bucket}
                boto = mock.Mock()
                with mock.patch.dict(os.environ, env, clear=True), \
                     mock.patch.dict(sys.modules, {"boto3": boto, "botocore.config": mock.Mock()}), \
                     mock.patch.object(sys, "argv", ["mkdeploy.py", "abcdef"]), \
                     self.assertRaisesRegex(SystemExit, "Set ET_S3_BUCKET"):
                    runpy.run_path(str(HERE / "mkdeploy.py"), run_name="__main__")
                boto.client.assert_not_called()

    def test_parameter_generator_reuses_bucket_and_region(self):
        for region in (None, "", "eu-west-1"):
            with self.subTest(region=region):
                env = {"ET_S3_BUCKET": "deployment-test-bucket"}
                if region is not None:
                    env["ET_S3_REGION"] = region
                boto = mock.Mock()
                boto.client.return_value.generate_presigned_url.return_value = "https://example.invalid/upload"
                outputs = {"/tmp/d.json": io.StringIO(), "/tmp/s.json": io.StringIO()}
                with mock.patch.dict(os.environ, env, clear=True), \
                     mock.patch.dict(sys.modules, {"boto3": boto, "botocore.config": mock.Mock()}), \
                     mock.patch.object(sys, "argv", ["mkdeploy.py", "abcdef"]), \
                     mock.patch("builtins.print"), \
                     mock.patch("builtins.open", side_effect=lambda path, mode: outputs[path]):
                    runpy.run_path(str(HERE / "mkdeploy.py"), run_name="__main__")
                self.assertEqual(boto.client.call_args.kwargs["region_name"], region or "ap-northeast-1")
                boto.client.return_value.generate_presigned_url.assert_called_once_with(
                    "put_object", Params={"Bucket": env["ET_S3_BUCKET"],
                                          "Key": "transfer/terminal/release-abcdef.tgz"}, ExpiresIn=3600)
                for path, key in (("/tmp/d.json", "src"), ("/tmp/s.json", "release")):
                    commands = json.loads(outputs[path].getvalue())["commands"]
                    self.assertIn(
                        f"s3://deployment-test-bucket/transfer/terminal/{key}-abcdef.tgz", commands[3])
                    self.assertIn(f"--region {region or 'ap-northeast-1'}", commands[3])


class WrapperFlowTest(unittest.TestCase):
    """et-git.sh deploy end to end: each SSM script runs against a sandboxed primary or standby host."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        self.s3 = self.root / "s3"
        self.s3.mkdir()
        self.state = self.root / "aws"
        self.state.mkdir()
        self.bindir = make_bindir(self.root / "bin")
        self.hosts = {}
        for region, name in (("eu-central-1", "primary"), ("ap-northeast-1", "standby")):
            (self.root / name).mkdir()
            self.hosts[region] = Host(self.root / name, self.bindir, self.s3)
        self.primary, self.standby = self.hosts["eu-central-1"], self.hosts["ap-northeast-1"]

    def deploy(self, markers=(), primary=None, standby=None):
        archive = self.root / "src.tar"
        with tarfile.open(archive, "w") as tar:
            for filename, content in source_files(markers).items():
                data = content.encode()
                info = tarfile.TarInfo(filename)
                info.mode = 0o755
                info.size = len(data)
                tar.addfile(info, io.BytesIO(data))
        config = {"bucket": "everytick-deploy-test", "hosts": {}}
        for region, host in self.hosts.items():
            extra = (primary if host is self.primary else standby) or {}
            env = {**host.env, "ET_GIT_COMMIT": COMMIT, "ET_GIT_ARCHIVE": str(archive), **extra.get("env", {})}
            config["hosts"][region] = {"root": str(host.root), "env": env,
                                       **{k: v for k, v in extra.items() if k != "env"}}
        (self.state / "config.json").write_text(json.dumps(config))
        env = {"PATH": f"{self.bindir}:{SYSTEM_PATH}", "HOME": str(self.root), "TMPDIR": str(self.root),
               "ET_AWS_CONFIG": str(self.state / "config.json"), "ET_AWS_STATE": str(self.state),
               "ET_S3": str(self.s3), "ET_S3_BUCKET": "everytick-deploy-test",
               "ET_PRIMARY_ID": "i-primary-test", "ET_STANDBY_ID": "i-standby-test", "ET_CF_DIST": "EDISTTEST"}
        return subprocess.run(["bash", str(HERE / "et-git.sh"), "deploy", "main"], env=env, text=True,
                              capture_output=True, timeout=300)

    def calls(self):
        path = self.state / "aws.log"
        return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []

    def sends(self, region):
        return [c for c in self.calls() if c["op"] == "send" and c["region"] == region]

    def test_both_regions_install_the_same_verified_artifact(self):
        result = self.deploy()
        text = result.stdout + result.stderr
        self.assertEqual(result.returncode, 0, text)
        release_id = re.search(r"^DEPLOYED_RELEASE=([0-9]{14})$", result.stdout, re.M).group(1)
        digest = re.search(r"^DEPLOYED_SHA256=([0-9a-f]{64})$", result.stdout, re.M).group(1)
        artifact = self.s3 / f"everytick-deploy-test/transfer/state/releases/release-{COMMIT[:10]}.tgz"
        self.assertEqual(sha256(artifact), digest)
        self.assertIn(f"STANDBY_SHA256={digest}", result.stdout)
        for host in (self.primary, self.standby):
            self.assertEqual(host.current(), host.base / "releases" / release_id)
            self.assertEqual((host.current() / ".git-commit").read_text().strip(), COMMIT)
            [stage] = host.stages()
            self.assertEqual(os.readlink(stage), release_id)
            [install_tmp] = host.base.glob(".install-tmp.*")
            self.assertEqual(list(install_tmp.iterdir()), [])
        [download_dir] = (self.standby.root / "tmp").glob("et-standby.*")
        self.assertFalse((download_dir / "release.tgz").exists())
        [standby_script] = [c["script"] for c in self.sends("ap-northeast-1") if "install-terminal.sh" in c["script"]]
        self.assertIn(f"EXPECT_SHA256={digest} EXPECT_RELEASE_ID={release_id}", standby_script)
        self.assertIn("sha256sum -c --status", standby_script)
        ops = [c["op"] for c in self.calls()]
        self.assertLess(max(i for i, c in enumerate(self.calls()) if c["op"] == "send" and "install-terminal.sh" in c["script"]),
                        ops.index("invalidate"))
        self.assertIn(f"status current={release_id}", result.stdout)

    def test_primary_ship_failure_stops_before_tokyo(self):
        result = self.deploy(primary={"env": {"FAIL_SHIP": "1"}})
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("SHIP FAILED", result.stdout)
        self.assertIn("Tokyo standby was not attempted", result.stderr)
        self.assertEqual(self.sends("ap-northeast-1"), [])
        self.assertNotIn("invalidate", [c["op"] for c in self.calls()])
        self.assertEqual(self.standby.current(), self.standby.prev)

    def test_primary_recovery_stops_before_tokyo(self):
        result = self.deploy(markers=(".test-fail-worker-restart",))
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("RECOVERY OK", result.stdout)
        self.assertIn("Tokyo standby was not attempted", result.stderr)
        self.assertEqual(self.sends("ap-northeast-1"), [])
        self.assertEqual(self.primary.current(), self.primary.prev)

    def test_missing_artifact_hash_stops_before_tokyo(self):
        result = self.deploy(primary={"drop": "DEPLOYED_SHA256="})
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Tokyo standby was not attempted", result.stderr)
        self.assertEqual(self.sends("ap-northeast-1"), [])

    def test_tampered_artifact_is_refused_by_tokyo(self):
        result = self.deploy(standby={"tamper": True})
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ARTIFACT MISMATCH", result.stdout)
        self.assertEqual(self.standby.current(), self.standby.prev)
        self.assertEqual(self.standby.stages(), [])
        self.assertEqual(self.standby.lines("systemctl.log"), [])
        self.assertNotIn("invalidate", [c["op"] for c in self.calls()])


if __name__ == "__main__":
    unittest.main()
