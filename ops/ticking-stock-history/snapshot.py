"""Publish checked Ticking candle databases without exposing the incoming rsync files."""
import json
import os
import sqlite3
import time
from contextlib import closing
from pathlib import Path

SOURCE = Path("/srv/skew/em-composite/data")
DEST = Path("/var/lib/everytick-stock-history")


def signature(path):
    info = path.stat()
    return [info.st_ino, info.st_size, info.st_mtime_ns]


def inputs(path):
    wal = Path(str(path) + "-wal")
    return [signature(path), signature(wal) if wal.exists() else None]


def publish(name):
    source = SOURCE / (name + ".sqlite3")
    target = DEST / source.name
    manifest = DEST / (name + ".json")
    start = inputs(source)
    if target.exists() and manifest.exists() and json.loads(manifest.read_text()) == start:
        return
    # rsync gives unfinished files an epoch mtime and the matching WAL arrives separately.
    if any(sig and sig[2] < 1_000_000_000_000_000_000 for sig in start):
        raise RuntimeError(name + " copy in progress")
    tmp = DEST / (name + ".next")
    tmp.unlink(missing_ok=True)
    try:
        with closing(sqlite3.connect("file:" + str(source) + "?mode=ro", uri=True, timeout=4)) as src, closing(sqlite3.connect(tmp)) as dst:
            src.backup(dst, pages=2048)
            dst.execute("PRAGMA journal_mode=DELETE")
            if inputs(source) != start:
                raise RuntimeError(name + " changed during backup")
            if dst.execute("PRAGMA quick_check").fetchall() != [("ok",)]:
                raise RuntimeError(name + " failed SQLite verification")
            query = "SELECT min(t),max(t) FROM bars WHERE sym=(SELECT id FROM syms WHERE name='eq:US:NVDA') AND res=86400"
            lo, hi = dst.execute(query).fetchone()
            if not lo or not hi: raise RuntimeError(name + " missing archive anchor")
            if target.exists():
                with closing(sqlite3.connect("file:"+str(target)+"?immutable=1",uri=True)) as old:
                    old_lo,old_hi=old.execute(query).fetchone()
                if lo>old_lo or hi<old_hi: raise RuntimeError(name+" rejected truncated coverage")
        os.chmod(tmp, 0o640)
        os.replace(tmp, target)
        manifest.write_text(json.dumps(start))
        print(name, "published", lo, hi, flush=True)
    finally:
        tmp.unlink(missing_ok=True)


if __name__ == "__main__":
    failed = False
    for name in ("bars", "history"):
        try: publish(name)
        except (OSError, ValueError, sqlite3.Error, RuntimeError) as e:
            print(name, type(e).__name__, str(e)[:100], flush=True)
            failed = True
    raise SystemExit(1 if failed else 0)
