import type { LendBook } from "../../earn/model/lend.ts";
import type { LpPool } from "../../earn/model/lpyields.ts";
import type { Task } from "./decision.ts";
export interface RateRow { scope: Task; id:string; symbol:string; source:string; rate:number|null; unit:"fraction"|"percent"; facts:Record<string,string|number|boolean|null>; observed:boolean }
export function rateRows(b:LendBook):RateRow[] {
  const out:RateRow[]=[];
  const add=(scope:Task,id:string,symbol:string,source:string,rate:number|null,facts:RateRow["facts"],observed=true) => {
    out.push({scope,id,symbol,source,rate:rate!=null && Number.isFinite(rate)?rate:null,unit:"fraction",facts,observed});
  };
  for(const r of b.reserves || []) {
    const f={market:r.market,mint:r.mint,maxLtv:r.maxLtv,suppliedUsd:r.suppliedUsd,borrowedUsd:r.borrowedUsd};
    add("earn",r.id,r.symbol,"Kamino reserve",r.supplyApy,f);
    add("lending",r.id,r.symbol,"Kamino reserve",r.borrowApy,f);
  }
  for(const r of b.vaults || []) add("earn",r.id,r.symbol,"Kamino vault",r.apy,{name:r.name,tvlUsd:r.tvlUsd,mint:r.mint});
  for(const r of b.jup || []) add("earn",r.id,r.symbol,"Jupiter Lend",r.apy,{supplyApy:r.supplyApy,rewardsApy:r.rewardsApy,tvlUsd:r.tvlUsd,mint:r.mint});
  for(const r of b.jvaults || []) add("earn",r.id,r.symbol,"Jupiter curated vault",r.apy,{name:r.name,measured:r.measured,withdrawal:r.withdrawal,delaySecs:r.delaySecs,mint:r.mint},r.measured);
  for(const r of b.stake || []) add("staking",r.id,r.symbol,"Solana stake pool",r.apy,{name:r.name,tvlUsd:r.tvlUsd,mint:r.mint});
  for(const r of b.hylo || []) add("earn",r.id,r.symbol,"Hylo",r.apy,{role:r.role,paused:r.paused,price:r.price,leverage:r.leverage,cost:r.cost,mint:r.mint},!r.paused);
  return out;
}
export function poolRows(rows:LpPool[]):RateRow[] {
  return rows.map(r=>({scope:"lp",id:r.id,symbol:r.pair,source:r.venue,rate:r.apy,unit:"percent",observed:true,
    facts:{tvlUsd:r.tvl,baseApyPct:r.base,rewardApyPct:r.reward,mean30dPct:r.mean30,impermanentLossRisk:r.il}}));
}
