"""The matching live Ticking index extends the verified AWS replica between copies."""
import json
import math
import time
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from threading import Lock
from urllib.parse import urlencode
from urllib.request import urlopen

FRAMES = {60:"1m",300:"5m",900:"15m",3600:"1h",14400:"4h",86400:"1d"}
pool = ThreadPoolExecutor(max_workers=4)
cache = OrderedDict()
jobs = {}
lock = Lock()


def read(series, sec, before):
    q = {"market":series, "interval":FRAMES[sec], "limit":600, "history":"full", "gap_policy":"recorded"}
    if before:
        q["before"] = before * 1000
    with urlopen("https://api.ticking.dev/api/public/engine/candles?" + urlencode(q), timeout=4) as resp:
        raw = resp.read(3_000_001)
    if len(raw) > 3_000_000:
        raise ValueError("Oversized Ticking page")
    j = json.loads(raw)
    identity = j.get("identity") or {}
    if j.get("market") != series or j.get("interval") != FRAMES[sec] or any(identity.get(k) != v for k,v in
            {"market":series, "series":"tick_index", "aggregation":"tick_index_v1", "quote":"USD", "venue":"ticking"}.items()):
        raise ValueError("Ticking series mismatch")
    out = {}
    for b in j.get("candles", []):
        if b.get("synthetic") or not isinstance(b.get("time"), int): continue
        t = b["time"] // 1000
        if t % sec or (before and t >= before): continue
        o,h,l,c = (b[k] for k in ("open","high","low","close"))
        if not all(isinstance(x,(float,int)) and math.isfinite(x) for x in (o,h,l,c)) or not 0 < l <= min(o,c) <= max(o,c) <= h: continue
        volume = b.get("volumeObservation") or {}
        out[t] = (t,o,h,l,c,volume.get("quoteVolume") or 0,volume.get("count") or 0)
    return out


def refresh(key):
    try:
        rows = read(*key)
        with lock:
            cache[key] = (time.monotonic(), rows)
            cache.move_to_end(key)
            while len(cache)>96: cache.popitem(last=False)
    finally:
        with lock: jobs.pop(key,None)


def extend(page, before, latest):
    sec,last = page["interval"],page["last"]
    if last is None or (not latest and before <= last + sec): return page
    key = (page["series"], sec, None if latest else before)
    if latest:
        with lock:
            at, rows = cache.get(key, (0, {}))
            if time.monotonic()-at>10 and key not in jobs and len(jobs)<12:
                jobs[key] = pool.submit(refresh,key)
    else:
        rows = read(*key)
    rows = {t:r for t,r in rows.items() if t>=last and t<before}
    if not rows: return page
    cols = page["cols"]
    # A recent page may be wholly beyond the snapshot. Return it alone so its oldest time
    # remains a usable cursor for the intervening pages. Never leap across missing history.
    base = {} if min(rows)>last+sec else {r[0]:r for r in zip(*(cols[k] for k in "tohlcvn"))}
    base.update(rows)
    ordered = [base[t] for t in sorted(base)[-600:]]
    return {**page, "last": max(last,ordered[-1][0]), "more": ordered[0][0]>page["first"],
            "cols": {k:[r[i] for r in ordered] for i,k in enumerate("tohlcvn")}}
