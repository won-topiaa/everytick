import path from "node:path";
import { mkdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tuneSqlite } from "@/lib/server/sqlite-tuning";
import { ROLE } from "@/lib/server/role";
import { shared } from "@/lib/server/shared";
import { observedIssuerDay, type DayReference } from "../model/references";

const dir=process.env.DATA_DIR || "/opt/everytick-terminal/data";
const file=path.join(dir,"issuer-quote-observations.sqlite");
type QuoteShare={mint:string;symbol:string};
interface State { db?:DatabaseSync; due:number; active:boolean; readAt:number; watched:QuoteShare[]; timer?:ReturnType<typeof setInterval>; refs:Map<string,DayReference> }
const state=()=>shared<State>("issuer-quote-observations",()=>({due:0,active:false,readAt:0,watched:[],refs:new Map()}));
function database(s:State) {
  if(s.db) return s.db;
  const readOnly=ROLE==="web";
  if(!readOnly) mkdirSync(dir,{recursive:true});
  const db=new DatabaseSync(file,{readOnly});
  tuneSqlite(db,{readOnly,cacheKb:8000});
  if(!readOnly) db.exec("CREATE TABLE IF NOT EXISTS quotes (mint TEXT, symbol TEXT, bucket INTEGER, at INTEGER, price REAL, PRIMARY KEY(mint,bucket)) WITHOUT ROWID");
  s.db=db;
  return db;
}
async function sample(shares:QuoteShare[],s:State) {
  const db=database(s);
  db.prepare("DELETE FROM quotes WHERE at < ?").run(Date.now()-26*3600_000);
  const put=db.prepare("INSERT OR REPLACE INTO quotes VALUES(?,?,?,?,?)");
  for (const share of shares) {
    try {
      const url="https://api.xstocks.fi/api/v2/public/assets/"+encodeURIComponent(share.symbol)+"/price-data";
      const response=await fetch(url,{cache:"no-store",signal:AbortSignal.timeout(3000)});
      if (response.status===429) break;
      if (!response.ok) continue;
      const {quote}=await response.json();
      if (typeof quote==="number" && Number.isFinite(quote) && quote>0) {
        const at=Date.now(); put.run(share.mint,share.symbol,Math.floor(at/300_000),at,quote);
      }
    } catch { /* A missing quote contributes no observation. */ }
    await new Promise<void>(resolve=>setTimeout(resolve,500).unref());
  }
}
function collect(s:State) {
  if (!s.watched.length || s.active || Date.now()<s.due) return;
  s.due=Date.now()+5*60_000;
  s.active=true;
  void sample(s.watched,s).catch(()=>{}).finally(()=>{s.active=false;});
}

export function issuerObservations(shares:QuoteShare[]) {
  const s=state(), now=Date.now();
  if (ROLE!=="web") {
    s.watched=shares;
    if (!s.timer && shares.length) s.timer=setInterval(()=>collect(s),60_000).unref();
    collect(s);
  }
  if(now-s.readAt<60_000) return s.refs;
  s.readAt=now;s.refs.clear();
  try {
    const db=database(s);
    // Read the last actual observation and one at or just before its 24h boundary.
    const rows=db.prepare(`SELECT q.mint,q.symbol,q.at,q.price,b.at AS baseAt,b.price AS basePrice
      FROM quotes q JOIN quotes b ON b.mint=q.mint AND b.bucket=(
        SELECT max(bucket) FROM quotes WHERE mint=q.mint AND at<=q.at-86400000 AND at>=q.at-87000000)
      WHERE q.at>=? AND q.bucket=(SELECT max(bucket) FROM quotes WHERE mint=q.mint)`).all(now-900_000);
    for(const row of rows) {
      const ref=observedIssuerDay(String(row.symbol),[{at:Number(row.baseAt),price:Number(row.basePrice)},{at:Number(row.at),price:Number(row.price)}],now);
      if(ref) s.refs.set(String(row.mint),ref);
    }
  } catch { /* The first worker collection creates the store. */ }
  return s.refs;
}
