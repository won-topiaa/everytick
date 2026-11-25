export const dynamic = "force-dynamic";
function archived() {
  return Response.json({ error: "Scout and personal agents are archived." }, { status: 410, headers: { "cache-control": "no-store" } });
}
export { archived as GET, archived as POST, archived as PUT, archived as DELETE, archived as PATCH };
