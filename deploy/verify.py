"""Exercise a deployment made by setup_devnet.py: oracle posts for two markets, a reference market maker quoting both,
a taker trading both on one cross-margined account (pooled collateral), and the crank. Local validator or devnet.
Env: RPC, STATE, PROGRAM_KEY, ADMIN_KEY, ORACLE_KEY, CRANK_KEY, MARKETS_USE (comma names), SECONDS"""
import os, sys, json, time, struct, base64, subprocess, signal, threading, random
sys.path.insert(0, "/data/et/everytick/sdk/py"); import everytick as et
sys.path.insert(0, "/data/et/everytick/deploy"); import setup_devnet as sd
from solders.keypair import Keypair
from solders.pubkey import Pubkey
from solders.instruction import Instruction
from solders.system_program import create_account, CreateAccountParams
from solders.compute_budget import set_compute_unit_limit
E = os.environ.get; st = sd.st; PID = sd.PID; ADMIN, ORC = sd.ADMIN, sd.ORC; P = lambda s: Pubkey.from_string(s)
mint, pool, vault = P(st["mint"]), P(st["pool"]), P(st["vault"])
use = E("MARKETS_USE", "BTC,ETH").split(","); M = {n: st["markets"][n] for n in use}
A = {n: {k: P(v) for k, v in M[n]["accounts"].items()} for n in use}
res = {}
def fund(kp, sol=2):
    sd.send([Instruction(Pubkey.from_string("11111111111111111111111111111111"), struct.pack("<IQ", 2, int(sol * 1e9)), [sd.S(ADMIN.pubkey()), sd.W(kp.pubkey())])], [], "fund sol")
def user(dep):
    kp = Keypair(); fund(kp, 1)
    u, i0 = sd.new_acct(et.SIZES["USER"], PID); s_, i1 = sd.new_acct(165, sd.TOKEN)
    sd.send([i0, i1, Instruction(sd.TOKEN, bytes([18]) + bytes(kp.pubkey()), [sd.W(s_.pubkey()), sd.R(mint)]), et.init_user(PID, kp.pubkey(), u.pubkey()),
             Instruction(sd.TOKEN, bytes([7]) + struct.pack("<Q", dep), [sd.W(mint), sd.W(s_.pubkey()), sd.S(ADMIN.pubkey())])], [u, s_, kp], "user")
    n0 = use[0]
    sd.send([et.deposit(PID, kp.pubkey(), u.pubkey(), A[n0]["market"], vault, s_.pubkey(), dep)], [kp], "deposit")
    return kp, u.pubkey()
PX = {n: M[n]["px0"] for n in use}; stop = [False]
def poster():
    while not stop[0]:
        ixs = []
        for n in use:
            PX[n] = int(PX[n] * (1 + random.uniform(-0.0005, 0.0005)))
            ixs += [sd.post_ix(A[n]["agg"], PX[n]), et.update_oracle(PID, A[n]["market"], A[n]["agg"])]
        try: sd.send(ixs, [ORC], "post")
        except SystemExit as x: print("post err", str(x)[:200], flush=True)
        time.sleep(1)
threading.Thread(target=poster, daemon=True).start(); time.sleep(3)
mk, mu = user(1_000_000_000_000)  # 1M test USD
slab, i0 = sd.new_acct(et.SIZES["SLAB"], PID); sd.send([i0, et.slab_init(PID, mk.pubkey(), mu, slab.pubkey())], [slab, mk], "slab")
for n in use: sd.send([Instruction(PID, bytes([62]), [sd.S(ADMIN.pubkey()), sd.R(A[n]["market"]), sd.W(A[n]["fast"]), sd.R(slab.pubkey())])], [], "join")
kf = "/tmp/vmm.json"; json.dump(list(bytes(mk)), open(kf, "w"))
MKS = ",".join(f"{A[n]['market']}:{A[n]['fast']}:{M[n]['idx']}" for n in use)
if E("MM_BIN"):  # C++ market maker
    host, port = sd.RPC.split("//")[1].split(":") if sd.RPC.count(":") == 2 else ("127.0.0.1", "8899")
    open("/tmp/vmm.cfg", "w").write(f"rpc_host {host}\nrpc_port {port}\npayer_file {kf}\nprogram {PID}\nuser {mu}\nslab {slab.pubkey()}\nmarkets {MKS}\n"
                                    f"size 200\nmax_pos 5000\ntarget 200000000000\nperiod_ms 1000\nlevels 4\n")
    mm = subprocess.Popen([E("MM_BIN"), "/tmp/vmm.cfg"], stdout=open("/tmp/vmm.log", "w"), stderr=subprocess.STDOUT)
