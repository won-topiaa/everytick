import {allow,clientIp} from "@/lib/server/ratelimit";
import {getOutlook} from "@/features/scout/server/outlook";
export const dynamic="force-dynamic";
export async function GET(req:Request) {
  if(!allow("scout-outlook:"+clientIp(req),1,1,12))return Response.json({error:"Rate limited"},{status:429});
  if (new URL(req.url).searchParams.get("view")==="score") {
    try {const r=await fetch("http://127.0.0.1:3186/score",{cache:"no-store",signal:AbortSignal.timeout(2500)});return Response.json(await r.json(),{status:r.status,headers:{"cache-control":"no-store"}});}
    catch {return Response.json({error:"Forward score unavailable"},{status:503});}
  }
  const asset=(new URL(req.url).searchParams.get("asset")||"SOL").slice(0,32);
  try {return Response.json(await getOutlook(asset),{headers:{"cache-control":"no-store"}});}
  catch(e){return Response.json({error:e instanceof RangeError?"Unsupported market":"Forecast unavailable"},{status:e instanceof RangeError?422:503});}
}
