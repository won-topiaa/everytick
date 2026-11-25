export type ProbeState = "quoted"|"no_route"|"unavailable"|"size_unavailable";
export function classifyProbes(rows:{minute:number;state:ProbeState;impact:number|null}[]) {
  if(rows.some(r=>r.state==="quoted" && r.impact!=null && r.impact>=0.02)) return "impact";
  if(rows.some(r=>r.state==="no_route")) return "no_route";
  if(new Set(rows.filter(r=>r.state==="quoted" && r.impact!=null).map(r=>r.minute)).size===6) return "below";
  return "incomplete";
}
