"""Fresh everytick deployment state on a cluster: test collateral mint, shared-collateral pool, and one fast-path market per
ticker (aggregated oracle account, market, insurance, ADL rank, FastBook, leverage from markets.json). Idempotent: progress
is kept in STATE and every step is skipped once done, so a rerun resumes. Never prints secret keys.
Env: RPC, PROGRAM_KEY (program keypair file, for the id), ADMIN_KEY, ORACLE_KEY, STATE, MARKETS (markets.json), TICKERS
(tickers.json), RPS (send rate), PRICE_SRC (live = copy current prices from the live devnet oracle accounts, else 100.0)."""
import os, sys, json, time, struct, base64, hashlib, urllib.request, threading
from solders.keypair import Keypair
from solders.pubkey import Pubkey
from solders.instruction import Instruction, AccountMeta
from solders.transaction import Transaction
from solders.hash import Hash
from solders.system_program import create_account, CreateAccountParams
E = os.environ.get
RPC = E("RPC", "https://api.devnet.solana.com"); RPS = float(E("RPS", "3")); LIVE = "https://api.devnet.solana.com"
load = lambda p: Keypair.from_bytes(bytes(json.load(open(p))))
PID = load(E("PROGRAM_KEY")).pubkey(); ADMIN = load(E("ADMIN_KEY")); ORC = load(E("ORACLE_KEY"))
STATE = E("STATE"); st = json.load(open(STATE)) if os.path.exists(STATE) else {"markets": {}}
TOKEN = Pubkey.from_string("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA")
SIZES = dict(MARKET=832, INS=56, AGG=160, RANK=696, FAST=2008, POOL=168, MINT=82, TOKACC=165)
W = lambda k: AccountMeta(k, False, True); R = lambda k: AccountMeta(k, False, False); S = lambda k: AccountMeta(k, True, True)
_lk = threading.Lock(); _next = [0.0]
def rpc(m, p, url=None):
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": m, "params": p}).encode()
    for i in range(8):
        if url is None:
            with _lk:
                w = _next[0] - time.time()
                if w > 0: time.sleep(w)
                _next[0] = max(time.time(), _next[0]) + 1.0 / RPS
        try:
            r = json.loads(urllib.request.urlopen(urllib.request.Request(url or RPC, body, {"Content-Type": "application/json"}), timeout=30).read())
            if "error" in r and r["error"].get("code") in (429, -32005): raise RuntimeError(r["error"])
            return r
        except Exception as e:  # public RPC: 429 means wait, so back off up to ~2 minutes in total
            if i == 7: raise
            time.sleep(min(30, 1.0 * 2 ** i))
_slk = threading.Lock()
def save():
    with _slk: json.dump(st, open(STATE + ".tmp", "w"), indent=1); os.replace(STATE + ".tmp", STATE)
def rent(n): return rpc("getMinimumBalanceForRentExemption", [n])["result"]
def send(ixs, signers, label):
    bh = rpc("getLatestBlockhash", [{"commitment": "confirmed"}])["result"]["value"]["blockhash"]
    tx = Transaction.new_signed_with_payer(ixs, ADMIN.pubkey(), [ADMIN] + [s for s in signers if s.pubkey() != ADMIN.pubkey()], Hash.from_string(bh))
    raw = base64.b64encode(bytes(tx)).decode()
    r = rpc("sendTransaction", [raw, {"encoding": "base64", "preflightCommitment": "confirmed"}])
    if "error" in r: raise SystemExit(f"{label}: {json.dumps(r['error'])[:600]}")
    sig = r["result"]
    for _ in range(90):
        v = rpc("getSignatureStatuses", [[sig]])["result"]["value"][0]
        if v and v.get("confirmationStatus") in ("confirmed", "finalized"):
            if v.get("err"): raise SystemExit(f"{label}: failed {v['err']}")
            return sig
        time.sleep(1)
    raise SystemExit(f"{label}: not confirmed")
def new_acct(size, owner):
    k = Keypair(); return k, create_account(CreateAccountParams(from_pubkey=ADMIN.pubkey(), to_pubkey=k.pubkey(), lamports=rent(size), space=size, owner=owner))
def acct(k, url=None):
    v = rpc("getAccountInfo", [str(k), {"encoding": "base64", "commitment": "confirmed"}], url)["result"]["value"]
    return base64.b64decode(v["data"][0]) if v else None
def wait_slot():  # timelocked steps need the next slot (setup build: TIMELOCK_SLOTS = 1)
    s0 = rpc("getSlot", [{"commitment": "confirmed"}])["result"]
    while rpc("getSlot", [{"commitment": "confirmed"}])["result"] <= s0 + 1: time.sleep(0.4)
