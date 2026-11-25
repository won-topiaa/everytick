import {VERSION} from "../model/decision";
import {decision,SCOPES} from "./decide";
export async function decisionApi(req:Request,wallet:string|null) {
  const q=new URL(req.url).searchParams, scope=q.get("scope");
  const headers={"cache-control":"private, no-store"};
  if(!scope)return Response.json({model:VERSION,scopes:SCOPES}, {headers});
  try{return Response.json(await decision(scope,(q.get("asset") || "").trim(),wallet),{headers});}
  catch(e){return Response.json({error:e instanceof RangeError?"Invalid scope or instrument":"Source unavailable",scope},{headers,status:e instanceof RangeError?400:503});}
}
