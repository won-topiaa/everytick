"""Toxic-flow test taker (devnet only): watches Binance BTCUSDT and our BTC fast book, and takes any maker quote that is stale
against Binance by more than EDGE_BPS (taker fee included). For every fill it records the taker's average price and the oracle
5 s later, so the maker's markout (adverse selection) can be compared between quoting modes. Env: RPC, KEY, CFG, OUT, SECS, EDGE_BPS.
SIGNED (px_signer OUT file): attach a signed price to every take; ADV=cherry picks, among the signatures the book would still
accept (FRESH_SLOTS old at most, newer than the book's), the one that prices the maker's pegged quotes best for the taker.
Never prints keys."""
import os, sys, json, time, base64, struct, asyncio, threading, urllib.request
sys.path.insert(0, "/data/et/everytick/sdk/py"); import everytick as et
from solders.keypair import Keypair; from solders.pubkey import Pubkey; from solders.hash import Hash
from solders.message import Message; from solders.transaction import Transaction; from solders.instruction import Instruction, AccountMeta
import websockets
E = os.environ.get; RPC = E("RPC"); c = json.load(open(E("CFG"))); kp = Keypair.from_bytes(bytes(json.load(open(c["key"]))))
P_ = Pubkey.from_string; PID = P_(c["program"]); SECS = float(E("SECS", "480")); EDGE = float(E("EDGE_BPS", "7")); QTY = int(E("QTY", "200"))
def rpc(m, p): return json.load(urllib.request.urlopen(urllib.request.Request(RPC, json.dumps({"jsonrpc":"2.0","id":1,"method":m,"params":p}).encode(), {"content-type":"application/json"}), timeout=5))["result"]
def accts(ks):
    v = rpc("getMultipleAccounts", [ks, {"encoding": "base64", "commitment": "processed"}])["value"]
    return [base64.b64decode(x["data"][0]) if x else None for x in v]
BIN = {"mid": None, "t": 0}
async def binance():
    while True:
        try:
            async with websockets.connect("wss://stream.binance.com:9443/ws/btcusdt@bookTicker") as w:
                async for m in w:
                    d = json.loads(m); BIN["mid"] = (float(d["b"]) + float(d["a"])) / 2; BIN["t"] = time.time()
        except Exception as e: print("binance", repr(e)[:80], flush=True); await asyncio.sleep(1)
SIGNED, FRESH, ADV = E("SIGNED"), int(E("FRESH_SLOTS", "2")), E("ADV", "cherry")
FAIR = E("FAIR")
if FAIR:  # fair = the oracle keeper's consensus before it is posted (the realistic informed taker), else Binance
    def fair_loop():
        while True:
            try: v = json.load(open(FAIR))["BTC"]; BIN["mid"] = float(v[0] if isinstance(v, list) else v); BIN["t"] = time.time()
            except Exception: pass
            time.sleep(0.05)
    threading.Thread(target=fair_loop, daemon=True).start()
