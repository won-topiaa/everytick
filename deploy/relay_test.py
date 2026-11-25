"""Send N 1-lamport self-transfers through a sendTransaction endpoint and time send -> processed. Env: SEND, READ, N. Never prints keys."""
import os, json, time, base64, urllib.request
from solders.keypair import Keypair; from solders.hash import Hash; from solders.message import Message; from solders.transaction import Transaction
from solders.system_program import transfer, TransferParams
from solders.compute_budget import set_compute_unit_price
kp = Keypair.from_bytes(bytes(json.load(open("/data/et/keys/probe.json"))))
def rpc(u, m, p): return json.load(urllib.request.urlopen(urllib.request.Request(u, json.dumps({"jsonrpc":"2.0","id":1,"method":m,"params":p}).encode(), {"content-type":"application/json"}), timeout=25))
SEND, READ, N = os.environ["SEND"], os.environ["READ"], int(os.environ.get("N", "5"))
out = []
for i in range(N):
    bh = Hash.from_string(rpc(READ, "getLatestBlockhash", [{"commitment": "confirmed"}])["result"]["value"]["blockhash"])
    tx = Transaction([kp], Message.new_with_blockhash([set_compute_unit_price(1000 + i), transfer(TransferParams(from_pubkey=kp.pubkey(), to_pubkey=kp.pubkey(), lamports=1))], kp.pubkey(), bh), bh)
    t0 = time.time(); r = rpc(SEND, "sendTransaction", [base64.b64encode(bytes(tx)).decode(), {"encoding": "base64", "skipPreflight": True}]); sig = r.get("result")
    got = None
    while time.time() - t0 < 12 and sig:
        try: v = rpc(READ, "getSignatureStatuses", [[sig]])["result"]["value"][0]
        except Exception: v = None
        if v: got = round(time.time() - t0, 2); break
        time.sleep(0.25)
    out.append(got); print(i, "landed" if got else "LOST", got, str(r.get("error", ""))[:80], flush=True); time.sleep(1)
print("summary", out)
