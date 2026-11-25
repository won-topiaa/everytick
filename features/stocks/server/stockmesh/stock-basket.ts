// Investment responses are distinct from creator publication signatures.
import type { StrategyPublication } from "./stock-strategy.ts";
const HASH=/^[a-f0-9]{64}$/, KEY=/^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export function basketAmount(value:string,decimals=6):string{
 if(!Number.isInteger(decimals)||decimals<0||decimals>12)bad();
 const n=BigInt(atoms(value)),scale=10n**BigInt(decimals);
 const fraction=(n%scale).toString().padStart(decimals,'0').replace(/0+$/,'');
 return `${(n/scale).toLocaleString('en-US')}${decimals?'.'+fraction.padEnd(decimals===6?2:1,'0'):''}`;
}
function bad():never{throw new Error("Refresh the investment review.");}
function obj(v:unknown):Record<string,unknown>{if(!v||typeof v!=="object"||Array.isArray(v))bad();return v as Record<string,unknown>;}
function str(v:unknown,re:RegExp):string{if(typeof v!=="string"||!re.test(v))bad();return v;}
function int(v:unknown,min=0,max=Number.MAX_SAFE_INTEGER):number{if(!Number.isSafeInteger(v)||Number(v)<min||Number(v)>max)bad();return Number(v);}
function atoms(v:unknown):string{const s=str(v,/^(0|[1-9][0-9]{0,19})$/);if(BigInt(s)>18446744073709551615n)bad();return s;}
// Same largest-remainder/ticker tie-break as StockMesh. Floors alone lose the
// final atoms and previously rejected valid non-round investment budgets.
export function investmentAllocations(p:StrategyPublication,total:string){
 const n=BigInt(atoms(total)),rows=p.document.legs.map(l=>({instrument:l.instrument,weight:l.weightBps}));
 if(p.document.cashWeightBps)rows.push({instrument:'XTXCCASHRESERVE',weight:p.document.cashWeightBps});
 if(n===0n||rows.reduce((s,l)=>s+l.weight,0)!==10000)bad();
 const values=rows.map(l=>n*BigInt(l.weight)/10000n),remainder=n-values.reduce((s,v)=>s+v,0n);
 const ranking=rows.map((l,i)=>({i,name:l.instrument,remainder:n*BigInt(l.weight)%10000n})).sort((a,b)=>a.remainder===b.remainder?(a.name<b.name?-1:a.name>b.name?1:0):a.remainder>b.remainder?-1:1);
 for(let i=0;i<Number(remainder);i++)values[ranking[i].i]++;
 if(values.some(v=>v===0n))bad();
 const cash=p.document.cashWeightBps?values.pop()!:0n;
 return{allocations:p.document.legs.map((l,i)=>({instrument:l.instrument,inputAtoms:values[i].toString()})),cash:cash.toString()};
}
export function investmentRanges(count:number){int(count,2,16);const out:{start:number;end:number}[]=[];let start=0;while(start<count){const left=count-start,n=left===4?2:Math.min(3,left);out.push({start,end:start+n});start+=n;}return out;}
export function parseInvestmentPlan(value:unknown){
 const p=obj(value);if(!Array.isArray(p.allocations)||p.allocations.length<2||p.allocations.length>16)bad();
 const allocations=p.allocations.map(row=>{const a=obj(row),inputAtoms=atoms(a.inputAtoms);if(BigInt(inputAtoms)===0n)bad();return{instrument:str(a.instrument,/^[A-Z][A-Z0-9.]{0,31}$/),inputAtoms};});
 const totalInputAtoms=atoms(p.totalInputAtoms),retainedCashAtoms=atoms(p.retainedCashAtoms);
 if(BigInt(totalInputAtoms)===0n||BigInt(totalInputAtoms)>500000000000n||new Set(allocations.map(a=>a.instrument)).size!==allocations.length||allocations.reduce((n,a)=>n+BigInt(a.inputAtoms),BigInt(retainedCashAtoms))!==BigInt(totalInputAtoms))bad();
 return{id:str(p.id,/^stki_[a-f0-9]{64}$/),nonce:str(p.nonce,/^[a-f0-9]{32}$/),owner:str(p.owner,KEY),strategyId:str(p.strategyId,/^stks_[a-f0-9]{64}$/),versionHash:str(p.versionHash,HASH),totalInputAtoms,retainedCashAtoms,maxSlippageBps:int(p.maxSlippageBps,1,100),allocations};
}
export type InvestmentPlan=ReturnType<typeof parseInvestmentPlan>;
export function investmentRange(plan:InvestmentPlan,index:number,value?:unknown){
 int(index,0,plan.allocations.length-1);
 if(value===undefined||value===null){const r=investmentRanges(plan.allocations.length)[index];if(!r)bad();return r;}
 const v=obj(value),start=int(v.start,0,plan.allocations.length-1),end=int(v.end,start+1,plan.allocations.length);
 if(end-start>3||index>start||index*3<start)bad();return{start,end};
}
export function assertInvestmentPlan(plan:InvestmentPlan,p:StrategyPublication,total:string,owner:string,nonce:string){
 const expected=investmentAllocations(p,total);
 if(plan.owner!==owner||plan.strategyId!==p.strategyId||plan.versionHash!==p.versionHash||plan.totalInputAtoms!==total||plan.nonce!==nonce||plan.maxSlippageBps!==20
  ||JSON.stringify(plan.allocations)!==JSON.stringify(expected.allocations)||plan.retainedCashAtoms!==expected.cash)bad();
}
export function parseInvestmentStatus(value:unknown){
 const v=obj(value);if(v.schema!=='xtxc.strategy-investment/v1'||!['READY','PENDING','COMPLETE'].includes(String(v.state))||!Array.isArray(v.orders)||v.orders.length>4096)bad();
 const plan=parseInvestmentPlan(v.plan),nextIndex=int(v.nextIndex,0,plan.allocations.length),completedInputAtoms=atoms(v.completedInputAtoms);
 const ids=new Set<string>(),active=new Map<number,{phase:string;range:{start:number;end:number}}>();
 const orders=v.orders.map(row=>{const o=obj(row),preparedId=str(o.preparedId,/^stkp_[a-f0-9]{32}$/),index=int(o.index,0,plan.allocations.length-1),phase=str(o.phase,/^(PREPARED|SUBMITTED|UNKNOWN|FINALIZED|FAILED|RECONCILED)$/),range=investmentRange(plan,index,o.stockRange);
  if(ids.has(preparedId)||phase!=='FAILED'&&active.has(index))bad();ids.add(preparedId);if(phase!=='FAILED')active.set(index,{phase,range});
  return{preparedId,quoteId:str(o.quoteId,/^stkq_[a-f0-9]{32}$/),index,phase,...(o.stockRange==null?{}:{stockRange:range})};});
 let start=0,step=0,pending=false;
 for(const [i,row] of [...active].sort((a,b)=>a[0]-b[0])){
  if(pending||i!==step||row.range.start!==start)bad();
  if(row.phase==='RECONCILED'){start=row.range.end;step++;}else pending=true;
 }
 const state=pending?'PENDING':start===plan.allocations.length?'COMPLETE':'READY';
 if(v.state!==state||nextIndex!==step||BigInt(completedInputAtoms)!==plan.allocations.slice(0,start).reduce((n,a)=>n+BigInt(a.inputAtoms),0n)
  ||v.nextStockIndex!==undefined&&int(v.nextStockIndex,0,plan.allocations.length)!==start)bad();
 return{schema:'xtxc.strategy-investment/v1' as const,plan,state,nextIndex,completedInputAtoms,orders,...(v.nextStockIndex===undefined?{}:{nextStockIndex:start})};
}
export type InvestmentStatus=ReturnType<typeof parseInvestmentStatus>;
export function basketStocks(value:unknown){
 if(!Array.isArray(value)||value.length<1||value.length>3)bad();
 const names=new Set<string>(),mints=new Set<string>();
 return value.map(row=>{const v=obj(row),instrument=str(v.instrument,/^[A-Z][A-Z0-9.]{0,31}$/),inputAtoms=atoms(v.inputAtoms),actualExposureQ32=atoms(v.actualExposureQ32);
  if(names.has(instrument)||BigInt(inputAtoms)===0n||BigInt(actualExposureQ32)===0n||!Array.isArray(v.products)||v.products.length<1||v.products.length>4)bad();names.add(instrument);
  const products=v.products.map(row=>{const p=obj(row),mint=str(p.mint,KEY),rawAtoms=atoms(p.rawAtoms),exposureQ32=atoms(p.exposureQ32);
   if(mints.has(mint)||(BigInt(rawAtoms)===0n)!==(BigInt(exposureQ32)===0n))bad();mints.add(mint);return{mint,rawAtoms,exposureQ32};});
  if(products.reduce((n,p)=>n+BigInt(p.exposureQ32),0n)!==BigInt(actualExposureQ32))bad();return{instrument,inputAtoms,actualExposureQ32,products};
 });
}
export function parseBasketPrepared(value:unknown){
 const v=obj(value),e=obj(v.execution);
 if(v.schema!=="xtxc.strategy-prepared/v1"||e.schema!=="skew.stockmesh.prepared-basket/v1"||typeof v.submitAllowed!=="boolean"
  ||e.requiresOwnerSignatures!==true||e.submitted!==false)bad();
 const owner=str(v.owner,KEY),versionHash=str(v.versionHash,HASH),inputAtoms=atoms(v.inputAtoms),stocks=basketStocks(e.stocks);
 const spent=BigInt(typeof e.inputAtoms==='number'?int(e.inputAtoms,1):atoms(e.inputAtoms)),cash=BigInt(typeof e.retainedCashAtoms==='number'?int(e.retainedCashAtoms):atoms(e.retainedCashAtoms));
 if(spent===0n)bad();
 const investment=v.investment===undefined||v.investment===null?null:(()=>{const t=obj(v.investment),plan=parseInvestmentPlan(t.plan),index=int(t.index,0,plan.allocations.length-1),range=investmentRange(plan,index,t.stockRange);return{plan,index,...(t.stockRange==null?{}:{stockRange:range})};})();
 if(e.owner!==owner||e.strategyVersion!==versionHash||(!investment&&spent+cash!==BigInt(inputAtoms))||stocks.reduce((n,s)=>n+BigInt(s.inputAtoms),0n)!==spent)bad();
 if(investment){const {plan,index}=investment,r=investmentRange(plan,index,investment.stockRange),allocation=plan.allocations.slice(r.start,r.end);
  if(plan.owner!==owner||plan.versionHash!==versionHash||plan.strategyId!==v.strategyId||plan.totalInputAtoms!==inputAtoms||cash!==0n||JSON.stringify(stocks.map(s=>({instrument:s.instrument,inputAtoms:s.inputAtoms})))!==JSON.stringify(allocation))bad();}
 const ownerSequence=atoms(e.ownerSequence),nextOwnerSequence=atoms(e.nextOwnerSequence);
 if(BigInt(nextOwnerSequence)!==BigInt(ownerSequence)+BigInt(stocks.length))bad();
 const expiresAt=str(v.expiresAt,/^\d{4}-\d{2}-\d{2}T/);if(!Number.isFinite(Date.parse(expiresAt)))bad();
 const transactionBase64=str(v.transactionBase64,/^[A-Za-z0-9+/]+={0,2}$/);
 // Canonical, unsigned single-wallet wire. Signature authority is granted
 // only by Wallet Standard after the user reviews this exact message.
 const raw=Uint8Array.from(atob(transactionBase64),c=>c.charCodeAt(0));
 if(raw.length<100||raw.length>1232||raw[0]!==1||raw.slice(1,65).some(b=>b!==0)||btoa(String.fromCharCode(...raw))!==transactionBase64)bad();
 const height=atoms(v.lastValidBlockHeight);if(BigInt(height)===0n)bad();
 return{schema:"xtxc.strategy-prepared/v1" as const,quoteId:str(v.quoteId,/^stkq_[a-f0-9]{32}$/),preparedId:str(v.preparedId,/^stkp_[a-f0-9]{32}$/),
  owner,strategyId:str(v.strategyId,/^stks_[a-f0-9]{64}$/),versionHash,inputAtoms,expiresAt,transactionBase64,lastValidBlockHeight:height,submitAllowed:v.submitAllowed,investment,
  execution:{schema:'skew.stockmesh.prepared-basket/v1' as const,owner,strategyVersion:versionHash,requiresOwnerSignatures:true,submitted:false,
   catalogRevision:str(e.catalogRevision,HASH),messageHash:str(e.messageHash,HASH),stocks,inputAtoms:spent.toString(),retainedCashAtoms:cash.toString(),
   simulationCU:int(e.simulationCU,1,1400000),feeLamports:atoms(e.feeLamports),rentLamports:atoms(e.rentLamports),stateSlot:int(e.stateSlot,1),ownerSequence,nextOwnerSequence}};
}
export type BasketPrepared=ReturnType<typeof parseBasketPrepared>;
export function assertBasketComposition(v:BasketPrepared,p:StrategyPublication,total:string,owner:string,catalog:string){
 if(v.owner!==owner||v.strategyId!==p.strategyId||v.versionHash!==p.versionHash||v.inputAtoms!==total||v.execution.catalogRevision!==catalog
  ||(!v.investment&&v.execution.stocks.length!==p.document.legs.length))bad();
 const whole=investmentAllocations(p,total);
 if(v.investment){const {plan}=v.investment;assertInvestmentPlan(plan,p,total,owner,plan.nonce);return;}
 if(JSON.stringify(v.execution.stocks.map(s=>({instrument:s.instrument,inputAtoms:s.inputAtoms})))!==JSON.stringify(whole.allocations)||v.execution.retainedCashAtoms!==whole.cash)bad();
}
export function parseBasketReceipt(value:unknown){
 const v=obj(value),stocks=basketStocks(v.stocks),inputAtoms=atoms(v.inputAtoms);
 if(v.schema!=="skew.stockmesh.basket-receipt/v1"||v.verification!=="finalized_exact_wire_balances_and_each_sbf_stock_return"
  ||stocks.reduce((n,s)=>n+BigInt(s.inputAtoms),0n)!==BigInt(inputAtoms))bad();
 return{schema:v.schema,signature:str(v.signature,/^[1-9A-HJ-NP-Za-km-z]{80,90}$/),owner:str(v.owner,KEY),strategyVersion:str(v.strategyVersion,HASH),inputAtoms,
  retainedCashAtoms:atoms(v.retainedCashAtoms),stocks,computeUnits:int(v.computeUnits,1,1400000),feeLamports:atoms(v.feeLamports),rentLamports:atoms(v.rentLamports),slot:int(v.slot,1),verification:v.verification};
}
