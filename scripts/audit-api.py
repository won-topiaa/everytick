# Release gate: detail + 1m candles for ~70 live tokens. `python3 scripts/audit-api.py`
import json, time, urllib.request, sys, concurrent.futures as cf
B="https://everytick.xyz"
def get(path, t=20):
    s=time.time()
    try:
        r=urllib.request.urlopen(urllib.request.Request(B+path, headers={"user-agent":"Mozilla/5.0 audit"}), timeout=t)
        b=r.read(); return r.status, time.time()-s, b
    except urllib.error.HTTPError as e:
        return e.code, time.time()-s, e.read()[:200]
    except Exception as e:
        return 0, time.time()-s, str(e)[:100].encode()
st,dt,b=get("/api/tokens/pulse"); j=json.loads(b)
print("pulse",st,round(dt,2),"err",j.get("error"),{k:len(j.get(k,[])) for k in ("fresh","stretch","migrated")})
mints=[]
for k in ("fresh","stretch","migrated"):
    for t in j.get(k,[])[:14]: mints.append((k,t["mint"],t.get("symbol")))
for tab in ("trending","traded","verified"):
    st,dt,b=get("/api/tokens/trending?list="+tab)
    try:
        jj=json.loads(b); items=jj.get("items") or jj.get(tab) or []
        print(tab,st,round(dt,2),len(items))
        for t in items[:10]: mints.append((tab,t["mint"],t.get("symbol")))
    except Exception as e: print(tab,st,b[:120])
print("mints",len(mints))
res=[]
def one(m):
    k,mint,sym=m
    a=get("/api/tokens/"+mint)
    c=get("/api/tokens/"+mint+"/candles?interval=60")
    return k,mint,sym,a,c
with cf.ThreadPoolExecutor(2) as ex:
    for k,mint,sym,a,c in ex.map(one,mints):
        info=""
        try:
            cj=json.loads(c[2]); bars=cj.get("candles") or []
            if not bars and cj.get("cols"): bars=list(zip(cj["cols"]["t"],cj["cols"]["o"],cj["cols"]["c"],cj["cols"]["v"]))
            n=len(bars)
            if n:
                ts=[x["time"] if isinstance(x,dict) else x[0] for x in bars]
                span=ts[-1]-ts[0]; exp=span/60+1
                flat=sum(1 for x in bars if (x["open"]==x["close"] and x["high"]==x["low"]) if isinstance(x,dict)) if isinstance(bars[0],dict) else 0
                info=f"bars={n} span={span//60}m fill={n/exp:.2f} flat={flat} age={int(time.time()-ts[-1])}s src={cj.get('source')}"
            else: info="bars=0 "+str({kk:vv for kk,vv in cj.items() if kk not in('candles','cols')})[:120]
        except Exception as e: info="ERR "+c[2][:80].decode(errors='ignore')
        res.append((k,sym,a[0],round(a[1],2),c[0],round(c[1],2),info))
        print(k.ljust(9),str(sym)[:10].ljust(10),"detail",a[0],f"{a[1]:.2f}s","candles",c[0],f"{c[1]:.2f}s",info)
bad=[r for r in res if r[2]!=200]
print("detail non-200:",len(bad),"/",len(res), "slow>1.5s:",sum(1 for r in res if r[3]>1.5))
print("candles non-200:",sum(1 for r in res if r[4]!=200),"slow>2s:",sum(1 for r in res if r[5]>2))
