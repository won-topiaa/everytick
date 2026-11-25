"""Read Ticking equity composites from the retained and recent SQLite stores."""
import json
import re
import sqlite3
import time
from contextlib import closing
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import parse_qs, urlsplit
from equity_tail import extend

DB_ROOT = "/srv/skew/em-composite/data"
FRAMES = {60, 300, 900, 3600, 14400, 86400}
LIMIT = 600


def read_page(symbol, interval, before):
    rows = {}
    first, last = None, None
    series = f"eq:US:{symbol}"
    for name in ("history", "bars"):
        with closing(sqlite3.connect(f"file:{DB_ROOT}/{name}.sqlite3?mode=ro", uri=True, timeout=2)) as db:
            entry = db.execute("SELECT id FROM syms WHERE name=?", (series,)).fetchone()
            if entry is None:
                continue
            selector = (entry[0], interval)
            for direction in ("ASC", "DESC"):
                end = db.execute(f"SELECT t FROM bars WHERE sym=? AND res=? ORDER BY t {direction} LIMIT 1", selector).fetchone()
                if end and direction == "ASC":
                    first = end[0] if first is None else min(first, end[0])
                elif end:
                    last = end[0] if last is None else max(last, end[0])
            page = db.execute("SELECT t,o,h,l,c,qv,n FROM bars WHERE sym=? AND res=? AND t<? ORDER BY t DESC LIMIT ?", (*selector, before, LIMIT))
            for row in page:
                rows[row[0]] = row
    page = [rows[t] for t in sorted(rows)[-LIMIT:]]
    return {"series": series, "interval": interval, "source": "Ticking equity composite", "first": first, "last": last,
            "cols": {k: [row[i] for row in page] for i, k in enumerate("tohlcvn")},
            "more": bool(page and first is not None and page[0][0] > first)}


class Reader(BaseHTTPRequestHandler):
    def do_GET(self):
        url = urlsplit(self.path)
        q = parse_qs(url.query)
        try:
            if url.path != "/api/public/everytick/stock-candles":
                self.send_error(404)
                return
            symbol = q.get("symbol", [""])[0]
            interval = int(q.get("interval", ["0"])[0])
            before = int(q.get("before", [int(time.time()) + 1])[0])
            if not re.fullmatch(r"[A-Z0-9][A-Z0-9.\-]{0,18}", symbol) or interval not in FRAMES or not 0 < before <= 2**36:
                raise ValueError
            result = read_page(symbol, interval, before)
            try:
                result = extend(result, before, "before" not in q)
            except (OSError, ValueError, KeyError, TypeError):
                if "before" in q:
                    self.send_error(503)
                    return
        except ValueError:
            self.send_error(400)
            return
        except sqlite3.Error:
            self.send_error(503)
            return
        body = json.dumps(result, separators=(",", ":"), allow_nan=False).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


if __name__ == "__main__":
    HTTPServer(("127.0.0.1", 19472), Reader).serve_forever()
