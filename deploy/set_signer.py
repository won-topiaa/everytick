"""Admin: point a devnet fast book at the price signer key (IX 74). Env: RPC, BOOKS (market:fast,...). Never prints keys."""
import os, sys, json, time, base64, urllib.request, urllib.error
sys.path.insert(0, "/data/et/everytick/sdk/py"); import everytick as et
from solders.keypair import Keypair; from solders.pubkey import Pubkey; from solders.hash import Hash
from solders.message import Message; from solders.transaction import Transaction
RPC = os.environ.get("RPC", "https://api.devnet.solana.com"); PID = Pubkey.from_string("7AY437YN1dupEhyahmKAQ6KTRm4nVx52BdyVzTcJbuRZ")
adm = Keypair.from_bytes(bytes(json.load(open("/data/et/keys/deployer.json")))); sg = Keypair.from_bytes(bytes(json.load(open("/data/et/keys/pxsigner.json")))).pubkey()
def rpc(m, p):
    for i in range(8):
        try: return _rpc(m, p)
        except urllib.error.HTTPError as e:
            if e.code != 429: raise
            time.sleep(2 + 2 * i)
    return _rpc(m, p)
def _rpc(m, p): time.sleep(0.15); return json.load(urllib.request.urlopen(urllib.request.Request(RPC, json.dumps({"jsonrpc":"2.0","id":1,"method":m,"params":p}).encode(), {"content-type":"application/json"}), timeout=20))
books = [x.split(":") for x in os.environ["BOOKS"].split(",")]
for _ in range(5):
    bh = Hash.from_string(rpc("getLatestBlockhash", [{"commitment": "confirmed"}])["result"]["value"]["blockhash"])
    tx = Transaction([adm], Message.new_with_blockhash([et.fast_signer(PID, adm.pubkey(), Pubkey.from_string(m), Pubkey.from_string(f), sg) for m, f in books], adm.pubkey(), bh), bh)
    r = rpc("sendTransaction", [base64.b64encode(bytes(tx)).decode(), {"encoding": "base64", "preflightCommitment": "confirmed"}])
    if "error" in r: print("err", str(r["error"])[:200], flush=True); time.sleep(3); continue
    time.sleep(15); break
for m, f in books:
    b = et.decode_fastbook(base64.b64decode(rpc("getAccountInfo", [f, {"encoding": "base64", "commitment": "confirmed"}])["result"]["value"]["data"][0]))
    print(f[:6], "signer set" if b["px_signer"] == sg else "signer NOT set", flush=True)
