import type { EquityPage } from "../model/archiveGap.ts";
import https from "node:https";
import { isIPv4 } from "node:net";

export function decodeArchivePage(page: EquityPage, query: URLSearchParams): EquityPage {
  const c = page?.cols, sec = Number(query.get("interval")), before = Number(query.get("before"));
  if (page?.series !== "eq:US:"+query.get("symbol") || page.interval !== sec ||
      page.source !== "Ticking equity composite" || !Array.isArray(c?.t) || c.t.length>600 ||
      ![c.o,c.h,c.l,c.c,c.v,c.n].every(col => Array.isArray(col) && col.length===c.t.length) ||
      !c.t.every((t,i) => Number.isSafeInteger(t) && t>0 && t%sec===0 && (!i || t>c.t[i-1]) && (!before || t<before)))
    throw new Error("Unexpected archive identity or cursor");
  const valid = c.t.map((_,i) => [c.o[i],c.h[i],c.l[i],c.c[i],c.v[i]].every(Number.isFinite) && c.l[i]>0 &&
    c.l[i]<=Math.min(c.o[i],c.c[i]) && Math.max(c.o[i],c.c[i])<=c.h[i] &&
    c.v[i]>=0 && Number.isSafeInteger(c.n[i]) && c.n[i]>=0);
  if (valid.every(Boolean)) return page;
  const cols = {...c};
  for (const k of ["t","o","h","l","c","v","n"] as const) cols[k] = c[k].filter((_,i) => valid[i]);
  return {...page,cols};
}

// Ticking's archive EC2 uses an Elastic IP and the api.ticking.dev certificate.
// Public DNS also serves a separate live-only API. Preserve SNI and certificate validation.
export function archive(page: URLSearchParams, timeoutMs = 8000): Promise<EquityPage> {
  const ip = process.env.TICKING_EQUITY_ARCHIVE_IP || "34.202.175.59";
  if (!isIPv4(ip)) throw new Error("Invalid Ticking archive address");
  return new Promise((resolve, reject) => {
    const req = https.get({ hostname: ip, servername: "api.ticking.dev", headers: { host: "api.ticking.dev" },
      path: "/api/public/everytick/stock-candles?" + page, signal: AbortSignal.timeout(timeoutMs) }, res => {
      if (res.statusCode !== 200) { res.resume(); reject(new Error("Archive unavailable")); return; }
      let body = "";
      res.setEncoding("utf8");
      res.on("data", chunk => { body += chunk; if (body.length > 256_000) req.destroy(new Error("Oversized archive page")); });
      res.on("error", reject);
      res.on("end", () => {
        try {
          const j = JSON.parse(body);
          resolve(decodeArchivePage(j,page));
        } catch (error) { reject(error); }
      });
    });
    req.on("error", reject);
  });
}

