import { parseInput } from "@/features/similarity/model";
import { SearchError, similarity } from "@/features/similarity/service";
import { allow,clientIp } from "@/lib/server/ratelimit";
export const dynamic="force-dynamic";
export async function POST(req:Request){
  if(!allow("similarity:"+clientIp(req),1,2,12))return Response.json({error:"Too many searches. Try again shortly."},{status:429});
  let input,snapshot;
  try{
    const raw=await req.json();
    input=parseInput(raw);snapshot=raw.snapshot;
    if(snapshot!==undefined && (typeof snapshot!=="string" || !/^[a-f0-9]{24}$/.test(snapshot)))throw Error("Invalid snapshot.");
  }catch(e){return Response.json({error:e instanceof Error?e.message:"Invalid parameters."},{status:400});}
  try{return Response.json(await similarity(input,snapshot),{headers:{"cache-control":"no-store"}});}
  catch(e){return Response.json({error:e instanceof SearchError?e.message:"The candle feed is unavailable. Try again shortly."},{status:e instanceof SearchError?e.status:503});}
}
