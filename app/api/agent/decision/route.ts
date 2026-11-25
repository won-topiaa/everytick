import {allow,clientIp} from "@/lib/server/ratelimit";
import {decisionApi} from "@/features/scout/server/decisionApi";
export const dynamic="force-dynamic";
export async function GET(req:Request){
  if(!allow("scout-decision:"+clientIp(req),1,1,12))return Response.json({error:"Rate limited"},{status:429});
  return decisionApi(req,null);
}
