import { live, matchSymbol } from "@/features/perps/server/live";
export const dynamic = "force-dynamic";

// The feed replaces the book on each update. Pollers reading the same revision share its serialization.
const snapshots = new WeakMap<object, string>();
export async function GET(req: Request) {
  const hub = live();
  const symbol = matchSymbol(new URL(req.url).searchParams.get("symbol") || "");
  let book = hub.books.get(symbol);
  if (!book && hub.markets.has(symbol)) {
    hub.watchSymbol(symbol);
    await Promise.race([hub.hydrateSoon(symbol, true), new Promise((resolve) => setTimeout(resolve, 900))]);
    book = hub.books.get(symbol);
  }
  const seq = hub.bookSeq.get(symbol) || 0;
  if (!book) return Response.json({ symbol, seq, book: null });
  let body = snapshots.get(book);
  if (body === undefined) {
    body = JSON.stringify({ symbol, seq, book });
    snapshots.set(book, body);
  }
  return new Response(body, { headers: { "content-type": "application/json" } });
}
