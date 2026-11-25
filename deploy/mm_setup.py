"""Market-maker account for a deployment: perp user funded with test collateral, one slab, approved on every market.
Writes MM_CFG (config for mm-bot/fast_mm) . Env as setup_devnet.py plus MM_KEY, MM_CFG, RPC_PORT (local rpc_proxy), DEPOSIT."""
import os, sys, json, struct
sys.path.insert(0, "/data/et/everytick/sdk/py"); import everytick as et
sys.path.insert(0, "/data/et/everytick/deploy"); import setup_devnet as sd
from solders.instruction import Instruction
E = os.environ.get; st = sd.st; PID = sd.PID; ADMIN = sd.ADMIN; P = sd.Pubkey.from_string
mm = sd.load(E("MM_KEY")); mint, vault = P(st["mint"]), P(st["vault"]); dep = int(E("DEPOSIT", str(10**12)))
mk = {n: v for n, v in st["markets"].items() if v.get("done")}; first = next(iter(mk.values()))["accounts"]["market"]
m = st.setdefault("mm", {})
if "user" not in m:
    u, i0 = sd.new_acct(et.SIZES["USER"], PID); s_, i1 = sd.new_acct(165, sd.TOKEN)
    sd.send([i0, i1, Instruction(sd.TOKEN, bytes([18]) + bytes(mm.pubkey()), [sd.W(s_.pubkey()), sd.R(mint)]), et.init_user(PID, mm.pubkey(), u.pubkey()),
             Instruction(sd.TOKEN, bytes([7]) + struct.pack("<Q", dep), [sd.W(mint), sd.W(s_.pubkey()), sd.S(ADMIN.pubkey())])], [u, s_, mm], "mm user")
    sd.send([et.deposit(PID, mm.pubkey(), u.pubkey(), P(first), vault, s_.pubkey(), dep)], [mm], "mm deposit")
    m.update(user=str(u.pubkey()), token=str(s_.pubkey())); sd.save()
if "slab" not in m:
    sl, i2 = sd.new_acct(et.SIZES["SLAB"], PID); sd.send([i2, et.slab_init(PID, mm.pubkey(), P(m["user"]), sl.pubkey())], [sl, mm], "slab"); m["slab"] = str(sl.pubkey()); sd.save()
joined = set(m.get("joined", [])); todo = [n for n in mk if n not in joined]
for k in range(0, len(todo), 6):
    chunk = todo[k:k + 6]
    sd.send([Instruction(PID, bytes([62]), [sd.S(ADMIN.pubkey()), sd.R(P(mk[n]["accounts"]["market"])), sd.W(P(mk[n]["accounts"]["fast"])), sd.R(P(m["slab"]))]) for n in chunk], [], "join")
    joined |= set(chunk); m["joined"] = sorted(joined); sd.save()
markets = ",".join(f"{v['accounts']['market']}:{v['accounts']['fast']}:{v['idx']}" for v in mk.values())
open(E("MM_CFG"), "w").write(f"rpc_host 127.0.0.1\nrpc_port {E('RPC_PORT', '8898')}\npayer_file {E('MM_KEY')}\nprogram {PID}\nuser {m['user']}\nslab {m['slab']}\nmarkets {markets}\n"
    f"spread_bps 10\nstep_bps 8\nlevels 2\nsize 2000\nmax_pos 50000\ntarget 2000000000\nperiod_ms 3000\nstale_slots 300\ncu_price 1000\n")
print("mm ready", m["user"], m["slab"], len(joined), "markets")
