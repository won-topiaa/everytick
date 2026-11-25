import {assess, TASKS, type Sample, type Task} from "./decision.ts";

function snapshotNumber(v:unknown) {return typeof v==="number" && Number.isFinite(v)?v:NaN;}
function equal(a:number,b:number) {return a===b || (Number.isNaN(a) && Number.isNaN(b));}
function unchanged(buffer:Float64Array,rows:Sample[]) {
  if(buffer.length!==rows.length*3)return false;
  for(let i=0;i<rows.length;i++){
    const {t,v,range}=rows[i],j=i*3;
    if(!equal(buffer[j],snapshotNumber(t)) || !equal(buffer[j+1],snapshotNumber(v)) || !equal(buffer[j+2],snapshotNumber(range)))return false;
  }
  return true;
}
type Entry={input:Float64Array;at:number;until:number;result:ReturnType<typeof assess>};
export function createAssessmentCache(capacity=24) {
  const entries=new Map<string,Entry>();
  return (task:Task,instrument:string,source:string,rows:Sample[],now:number)=>{
    const key=JSON.stringify([task,instrument,source]),old=entries.get(key);
    if(old && now>=old.at && now<old.until && unchanged(old.input,rows))return old.result;
    const result=assess(task,rows,now);
    if(!rows.length || rows.length>8192 || !result.asOf)return result;
    const step=TASKS[task].step, expiry=result.asOf+step;
    let until=expiry>now?expiry:now+step;
    const input=new Float64Array(rows.length*3);
    for(let i=0;i<rows.length;i++){
      const row=rows[i],j=i*3;
      input[j]=snapshotNumber(row.t);input[j+1]=snapshotNumber(row.v);input[j+2]=snapshotNumber(row.range);
      if(row.t>now && row.t<until)until=row.t;
    }
    entries.delete(key);
    if(entries.size>=capacity)entries.delete(entries.keys().next().value!);
    entries.set(key,{input,at:now,until,result});
    return result;
  };
}
