# Token chart candles on a running site: time to the first answer, time until history has settled, empty answers.
#   python3 scripts/audit-token-charts.py
import json, time, urllib.request, sys, concurrent.futures as cf
B="https://everytick.xyz"
def get(u, t=20):
    s=time.time()
    try:
        r=urllib.request.urlopen(urllib.request.Request(B+u, headers={"user-agent":"et-audit"}), timeout=t); body=r.read(); return r.status, time.time()-s, body, dict(r.headers)
    except Exception as e:
        return getattr(e,'code',0), time.time()-s, b'', {}
st,dt,body,_=get("/api/tokens/trending"); tr=json.loads(body)
st,dt,body,_=get("/api/tokens/pulse"); pu=json.loads(body)
def mints(lst,n): return [(x.get('symbol'),x['mint']) for x in (lst or [])[:n]]
sets={'trending':mints(tr.get('trending') or tr.get('items') or [],6),'fresh':mints(pu.get('fresh'),5),'stretch':mints(pu.get('stretch'),4),'migrated':mints(pu.get('migrated'),5)}
sets['majors']=[('SOL','So11111111111111111111111111111111111111112'),('JUP','JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN'),('BONK','DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263'),('WIF','EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm')]
print({k:len(v) for k,v in sets.items()}, 'trending keys', list(tr.keys())[:5])
rows=[]
def one(group,sym,mint,iv):
    t0=time.time(); tries=0; first=None; bars0=None
    while True:
        st,dt,body,h=get(f"/api/tokens/{mint}/candles?interval={iv}"); tries+=1
        try: j=json.loads(body)
        except Exception: j={}
        n=len(j.get('bars') or (j.get('cols') or {}).get('t') or [])
        if first is None: first=dt; bars0=n; st0=st
        if not j.get('loading') or tries>=8 or st!=200: break
        time.sleep(1.2)
    return (group,sym,iv,st0,round(first*1000),bars0,n,tries,round((time.time()-t0)*1000),j.get('complete'),len(body)//1024)
jobs=[]
with cf.ThreadPoolExecutor(3) as ex:
    for g,l in sets.items():
        for sym,mint in l:
            for iv in (60,1,900):
                jobs.append(ex.submit(one,g,sym,mint,iv))
    for f in jobs: rows.append(f.result())
print("group    sym        iv  http first_ms bars_first bars_final tries settle_ms complete KB")
for r in rows: print(f"{r[0]:8} {str(r[1])[:10]:10} {r[2]:4} {r[3]:4} {r[4]:8} {r[5]:10} {r[6]:10} {r[7]:5} {r[8]:9} {str(r[9]):8} {r[10]}")
import statistics
f=[r[4] for r in rows]; s=[r[8] for r in rows]
print('first answer ms: median',statistics.median(f),'p90',sorted(f)[int(len(f)*.9)],'max',max(f)); print('settled ms: median',statistics.median(s),'p90',sorted(s)[int(len(s)*.9)],'max',max(s)); print('empty at first answer:',sum(1 for r in rows if r[5]==0),'of',len(rows),'| empty when settled:',sum(1 for r in rows if r[6]==0))
