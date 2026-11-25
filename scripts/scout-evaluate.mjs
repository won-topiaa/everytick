// node --experimental-strip-types scripts/scout-evaluate.mjs TASK INPUT.json [AS_OF_UNIX_SECONDS]
// Input: Everytick candle columns, Kamino reserve history, DefiLlama pool history, or [{t,v}] in native task units.
import {readFileSync} from "node:fs";
import {assess,closedPrices,TASKS} from "../features/scout/model/decision.ts";
const [task,file,cut]=process.argv.slice(2);
if(!Object.hasOwn(TASKS,task)||!file)throw Error("Expected task, history file and optional as-of Unix seconds");
const data=JSON.parse(readFileSync(file,"utf8"));
let series;
if(data.cols){
  if(data.interval!==TASKS[task].step)throw Error("Candle interval must match the task");
  series=closedPrices(data.cols,data.interval,Number(cut)||Math.floor(Date.now()/1000));
} else if(data.history)series=data.history.map(h=>({t:Date.parse(h.timestamp)/1000,v:h.metrics[task==="lending"?"borrowInterestAPY":"supplyInterestAPY"]}));
else if(data.data)series=data.data.map(h=>({t:Math.floor(Date.parse(h.timestamp)/1000),v:h.apy}));
else series=data;
const asOf=Number(cut)||Math.floor(Date.now()/1000);
const m=assess(task,series,asOf);
const timings=[];
for(let i=0;i<45;i++){
  const from=performance.now();assess(task,series,asOf);
  if(i>=5)timings.push(performance.now()-from);
}
timings.sort((a,b)=>a-b);
console.log(JSON.stringify({asOf,scope:task,...m,localCpuMs:{runs:timings.length,p50:timings[19],p95:timings[37]}},null,2));
