"""Grow every fast book and slab of the devnet program to the current size (IX 73), paying the extra rent from the deployer.
Never prints keys."""
import json, base64, struct, time, urllib.request, urllib.error, sys, os
from solders.keypair import Keypair; from solders.pubkey import Pubkey; from solders.hash import Hash
from solders.message import Message; from solders.transaction import Transaction; from solders.instruction import Instruction, AccountMeta
from solders.system_program import transfer, TransferParams
U = os.environ.get("RPC", "https://api.devnet.solana.com"); PID = Pubkey.from_string("7AY437YN1dupEhyahmKAQ6KTRm4nVx52BdyVzTcJbuRZ")
kp = Keypair.from_bytes(bytes(json.load(open("/data/et/keys/deployer.json"))))
def rpc(m, p):
    for i in range(8):
        try: return _rpc(m, p)
        except urllib.error.HTTPError as e:
            if e.code != 429: raise
            time.sleep(2 + 2 * i)
    return _rpc(m, p)
def _rpc(m, p): time.sleep(0.15); return json.load(urllib.request.urlopen(urllib.request.Request(U, json.dumps({"jsonrpc":"2.0","id":1,"method":m,"params":p}).encode(), {"content-type":"application/json"}), timeout=60))
WANT = {bytes.fromhex("0153414650524550"): 2192, bytes.fromhex("01424c5350524550"): 36960}  # FAST, SLAB discriminators (LE)
accs = rpc("getProgramAccounts", [str(PID), {"encoding": "base64", "dataSlice": {"offset": 0, "length": 8}, "commitment": "confirmed"}])["result"]
todo = []
for a in accs:
    d = base64.b64decode(a["account"]["data"][0]); want = WANT.get(d)
    if not want: continue
    info = rpc("getAccountInfo", [a["pubkey"], {"encoding": "base64", "dataSlice": {"offset": 0, "length": 0}}])["result"]["value"]
    size = info["space"]; lam = info["lamports"]
    if size >= want: continue
    need = rpc("getMinimumBalanceForRentExemption", [want])["result"] - lam
    todo.append((a["pubkey"], size, want, max(0, need)))
print("to grow", len(todo), "fast", sum(1 for t in todo if t[2] == 2192), "slab", sum(1 for t in todo if t[2] == 36960), "rent SOL", sum(t[3] for t in todo) / 1e9, flush=True)
if "--go" not in sys.argv: sys.exit()
bh = Hash.from_string(rpc("getLatestBlockhash", [{"commitment": "confirmed"}])["result"]["value"]["blockhash"])
sigs = []
for i in range(0, len(todo), 6):
    ixs = []
    for k, size, want, need in todo[i:i + 6]:
        pk = Pubkey.from_string(k)
        if need: ixs.append(transfer(TransferParams(from_pubkey=kp.pubkey(), to_pubkey=pk, lamports=need)))
        ixs.append(Instruction(PID, bytes([73]), [AccountMeta(pk, False, True)]))
    tx = Transaction([kp], Message.new_with_blockhash(ixs, kp.pubkey(), bh), bh)
    r = rpc("sendTransaction", [base64.b64encode(bytes(tx)).decode(), {"encoding": "base64", "preflightCommitment": "confirmed"}])
    if "error" in r: print("err", str(r["error"])[:300], flush=True)
    else: sigs.append(r["result"])
time.sleep(15)
st = rpc("getSignatureStatuses", [sigs])["result"]["value"]
print("txs", len(sigs), "ok", sum(1 for s in st if s and s["err"] is None), "failed", sum(1 for s in st if s and s["err"]), "unseen", sum(1 for s in st if not s), flush=True)
