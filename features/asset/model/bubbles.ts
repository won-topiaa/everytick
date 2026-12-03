/**
 * Our bubble map (tested): the largest holders of a token as bubbles, joined where the chain says they belong
 * together — the same wallet paid for both (their first SOL came from one funder), or one sent the token or SOL to the
 * other. Joined holders form a cluster; what a cluster holds together is the number that matters ("12% of the
 * supply sits in 6 wallets one funder paid for"). Read by features/asset/server/bubbles.ts; drawn by
 * features/asset/BubbleMap.tsx with `layout` below.
 */
export interface BNode { address: string; share: number; kind: string; label: string | null; funder: string | null; cluster: number }
export interface BLink { a: string; b: string; kind: "funder" | "token" | "sol" }
export interface BCluster { id: number; size: number; share: number; funder: string | null; members: string[] }
export interface BubbleMap { mint: string; nodes: BNode[]; links: BLink[]; clusters: BCluster[]; at: number; read: number; summary: string; enriching?: boolean }

/** Holders joined by shared funders and direct transfers; pools, exchanges and locks never join a cluster. */
export function cluster(nodes: Omit<BNode, "cluster">[], given: BLink[]): { nodes: BNode[]; links: BLink[]; clusters: BCluster[] } {
  const links = [...given];
  const idx = new Map(nodes.map((n, i) => [n.address, i]));
  const parent = nodes.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const join = (a: number, b: number) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[rb] = ra; };
  const joinable = (n: Omit<BNode, "cluster">) => n.kind === "wallet" || n.kind === "named";
  for (const l of links) {
    const a = idx.get(l.a), b = idx.get(l.b);
    if (a == null || b == null || !joinable(nodes[a]) || !joinable(nodes[b])) continue;
    join(a, b);
  }
  // a funder shared by two or more holders joins them (the funder itself need not hold)
  const byFunder = new Map<string, number[]>();
  nodes.forEach((n, i) => { if (n.funder && joinable(n)) byFunder.set(n.funder, [...(byFunder.get(n.funder) || []), i]); });
  // drawn as lines from the first of them, so the map shows the tie and the layout pulls them together
  for (const list of byFunder.values()) for (let k = 1; k < list.length; k++) { join(list[0], list[k]); links.push({ a: nodes[list[0]].address, b: nodes[list[k]].address, kind: "funder" }); }
  const groups = new Map<number, number[]>();
  nodes.forEach((_, i) => groups.set(find(i), [...(groups.get(find(i)) || []), i]));
  const clusters: BCluster[] = [];
  const of = new Map<number, number>();
  [...groups.values()].filter((g) => g.length > 1).sort((x, y) => sum(y, nodes) - sum(x, nodes)).forEach((g, k) => {
    const funders = g.map((i) => nodes[i].funder).filter(Boolean) as string[];
    const top = mode(funders);
    clusters.push({ id: k + 1, size: g.length, share: sum(g, nodes), funder: top && funders.filter((f) => f === top).length > 1 ? top : null, members: g.map((i) => nodes[i].address) });
    g.forEach((i) => of.set(i, k + 1));
  });
  return { nodes: nodes.map((n, i) => ({ ...n, cluster: of.get(i) ?? 0 })), links, clusters };
}
const sum = (g: number[], nodes: { share: number }[]) => g.reduce((s, i) => s + nodes[i].share, 0);
function mode(xs: string[]): string | null { const c = new Map<string, number>(); let best: string | null = null, n = 0; for (const x of xs) { const k = (c.get(x) || 0) + 1; c.set(x, k); if (k > n) { n = k; best = x; } } return best; }

/** The sentence under the map. */
export function summarize(clusters: BCluster[], read: number): string {
  if (!clusters.length) return `None of the ${read} largest holders are tied together by a funder or a transfer.`;
  const total = clusters.reduce((s, c) => s + c.share, 0), big = clusters[0];
  const pct = (x: number) => (x * 100 >= 10 ? (x * 100).toFixed(0) : (x * 100).toFixed(1)) + "%";
  return `${pct(total)} of the supply sits in ${clusters.length} cluster${clusters.length > 1 ? "s" : ""} of connected wallets. The largest: ${big.size} wallets holding ${pct(big.share)}${big.funder ? ", paid for by one funder" : ""}.`;
}

/**
 * Where to draw each bubble: radius by share, clusters pulled together, everything pushed apart, a few hundred
 * steps from a fixed start, so the same map always draws the same way.
 */
export function layout(nodes: BNode[], links: BLink[], w: number, h: number, pad = 0): { x: number; y: number; r: number }[] {
  // radii by share, scaled so the bubbles fill about 40% of the frame however the shares fall
  const raw = nodes.map((n) => Math.sqrt(Math.max(n.share, 1e-9)));
  const area = raw.reduce((s, x) => s + Math.PI * x * x, 0) || 1;
  const k0 = Math.sqrt((0.4 * w * h) / area);
  const r = raw.map((x) => Math.min(Math.min(w, h) * 0.3 - pad, Math.max(4, x * k0)));
  const p = nodes.map((_, i) => { const a = i * 2.399963, d = 18 * Math.sqrt(i + 1); return { x: w / 2 + Math.cos(a) * d, y: h / 2 + Math.sin(a) * d }; });
  const idx = new Map(nodes.map((n, i) => [n.address, i]));
  const pairs = links.map((l) => [idx.get(l.a), idx.get(l.b)]).filter((x): x is [number, number] => x[0] != null && x[1] != null);
  for (let it = 0; it < 300; it++) {
    const k = 1 - it / 300;
    for (const [i, j] of pairs) { const dx = p[j].x - p[i].x, dy = p[j].y - p[i].y, d = Math.hypot(dx, dy) || 0.01, want = r[i] + r[j] + 6; const pull = ((d - want) / d) * 0.2 * k; p[i].x += dx * pull; p[i].y += dy * pull; p[j].x -= dx * pull; p[j].y -= dy * pull; }
    for (let i = 0; i < p.length; i++) { p[i].x += (w / 2 - p[i].x) * 0.02 * k; p[i].y += (h / 2 - p[i].y) * 0.02 * k; }
    for (let i = 0; i < p.length; i++) for (let j = i + 1; j < p.length; j++) {
      const dx = p[j].x - p[i].x, dy = p[j].y - p[i].y, d = Math.hypot(dx, dy) || 0.01, min = r[i] + r[j] + 3;
      if (d < min) { const push = ((min - d) / d) * 0.5; p[i].x -= dx * push; p[i].y -= dy * push; p[j].x += dx * push; p[j].y += dy * push; }
    }
    for (let i = 0; i < p.length; i++) { p[i].x = Math.min(w - r[i] - pad, Math.max(r[i] + pad, p[i].x)); p[i].y = Math.min(h - r[i] - pad, Math.max(r[i] + pad, p[i].y)); }
  }
  return p.map((q, i) => ({ x: q.x, y: q.y, r: r[i] }));
}
