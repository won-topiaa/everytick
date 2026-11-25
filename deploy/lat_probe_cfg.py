"""Config for sidecar lat_probe: the probe's own user and slab (deploy/latency.py creates them), one market's accounts, its
approved makers' slabs and current mark. Env as setup_devnet.py plus MARKET, OUT. Never prints keys."""
import os, sys, json
sys.path.insert(0, "/data/et/everytick/sdk/py"); import everytick as et
sys.path.insert(0, "/data/et/everytick/deploy"); import setup_devnet as sd
E = os.environ.get; st = sd.st; name = E("MARKET", "BTC"); A = st["markets"][name]["accounts"]; P = sd.Pubkey.from_string
m = et.decode_market(sd.acct(P(A["market"]))); f = et.decode_fastbook(sd.acct(P(A["fast"])))
cfg = dict(program=str(sd.PID), market=A["market"], agg=A["agg"], fast=A["fast"], slabs=[str(x["slab"]) for x in f["makers"]],
           user=st["probe"]["user"], slab=st["probe"]["slab"], idx=st["markets"][name]["idx"], px=m["mark_px"] or m["oracle_px"],
           key=E("PROBE_KEY"), rpc=E("RPC"), ws=E("WS", "wss://api.devnet.solana.com"))
json.dump(cfg, open(E("OUT"), "w"), indent=1); print({k: v for k, v in cfg.items() if k != "key"})
