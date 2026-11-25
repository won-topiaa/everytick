import { alphaConfirm, alphaCookie } from "@/features/points/server/alpha";
import { allow, clientIp } from "@/lib/server/ratelimit";
export const dynamic = "force-dynamic";
/** The link in the mail: takes the seat, remembers the browser, and lands on the page that says where you stand. */
export async function GET(req: Request) {
  const u = new URL(req.url);
  // behind the proxy this server does not know its public name: the browser resolves a path against the link it opened
  const back = (to: string) => new Response(null, { status: 302, headers: { location: to, "cache-control": "no-store" } });
  if (!allow("alphac:" + clientIp(req), 1, 1, 20)) return back("/alpha?e=busy");
  const t = u.searchParams.get("t") || "";
  let done: ReturnType<typeof alphaConfirm> = null;
  try { done = /^[A-Za-z0-9_-]{20,64}$/.test(t) ? alphaConfirm(t) : null; } catch { return back("/alpha?e=busy"); }
  if (!done) return back("/alpha?e=link");
  const to = done.status.state === "tester" && u.searchParams.get("go") === "trade" ? "/trade" : "/alpha";
  return new Response(null, { status: 302, headers: { location: to, "set-cookie": alphaCookie(done.token, done.status.state === "tester"), "cache-control": "no-store" } });
}
