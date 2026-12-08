import { live, matchSymbol } from "@/features/perps/server/live";
import { basketBySymbol, composeBasketBook } from "@/features/perps/model/baskets";
export const dynamic = "force-dynamic";

// The feed replaces the book on each update. Pollers reading the same revision share its serialization.
const snapshots = new WeakMap<object, string>();
export async function GET(req: Request) {
  const hub = live();
  const symbol = matchSymbol(new URL(req.url).searchParams.get("symbol") || "");
  const bDef = basketBySymbol(symbol);
  if (bDef) {
    await Promise.all(
      bDef.legs.map(async (leg) => {
        if (!hub.books.has(leg.symbol) && hub.markets.has(leg.symbol)) {
          hub.watchSymbol(leg.symbol);
          await Promise.race([hub.hydrateSoon(leg.symbol, true), new Promise((resolve) => setTimeout(resolve, 900))]);
        }
      }),
    );
    const book = composeBasketBook(bDef, hub.markets, hub.books);
    return Response.json({ symbol, seq: Date.now(), book });
  }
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
