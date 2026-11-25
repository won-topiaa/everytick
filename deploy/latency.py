"""Live latency of the two user-facing actions on a deployment: a maker requote (slab_quote, one tx, 4 levels) and a taker
order (update_oracle + take_fast, 1 lot against the live MM). For each: wall time from send to 'processed' and to 'confirmed'
(status polled every 250 ms), slots from the slot read just before sending to the landing slot, and how many failed or never
landed. Uses its own maker/taker accounts. Env as setup_devnet.py plus PROBE_KEY, N, MARKET (name)."""
import os, sys, json, time, struct, base64
sys.path.insert(0, "/data/et/everytick/sdk/py"); import everytick as et
sys.path.insert(0, "/data/et/everytick/deploy"); import setup_devnet as sd
from solders.instruction import Instruction
from solders.transaction import Transaction
from solders.hash import Hash
from solders.compute_budget import set_compute_unit_limit, set_compute_unit_price
from solders.system_program import transfer, TransferParams
E = os.environ.get; st = sd.st; PID = sd.PID; ADMIN = sd.ADMIN; P = sd.Pubkey.from_string
pk = sd.load(E("PROBE_KEY")); name = E("MARKET", "BTC"); A = {k: P(v) for k, v in st["markets"][name]["accounts"].items()}; idx = st["markets"][name]["idx"]
mint, vault = P(st["mint"]), P(st["vault"]); pr = st.setdefault("probe", {})
if "user" not in pr:
    sd.send([transfer(TransferParams(from_pubkey=ADMIN.pubkey(), to_pubkey=pk.pubkey(), lamports=int(0.3e9)))], [], "fund probe")
    u, i0 = sd.new_acct(et.SIZES["USER"], PID); s_, i1 = sd.new_acct(165, sd.TOKEN)
    sd.send([i0, i1, Instruction(sd.TOKEN, bytes([18]) + bytes(pk.pubkey()), [sd.W(s_.pubkey()), sd.R(mint)]), et.init_user(PID, pk.pubkey(), u.pubkey()),
             Instruction(sd.TOKEN, bytes([7]) + struct.pack("<Q", 10**11), [sd.W(mint), sd.W(s_.pubkey()), sd.S(ADMIN.pubkey())])], [u, s_, pk], "probe user")
    sd.send([et.deposit(PID, pk.pubkey(), u.pubkey(), A["market"], vault, s_.pubkey(), 10**11)], [pk], "probe deposit")
    pr["user"] = str(u.pubkey()); sd.save()
if "slab" not in pr:
    sl, i2 = sd.new_acct(et.SIZES["SLAB"], PID); sd.send([i2, et.slab_init(PID, pk.pubkey(), P(pr["user"]), sl.pubkey())], [sl, pk], "probe slab"); pr["slab"] = str(sl.pubkey()); sd.save()
user, slab = P(pr["user"]), P(pr["slab"])
def run(kind, n):
    lat_p, lat_c, slots, failed, lost = [], [], [], 0, 0
    for i in range(n):
        m = et.decode_market(sd.acct(A["market"])); px = m["mark_px"] or m["oracle_px"]
        if kind == "requote":  # far from the mark so takers never hit the probe's own quotes
            ixs = [set_compute_unit_limit(4000), set_compute_unit_price(1000), et.slab_quote(PID, pk.pubkey(), slab, [(et.quote_index(idx, s, l), int(px * (0.8 - 0.01 * l if s == 0 else 1.2 + 0.01 * l)), 1) for s in (0, 1) for l in (0, 1)])]
        else:
            f = et.decode_fastbook(sd.acct(A["fast"])); side = i % 2
            ixs = [set_compute_unit_limit(60000), set_compute_unit_price(1000), et.update_oracle(PID, A["market"], A["agg"]),
                   et.take_fast(PID, pk.pubkey(), user, A["market"], A["fast"], [x["slab"] for x in f["makers"]], side, int(px * (1.02 if side == 0 else 0.98)), 1)]
        bh = sd.rpc("getLatestBlockhash", [{"commitment": "processed"}])["result"]["value"]["blockhash"]
        tx = Transaction.new_signed_with_payer(ixs, pk.pubkey(), [pk], Hash.from_string(bh)); raw = base64.b64encode(bytes(tx)).decode()
        s0 = sd.rpc("getSlot", [{"commitment": "processed"}])["result"]; t0 = time.time()
        r = sd.rpc("sendTransaction", [raw, {"encoding": "base64", "skipPreflight": True, "maxRetries": 5}])
        sig = r.get("result")
        if not sig: failed += 1; continue
        tp = tc = None; slot = None
        while time.time() - t0 < 30 and tc is None:
            v = sd.rpc("getSignatureStatuses", [[sig]])["result"]["value"][0]
            if v:
                if v.get("err"): failed += 1; tp = tc = -1; break
                slot = v["slot"]; tp = tp or time.time() - t0
                if v.get("confirmationStatus") in ("confirmed", "finalized"): tc = time.time() - t0
            time.sleep(0.4)
        if tp is None: lost += 1; continue
        if tp > 0: lat_p.append(tp); slots.append(slot - s0)
        if tc and tc > 0: lat_c.append(tc)
    q = lambda a, p: round(sorted(a)[min(len(a) - 1, int(p * len(a)))], 3) if a else None
    return {"n": n, "landed": len(lat_p), "failed": failed, "never_landed": lost,
            "processed_s": {"p50": q(lat_p, .5), "p95": q(lat_p, .95), "p99": q(lat_p, .99)}, "confirmed_s": {"p50": q(lat_c, .5), "p95": q(lat_c, .95), "p99": q(lat_c, .99)},
            "slots": {"p50": q(slots, .5), "p95": q(slots, .95), "p99": q(slots, .99), "max": max(slots) if slots else None}}
n = int(E("N", "150"))
out = {"market": name, "requote": run("requote", n), "take": run("take", n)}
print(json.dumps(out)); json.dump(out, open(f"/data/et/devnet/latency_{int(time.time())}.json", "w"))