else: threading.Thread(target=lambda: asyncio.run(binance()), daemon=True).start()
while BIN["mid"] is None: time.sleep(0.2)
m0 = et.decode_market(accts([c["market"]])[0]); K = (m0["oracle_px"]) / BIN["mid"]  # book px per USD
print("scale", round(K, 6), flush=True)
bh, bh_t = None, 0; fills = []; pend = []; t_end = time.time() + SECS; sent = 0
def user_state(): u = et.decode_user(accts([c["user"]])[0]); p = next((x for x in u["positions"] if str(x["market"]) == c["market"]), None); return u["cash"], (p["base"] if p else 0)
last_cash, last_base = user_state()
while time.time() < t_end:
    try:
        if time.time() - bh_t > 15: bh = Hash.from_string(rpc("getLatestBlockhash", [{"commitment": "processed"}])["value"]["blockhash"]); bh_t = time.time()
        d = accts([c["market"], c["fast"]] + c["slabs"]); m = et.decode_market(d[0]); orc = m["oracle_px"]
        fair = BIN["mid"] * K
        def book(base):
            asks, bids = [], []
            for raw in d[2:]:
                for q in et.decode_slab(raw, c["idx"], oracle=base)["quotes"]:
                    (asks if q["side"] == "ask" else bids).append(q["price"])
            return min([x for x in asks if x] or [0]), max(bids or [0])
        sig = {0: None, 1: None}; base = {0: orc, 1: orc}; info = {}
        if SIGNED:
            sj = json.load(open(SIGNED)); ring = sj["books"][c["market"]]; fb = et.decode_fastbook(d[1]); cur = ring[-1][1]
            ok = [x for x in ring if x[1] + FRESH >= cur and x[2] > fb["fast_ts"]]
            if ADV != "cherry": ok = ok[-1:]
            if ok:  # buy wants the lowest base (pegged asks lowest), sell the highest
                sig = {0: min(ok, key=lambda x: x[0]), 1: max(ok, key=lambda x: x[0])}; base = {0: sig[0][0], 1: sig[1][0]}
            elif fb["fast_slot"] + FRESH >= cur: base = {0: fb["fast_px"], 1: fb["fast_px"]}
            info = dict(newest=ring[-1][0], newest_ts=ring[-1][2])
        ba, bb = book(base[0])[0], book(base[1])[1]
        side = None
        if ba and ba < fair * (1 - EDGE / 1e4): side, limit = 0, ba
        elif bb and bb > fair * (1 + EDGE / 1e4): side, limit = 1, bb
        if side is not None:
            dd = bytes([66, side, 0, len(c["slabs"])]) + struct.pack("<QQ", limit, QTY)
            acc = [AccountMeta(kp.pubkey(), True, False), AccountMeta(P_(c["user"]), False, True), AccountMeta(P_(c["market"]), False, False), AccountMeta(P_(c["fast"]), False, True)] + [AccountMeta(P_(s), False, False) for s in c["slabs"]]
            ixs = [Instruction(PID, dd, acc + ([AccountMeta(et.INSTRUCTIONS_SYSVAR, False, False)] if SIGNED else []))]
            g = sig[side]
            if g:
                ixs.insert(0, et.ed25519_ix([(P_(sj["signer"]), bytes.fromhex(g[3]), et.fast_px_message(c["market"], g[0], g[1], g[2]))]))
                info.update(used=g[0], used_age_ms=int(time.time() * 1000) - g[2], cherry_bps=round(1e4 * (g[0] - info["newest"]) / info["newest"], 2))
            tx = Transaction([kp], Message.new_with_blockhash(ixs, kp.pubkey(), bh), bh)
            rpc("sendTransaction", [base64.b64encode(bytes(tx)).decode(), {"encoding": "base64", "skipPreflight": True}]); sent += 1
            time.sleep(0.9)  # let it land, then read what filled
            cash, base = user_state(); db = base - last_base
            if db: fills.append(dict(t=time.time(), side=side, lots=db, px=-(cash - last_cash) / db, oracle=orc, fair=fair, **info))
            last_cash, last_base = cash, base
        # markout: oracle 5 s after each fill
        for f in fills:
            if "o5" not in f and time.time() - f["t"] >= 5: f["o5"] = orc
    except Exception as e: print("loop", repr(e)[:100], flush=True); time.sleep(0.5)
    time.sleep(0.15)
time.sleep(6); m = et.decode_market(accts([c["market"]])[0])
for f in fills: f.setdefault("o5", m["oracle_px"])
# maker markout per lot = what the maker lost to the taker 5 s later (taker side: +lots bought)
mo = [f["lots"] * (f["o5"] - f["px"]) for f in fills]
lots = sum(abs(f["lots"]) for f in fills)
out = dict(sent=sent, fills=len(fills), lots=lots, maker_loss_px_lots=round(sum(mo), 1), maker_loss_bps=round(1e4 * sum(mo) / max(1, sum(abs(f["lots"]) * f["px"] for f in fills)), 2))
json.dump(dict(summary=out, fills=fills), open(E("OUT"), "w")); print(json.dumps(out), flush=True)