LAST_TS = {}; POOL_LK = threading.Lock()
def post_ix(agg, px):
    ts = max(int(time.time()), LAST_TS.get(agg, 0) + 1); LAST_TS[agg] = ts
    return Instruction(PID, bytes([41]) + struct.pack("<qqqq", px, max(1, px // 2000), ts, 3), [S(ORC.pubkey()), W(agg)])

def base():
    if "mint" not in st:
        m, i0 = new_acct(SIZES["MINT"], TOKEN)
        send([i0, Instruction(TOKEN, bytes([20, 6]) + bytes(ADMIN.pubkey()) + bytes([0]), [W(m.pubkey())])], [m], "mint")
        st["mint"] = str(m.pubkey()); save()
    if "pool" not in st:
        mint = Pubkey.from_string(st["mint"]); p, ip = new_acct(SIZES["POOL"], PID)
        pda, bump = Pubkey.find_program_address([b"vault", bytes(p.pubkey())], PID); tv, it = new_acct(SIZES["TOKACC"], TOKEN)
        send([ip, it, Instruction(TOKEN, bytes([18]) + bytes(pda), [W(tv.pubkey()), R(mint)]),
              Instruction(PID, bytes([27, bump]) + struct.pack("<Q", 0), [S(ADMIN.pubkey()), W(p.pubkey()), R(tv.pubkey())])], [p, tv], "pool")
        st.update(pool=str(p.pubkey()), vault=str(tv.pubkey()), vault_pda=str(pda), bump=bump); save()

def market(i, mdef):
    name = mdef["name"]; tk = name.split(":")[-1]; e = st["markets"].setdefault(name, {"ticker": tk, "idx": i}); pool = Pubkey.from_string(st["pool"])
    feed = hashlib.sha256(("everytick:" + tk).encode()).digest()
    if "accounts" not in e:
        ks = {}; ixs = []
        for nm in ("market", "insurance", "agg", "rank", "fast"):
            k, ix = new_acct(SIZES[{"market": "MARKET", "insurance": "INS", "agg": "AGG", "rank": "RANK", "fast": "FAST"}[nm]], PID); ks[nm] = k; ixs.append(ix)
        send(ixs[:3], [ks["market"], ks["insurance"], ks["agg"]], f"{name} accounts 1")
        send(ixs[3:] + [Instruction(PID, bytes([40]) + feed + struct.pack("<iQ", -8, 0), [S(ORC.pubkey()), W(ks["agg"].pubkey())])],
             [ks["rank"], ks["fast"], ORC], f"{name} accounts 2")
        e["accounts"] = {k: str(v.pubkey()) for k, v in ks.items()}; save()
    a = {k: Pubkey.from_string(v) for k, v in e["accounts"].items()}
    if not e.get("init"):
      with POOL_LK:  # the pool holds one pending admission at a time: propose -> wait -> init must not interleave across markets
        send([Instruction(PID, bytes([32]) + bytes(a["market"]), [W(pool), S(ADMIN.pubkey())])], [], f"{name} propose"); wait_slot()
        px = e.get("px0") or price(mdef); e["px0"] = px
        d = bytes([10, st["bump"]]) + feed
        for v in (100, 150, 100, 120, (-8) & (2**64 - 1), 1, int(mdef["devnet"]["px_div"]), 10**15): d += struct.pack("<Q", v)
        init = Instruction(PID, d, [S(ADMIN.pubkey()), W(a["market"]), W(a["insurance"]), R(Pubkey.from_string(st["vault"])), R(a["agg"]), W(pool), S(ADMIN.pubkey())])
        send([post_ix(a["agg"], px), init, Instruction(PID, bytes([4]), [W(a["market"]), R(a["agg"])]),
              Instruction(PID, bytes([26]), [S(ADMIN.pubkey()), W(a["market"]), W(a["rank"])]),
              Instruction(PID, bytes([61]) + struct.pack("<Q", i), [S(ADMIN.pubkey()), R(a["market"]), W(a["fast"])])], [ORC], f"{name} init")
        e["init"] = 1; save()
    # Pooled markets may only tighten margin from the defaults (IMR 1000, MMR 500 bps = 10x, AUDIT V5-4): markets listed above 10x stay at 10x.
    lev = max(1, int(mdef.get("maxLeverage", 10))); imr = max(1000, -(-10000 // lev)); mmr = max(500, imr // 2)
    order = [(4, imr), (5, mmr)]  # raise IMR first so MMR < IMR holds at every step
    e["imr_bps"], e["mmr_bps"] = imr, mmr
    for op, v in order:
        tag = f"op{op}"
        if e.get(tag) == v or v == {4: 1000, 5: 500}[op]: continue
        send([Instruction(PID, bytes([28, op]) + struct.pack("<Q", v), [S(ADMIN.pubkey()), W(a["market"])])], [], f"{name} propose op{op}")
        wait_slot()
        send([Instruction(PID, bytes([29]), [W(a["market"])])], [], f"{name} execute op{op}")
        e[tag] = v; save()
    e["done"] = 1; save()
LIVEPX = {}
def price(mdef):
    if E("PRICE_SRC") != "live": return 100_00000000
    b = acct(mdef["devnet"]["oracle"], LIVE)
    return struct.unpack_from("<q", b, 73)[0] if b else 100_00000000

if __name__ == "__main__":
    tick = set(json.load(open(E("TICKERS"))))
    mkts = [m for m in json.load(open(E("MARKETS"))) if m.get("deployed") and m["name"].split(":")[-1] in tick]
    lim = int(E("LIMIT", "0")) or len(mkts); mkts = mkts[:lim]
    st["program"] = str(PID); st["admin"] = str(ADMIN.pubkey()); st["oracle_authority"] = str(ORC.pubkey()); save()
    base(); print("base", st["mint"], st["pool"], flush=True)
    errs = []
    def run(chunk):
        for i, m in chunk:
            try: market(i, m)
            except SystemExit as x: errs.append(str(x)); print("ERR", str(x)[:300], flush=True)
    items = list(enumerate(mkts)); n = int(E("THREADS", "4"))
    ts = [threading.Thread(target=run, args=(items[k::n],)) for k in range(n)]; [t.start() for t in ts]; [t.join() for t in ts]
    done = sum(1 for v in st["markets"].values() if v.get("done"))
    print(f"markets done {done}/{len(mkts)} errors {len(errs)}", flush=True)
    json.dump({v["ticker"]: {"agg": v["accounts"]["agg"], "market": v["accounts"]["market"]} for v in st["markets"].values() if v.get("done")},
              open(os.path.join(os.path.dirname(STATE), "agg_state.json"), "w"), indent=1)