else: mm = subprocess.Popen(["python3", "-u", "/data/et/everytick/mm/fast_mm.py"], stdout=open("/tmp/vmm.log", "w"), stderr=subprocess.STDOUT,
    env=dict(os.environ, RPC=sd.RPC, PROGRAM_ID=str(PID), MM_KEY=kf, USER=str(mu), SLAB=str(slab.pubkey()), MARKETS=",".join(f"{A[n]['market']}:{A[n]['fast']}:{M[n]['idx']}" for n in use),
             SIZE="200", MAX_POS="5000", TARGET="200000000000", PERIOD_S="1.0"))
cr = subprocess.Popen(["python3", "-u", "/data/et/everytick/keeper/crank.py"], stdout=open("/tmp/vcrank.log", "w"), stderr=subprocess.STDOUT,
    env=dict(os.environ, CRANK_RPC=sd.RPC, CRANK_PROGRAM=str(PID), KEEPER_KEY=E("CRANK_KEY"), CRANK_STATE="/tmp/vcrank_state.json", CRANK_RPS=E("CRANK_RPS", "4"), CRANK_PERIOD="2", CRANK_MAX_SOL_DAY="0.5"))
tk, tu = user(10_000_000_000)  # 10k test USD
time.sleep(12)
ok = bad = 0; t0 = time.time(); errs = []
while time.time() - t0 < float(E("SECONDS", "40")):
    for n in use:
        f = et.decode_fastbook(sd.acct(A[n]["fast"])); slabs = [x["slab"] for x in f["makers"]]
        other = [A[x]["market"] for x in use if x != n]
        side = random.randrange(2); mid = PX[n] * 1 // int(st["markets"][n].get("px_div_", 1))
        m = et.decode_market(sd.acct(A[n]["market"])); px = m["mark_px"] or m["oracle_px"]
        lim = int(px * (1.01 if side == 0 else 0.99))
        try:
            sd.send([set_compute_unit_limit(60000), et.update_oracle(PID, A[n]["market"], A[n]["agg"]),
                     et.take_fast(PID, tk.pubkey(), tu, A[n]["market"], A[n]["fast"], slabs, side, lim, random.randrange(1, 50), other_markets=other)], [tk], "take"); ok += 1
        except SystemExit as x: bad += 1; errs.append(str(x)[:160])
    time.sleep(1)
stop[0] = True; time.sleep(4)
u = et.decode_user(sd.acct(tu)); mku = et.decode_user(sd.acct(mu))
res.update(takes_ok=ok, takes_failed=bad, errors=errs[:3], taker_cash=u["cash"], taker_positions={str(p["market"])[:6]: p["base"] for p in u["positions"]},
           maker_positions={str(p["market"])[:6]: p["base"] for p in mku["positions"]},
           fills={n: et.decode_fastbook(sd.acct(A[n]["fast"]))["fills"] for n in use},
           maker_margin={n: et.decode_fastbook(sd.acct(A[n]["fast"]))["makers"][0]["margin"] for n in use})
mm.send_signal(signal.SIGTERM); cr.send_signal(signal.SIGTERM)
print(json.dumps(res, default=str), flush=True)
print("crank:", open("/tmp/vcrank.log").read()[-600:].replace("\n", " | "))
print("mm:", open("/tmp/vmm.log").read()[-400:].replace("\n", " | "))
