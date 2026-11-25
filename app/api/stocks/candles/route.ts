import { liveIndexPage } from "@/features/stocks/server/contractHistory";
import { shareHistory } from "@/features/stocks/server/shareHistory";
import { archiveGap, restoreArchive } from "@/features/stocks/model/archiveGap";
import { gapEvidence } from "@/features/stocks/server/equityInspection";
import { archive } from "@/features/stocks/server/equityArchive";
import { savedPage, savedSnapshot } from "@/features/stocks/server/equityCare";
import { cachedJson } from "@/lib/server/memo";

export const dynamic = "force-dynamic";
const frames = new Set([60, 300, 900, 3600, 14400, 86400]);

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const symbol = (q.get("symbol") || "").toUpperCase(), interval = Number(q.get("interval")), before = q.get("before");
  if (!/^[A-Z0-9][A-Z0-9.-]{0,18}$/.test(symbol) || !frames.has(interval) || (before !== null && (!/^\d{1,11}$/.test(before) || +before < 1 || +before > 2**36))) {
    return Response.json({ error: "Invalid stock history request" }, { status: 400, headers: { "cache-control": "no-store" } });
  }
  const feed=q.get("feed");
  if (feed && feed !== "archive" && feed !== "index:"+symbol && feed !== "contract:"+symbol && !/^(?:share|ondo):[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(feed))
    return Response.json({error:"Invalid stock chart source"},{status:400});
  const page = new URLSearchParams({ symbol, interval: String(interval) });
  if (before) page.set("before", before);
  try {
    return await cachedJson("equity-archive:" + (feed ?? "auto") + ":" + page, before ? 60_000 : 5000, async () => {
      const cursor=before ? Number(before) : undefined;
      if (feed==="index:"+symbol) return liveIndexPage(symbol,interval,cursor);
      if (feed && feed!=="archive") {
        const pinned=await shareHistory(symbol,interval,cursor,feed);
        if (!pinned) throw Error("Unknown stock chart source");
        return pinned;
      }
      const started = Date.now();
      const raw = await archive(page,3500).catch(()=>savedSnapshot(symbol,interval,Number(before)));
      if (!raw) {
        if (!feed && !before) {
          const index=await liveIndexPage(symbol,interval).catch(()=>null);
          if (index?.cols.t.length) return index;
        }
        const fallback = !feed && !before ? await shareHistory(symbol,interval) : null;
        if (fallback?.cols.t.length) return fallback;
        throw Error("Archive unavailable");
      }
      const now = Math.floor(Date.now() / 1000);
      const end = Math.min(now, before ? Number(before) : now);
      const native = savedPage(raw, end);
      // Old but nonempty archive pages used to hide a newer index for the same equity.
      // Keep the two instruments independently pageable and the archive accessible.
      if (!feed && !before && native.cols.t.length && end-native.cols.t.at(-1)!>Math.max(1800,2*interval)) {
        const live=await liveIndexPage(symbol,interval).catch(()=>null);
        if (live?.last && live.last>native.cols.t.at(-1)!) return {...live,archiveAvailable:true};
      }
      async function withShareFallback(page: typeof native) {
        if (feed || page.cols.t.length || page.first != null) return page;
        const live=await liveIndexPage(symbol,interval,cursor).catch(()=>null);
        if (live?.cols.t.length) return live;
        return (await shareHistory(symbol,interval,cursor)) ?? page;
      }
      const gap = archiveGap(native, end);
      // Keep the verified native page available within the chart's eight-second request deadline.
      const budget = Math.min(2200, 6500 - (Date.now() - started));
      if (!gap || budget <= 0) return withShareFallback(native);
      const deadline = Date.now()+budget;
      try {
        const fine = await gapEvidence(symbol,gap.step,gap.end,!before && gap.end===Math.floor(end/interval)*interval,(symbol,sec,cursor) => {
          const lower = new URLSearchParams({ symbol, interval: String(sec) });
          if (cursor) lower.set("before",String(cursor));
          return archive(lower,Math.max(1,deadline-Date.now()));
        });
        return withShareFallback(restoreArchive(native,fine,gap.end));
      }
      catch { return withShareFallback(native); }
    }, { "cache-control": "public, max-age=0, s-maxage=2, must-revalidate" });
  }
  catch {
    const saved = (!feed || feed==="archive") && savedSnapshot(symbol,interval,Number(before));
    if (saved) return Response.json(saved, { headers: { "cache-control": "no-store" } });
    return Response.json({ error: "Ticking archive unavailable" }, { status: 503, headers: { "cache-control": "no-store" } });
  }
}
