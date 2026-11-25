export type ScoredDay={both:number;candidateIssued:number;incumbentIssued:number;gain:number|null};
export function promotionEvidence(days:ScoredDay[]) {
  const paired=days.filter(d=>d.both>0 && Number.isFinite(d.gain));
  const count=paired.reduce((n,d)=>n+d.both,0);
  const coverageDelta=days.reduce((n,d)=>n+d.candidateIssued-d.incumbentIssued,0);
  const mean=paired.length?paired.reduce((s,d)=>s+d.gain!,0)/paired.length:null;
  const variance=mean!=null && paired.length>1?paired.reduce((s,d)=>s+(d.gain!-mean)**2,0)/(paired.length-1):null;
  const lower=mean!=null && variance!=null?mean-2*Math.sqrt(variance/paired.length):null;
  // Group simultaneous market conditions by UTC day; this is a conservative operating
  // rule, not a statistical guarantee for a nonstationary time series.
  const reason=count<120?"collecting_pairs":paired.length<7?"collecting_days":coverageDelta<0?"lower_coverage":
    lower==null || lower<=0.001?"insufficient_gain":"validated";
  return {reason,paired:count,days:paired.length,coverageDelta,meanDailyGain:mean,lowerGain:lower};
}
