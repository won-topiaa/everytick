const scopes=["overview","perps","spot","stocks","preipo","earn","lending","staking","lp","predict","swap","migration","portfolio","news","venues","options","chain","outlook"];
export function decisionCommand(text:string) {
  const m=/^\/scout\s+([a-z]+)(?:\s+([^\r\n]{1,150}))?$/i.exec(text.trim());
  return m && scopes.includes(m[1].toLowerCase()) ? {scope:m[1].toLowerCase(),asset:(m[2]||"").trim()} : null;
}
