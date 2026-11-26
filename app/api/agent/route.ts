import { allow, clientIp } from "@/lib/server/ratelimit";
import { readObjectBody } from "@/lib/server/request-body";
import { outlookIntent, outlookReply } from "@/features/scout/server/outlook";
import { validRange, rangeAnswer } from "@/features/scout/model/chartRange";
import { sourceTools, facts } from "@/features/agent/tasks";
import { parseInput } from "@/features/similarity/model";
import { similarityIntent,describeMatches } from "@/features/similarity/brief";
import { similarity, SearchError } from "@/features/similarity/service";
import { decisionCommand } from "@/features/scout/model/decisionCommand";
import { alphaRefuse } from "@/features/points/server/alphapass";
import { live } from "@/features/perps/server/live";
import { parseIntent, planOrder, symbolNear, isQuoteQuestion, type OrderPlan } from "@/features/scout/model/pulse";
import { complete, modelConfig, modelCoolingDown, modelRequest } from "@/features/scout/server/llm";
import { BARE, languageLine, routeOf, systemFor } from "@/features/scout/model/harness";
import { tidy } from "@/features/scout/model/read";
import { optionsReply, runTool, TOOLS, type Ctx, type Markets } from "@/features/scout/server/tools";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const closed = alphaRefuse(req);
  if (closed) return closed;
  const input = await readObjectBody<Record<string, unknown>>(req, 128 * 1024);
  if (!input.ok) return Response.json({ error: input.status === 413 ? "This request is too large. Shorten the conversation and retry." : "Invalid Scout request." }, { status: input.status });
  const body = input.value;
  const question = typeof body.text === "string" ? body.text.trim() : "";
  if (!question && !body.range && !body.similarity && typeof body.workspaceTool !== "string")
    return Response.json({ error: "Enter a question for Scout." }, { status: 400 });
  if (!allow("scout-chat:" + clientIp(req), 1, 0.5, 12))
    return Response.json({ error: "Scout is receiving too many questions. Try again in a moment." }, { status: 429, headers: { "retry-after": "2" } });
  const text = question.slice(0, 500);
  const focus = [body.symbol, body.focus].find((value): value is string => typeof value === "string" && !!value.trim()) || "SOL";
  const matchedReply=async(raw:unknown, snapshot?:string, rank?:number)=>{
    try{
      const r=await similarity(parseInput(raw),snapshot);
      return Response.json({kind:"open",text:describeMatches(r,/[가-힣]/.test(text),rank),snapshot:r.snapshot});
    }catch(e){return Response.json({kind:"open",text:e instanceof Error?e.message:"Candle history unavailable."},{status:e instanceof SearchError?e.status:400});}
  };
  if (body.range !== undefined) {
    if (!validRange(body.range) || body.range.symbol !== focus)
      return Response.json({error:"Invalid chart window. Select the range on the chart again."},{status:400});
    return Response.json({kind:"open",source:"Chart viewport",text:rangeAnswer(body.range, /[가-힣]/.test(text))});
  }
  if (/in the stretch on screen|in the stretch on my screen/i.test(text))
    return Response.json({kind:"open",text:"These prices alone do not identify the candles. Use ‘Ask Scout about range’ on the chart to attach the visible interval and timestamps."});
  if (body.similarity !== undefined) {
    const match = body.similarity as { snapshot?: unknown; rank?: unknown } | null;
    if (!match || typeof match.snapshot !== "string" || !/^[a-f0-9]{24}$/.test(match.snapshot))
      return Response.json({ error: "Reopen the saved chart result and try again." }, { status: 400 });
    return matchedReply(match, match.snapshot, typeof match.rank === "number" ? match.rank : undefined);
  }
  const outlookInput = question.slice(0, 4000);
  if (!body.workspaceTool && outlookIntent(outlookInput)) return Response.json(await outlookReply(focus,outlookInput));
  const direct=decisionCommand(text);
  if(direct){
    const {decision}=await import("@/features/scout/server/decide");
    const wallet=typeof body.authority==="string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(body.authority)?body.authority:null;
    try{
      const report=await decision(direct.scope,direct.asset,wallet);
      const {describeDecision}=await import("@/features/scout/server/describeDecision");
      return Response.json({kind:"open",text:describeDecision(report.data,direct.scope),decision:report});
    }catch{return Response.json({kind:"open",text:"This Scout data source is unavailable right now."},{status:503});}
  }
  if (/^(?:안녕(?:하세요|하십니까)?|ㅎㅇ|하이|반가워(?:요)?|hi+|hey+|hello+)[.!?~\s]*$/i.test(text.trim()))
    return Response.json({kind:"open",text:/[가-힣ㄱ-ㅎ]/.test(text) ? "안녕하세요. Scout예요. 지금 어떤 시장을 보고 계세요?" : "Hi, I’m Scout. Which market are you looking at?"});
  if (!body.workspaceTool && !text.trim().startsWith("/")) {
    const { localDialogue } = await import("@/features/scout/server/dialogue");
    const answer = await localDialogue(text,focus,body.history);
    if (answer) return Response.json(answer);
  }
  const hub = live();
  await hub.ensureStats().catch(() => undefined);
  const markets = hub.list();
  const symbols = markets.map((m) => m.symbol);
  if (typeof body.workspaceTool === "string") {
    const name = body.workspaceTool, input = String(body.input || "").trim().slice(0,100);
    if (!sourceTools.includes(name)) return Response.json({error:"Unknown research tool."},{status:400});
    const authority = typeof body.authority === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(body.authority) ? body.authority : null;
    if (["get_positions","get_my_record","test_stop_rule"].includes(name) && !authority) return Response.json({error:"Connect a wallet to read your trading record."},{status:400});
    const args:Record<string,string|number> = name === "get_token_risk" ? {query:input} : {symbol:input || focus};
    if (name === "test_stop_rule") {
      const distance = Number(input);
      if (!(distance > 0 && distance < 100)) return Response.json({error:"Choose a stop distance between 0 and 100 percent."},{status:400});
      args.stopPct=distance;
    }
    let sourceMarkets = markets;
    if (!sourceMarkets.length && (name === "get_market" || name === "get_movers")) {
      const { readJson, webOrigin } = await import("@/features/scout/server/collect");
      const index = await readJson<{markets:Markets}>(webOrigin(), "/api/live/markets", 4000).catch(() => null);
      if (!Array.isArray(index?.markets) || !index.markets.length) return Response.json({error:"Market quotes are temporarily unavailable. Try again."},{status:503});
      sourceMarkets = index.markets;
    }
    try {
      const result = await runTool(name,args,{focus,markets:sourceMarkets,text,authority,feeBps:null});
      if (!("content" in result)) return Response.json({error:"The requested read is unavailable."},{status:422});
      return Response.json({kind:"open",text:facts(result.content),source:name,observedAt:Date.now()});
    } catch { return Response.json({error:"This data source is unavailable. Try again."},{status:503}); }
  }
  const pattern=similarityIntent(text,focus,symbols);
  if(pattern)return matchedReply(pattern);
  const intent = parseIntent(text, symbols, symbols.includes(focus) ? focus : symbols[0] || focus);
  if (intent.kind === "order") {
    const market = markets.find((m) => m.symbol === intent.order.symbol);
    const mark = market?.mark ?? num(body.mark);
    const plan = market && mark ? planOrder(intent.order, mark, market.dp, market.takerFee, num(body.feeBps), market.maxLeverage) : null;
    if (!plan) return Response.json({ kind: "order", text: "The live mark is not in yet. Ask again in a moment.", plan: null });
    return Response.json({ kind: "order", text: "Here's the order. Review it, then apply it to your ticket.", plan });
  }
  // With a model on the server, everything but a precise order goes to it first: it reads the question,
  // calls the live tools and can still open tabs or set alerts. Slash commands keep the instant rule path.
  // a greeting or a thank-you is not work for the harness: the plain model answers it, with no tools and no market list
  if (intent.kind === "open" && routeOf(text, symbols) === "chat") {
    const said = await complete(BARE + (languageLine(text) ? " " + languageLine(text) : ""), text, 120, 10_000);
    return Response.json({kind:"open",text:said?.slice(0,400) || (/[가-힣ㄱ-ㅎ]/.test(text) ? "안녕하세요. Scout예요. 지금 보고 있는 시장이나 차트에서 어떤 점이 궁금하세요?" : "Hi, I’m Scout. What would you like to look at?")});
  }
  if (!modelCoolingDown() && modelConfig() && !text.trim().startsWith("/")) {
    const history = Array.isArray(body.history) ? (body.history as Turn[]).slice(-8) : [];
    const authority = typeof body.authority === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(body.authority) ? body.authority : null;
    const answered = await askModel(text, focus, markets, num(body.feeBps), history, authority);
    if (answered && typeof answered === "object") return Response.json(answered);
    if (typeof answered === "string" && answered) return Response.json({ kind: "open", text: answered });
    // the model did not answer (timeout, quota): fall through to the rules
  }
  if (intent.kind === "lens") {
    const market = markets.find((m) => m.symbol === intent.symbol);
    return Response.json({
      kind: "lens",
      symbol: intent.symbol,
      text: market ? "Opened " + intent.symbol + " Lens from the live book, chart, and news." : "That market is not listed.",
    });
  }
  if (intent.kind === "options") {
    return Response.json(await optionsReply(intent.symbol, text, markets));
  }
  if (intent.kind === "whales") {
    const { whalesDescribe } = await import("@/features/perps/server/whales");
    const dp = markets.find((m) => m.symbol === intent.symbol)?.dp ?? 2;
    return Response.json({ kind: "whales", symbol: intent.symbol, text: await whalesDescribe(intent.symbol, dp) });
  }
  if (intent.kind === "board") {
    return Response.json({ kind: "board", text: "Opened the options board: every market with a chain, where it sits against its walls and gamma flip." });
  }
  if (intent.kind === "alert") {
    return Response.json({ kind: "alert", text: "Alert is on for " + intent.alert.label + ".", alert: intent.alert });
  }
  if (/liquidat|청산/i.test(text)) {
    // rules-only fallback: a plain summary of the tracked liquidation levels for the focus market
    const sym = symbolNear(text, symbols) || focus;
    const out = await runTool("get_liquidations", { symbol: sym }, { focus, text, markets, feeBps: num(body.feeBps), authority: null });
    // the tool already answers in sentences (the map across venues, against an hour and a day ago)
    if ("content" in out) return Response.json({ kind: "open", text: out.content });
  }
  if (/\b(moving|movers|gainers|losers|hot)\b|급등|급락|뭐가? ?(움직|올라|내려)/i.test(text)) {
    if (!markets.some(m => m.mark != null && m.change != null)) return Response.json({error:"Market changes are temporarily unavailable."},{status:503});
    const out = await runTool("get_movers", { limit: 3 }, { focus, text, markets, feeBps: num(body.feeBps), authority: null });
    if ("content" in out) {
      try {
        const j = JSON.parse(out.content) as { gainers: string[]; losers: string[]; breadth: { up: number; down: number } };
        const ko = /[가-힣]/.test(text);
        const names = (rows: string[]) => rows.map(row => row.split(" ").slice(0, 2).join(" ")).join(", ") || "—";
        const changes = ko
          ? `상승 ${j.breadth.up}개, 하락 ${j.breadth.down}개. 변동률 상위 · ${names(j.gainers)}. 하위 · ${names(j.losers)}.`
          : `Up ${j.breadth.up}, down ${j.breadth.down}. Leading: ${names(j.gainers)}. Lagging: ${names(j.losers)}.`;
        return Response.json({ kind: "open", source: "Market movers", text: changes });
      } catch { /* fall through */ }
    }
  }
  const askedMint = text.match(/(?:^|[^a-zA-Z0-9])([1-9A-HJ-NP-Za-km-z]{32,44})(?![a-zA-Z0-9])/)?.[1];
  if (askedMint && /token|risk|before I buy|위험|토큰/i.test(text)) {
    const { tokenLookup } = await import("@/features/spot/server/tokens");
    const { tokenRead } = await import("@/features/scout/model/tokenRead");
    const { intelPeek } = await import("@/features/scout/server/intel");
    const got = await tokenLookup(askedMint).catch(()=>({token:null,busy:true}));
    const answer = got.token && tokenRead(got.token,intelPeek(askedMint)?.intel || null,/[가-힣]/.test(text));
    if (answer) return Response.json({kind:"open",source:"Token data",text:answer});
  }
  const quoteSymbol = symbolNear(text, symbols);
  if (quoteSymbol && isQuoteQuestion(text, quoteSymbol)) {
    const m = markets.find(row => row.symbol === quoteSymbol);
    if (m?.mark != null) {
      const ko = /[가-힣]/.test(text);
      const change = m.change == null ? "" : (m.change >= 0 ? "+" : "")+(100*m.change).toFixed(2)+"%";
      const funding = m.funding == null ? "" : (ko ? "구간 펀딩 " : "Interval funding ")+m.funding.toFixed(4)+"%";
      return Response.json({kind:"open",source:"Perp market data",text:[m.symbol+"-PERP · $"+m.mark.toFixed(m.dp),change && "24h "+change,funding].filter(Boolean).join(" · ")});
    }
  }
  return Response.json({kind:"open",text:/[가-힣]/.test(text)
    ? "지금 자유 대화 모델에 연결할 수 없습니다. 현재 시장 데이터는 시장 브리프에서 확인할 수 있습니다."
    : "The conversation model is unavailable right now. Market brief and chart range analysis are still available."},{status:503});
}

type Turn = { role: "you" | "pulse"; text: string };

function systemPrompt(markets: Markets, focus: string, connected: boolean, asked = "") {
  const cats = new Map<string, string[]>();
  for (const m of markets) { const k = String(m.category || "Other"); cats.set(k, [...(cats.get(k) || []), m.symbol]); }
  const listing = [...cats.entries()].map(([k, v]) => `${k}: ${v.join(", ")}`).join("\n");
  // the one harness: the mission, the rules of answering in the bar, then what is true right now
  return systemFor("ask", `Everytick now: perps trade on Phoenix (Solana mainnet, USDC collateral, cross or isolated margin) and can be routed to other venues the trader turned on; the terminal is made of boards of blocks (chart, order book, order ticket, positions, whales, liquidation map, options levels, signals, news, wallets, tokens).

Markets on Everytick now (${markets.length}):
${listing}

The trader is looking at ${focus}-PERP. Wallet ${connected ? "connected: get_positions works" : "not connected: get_positions is unavailable; suggest connecting if they ask about their account"}.${languageLine(asked) ? "\n" + languageLine(asked) : ""}`);
}

export async function GET() {
  const cfg = modelConfig();
  return Response.json({model:cfg?.model || null,provider:"local",availability:!cfg ? "unconfigured" : modelCoolingDown() ? "unavailable" : "configured"}, { headers: { "cache-control": "no-store" } });
}

async function askModel(text: string, focus: string, markets: Markets, feeBps: number | null, history: Turn[], authority: string | null) {
  const cfg = modelConfig();
  if (!cfg) return "";
  const ctx: Ctx = { focus, text, markets, feeBps, authority };
  try {
    return cfg.provider === "anthropic" ? await askAnthropic(cfg, ctx, history) : await askOpenAI(cfg, ctx, history);
  } catch (e) {
    console.error("[pulse] model failed: " + String(e instanceof Error ? e.message : e).slice(0, 160));
    return "";
  }
}

function priorTurns(history: Turn[]) {
  return history.slice(-8).filter((t) => t && typeof t.text === "string" && t.text.trim()).map((t) => ({ role: t.role === "you" ? "user" : "assistant", content: t.text.slice(0, 600) }));
}

async function askOpenAI(cfg: NonNullable<ReturnType<typeof modelConfig>>, ctx: Ctx, history: Turn[]) {
  const tools = TOOLS.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } }));
  const messages: Record<string, unknown>[] = [{ role: "system", content: systemPrompt(ctx.markets, ctx.focus, !!ctx.authority, ctx.text) }, ...priorTurns(history), { role: "user", content: ctx.text }];
  for (let step = 0; step < 5; step++) {
    const r = await modelRequest(cfg.root + "/chat/completions", {
      method: "POST",
      signal: AbortSignal.timeout(16000),
      headers: { authorization: "Bearer " + cfg.key, "content-type": "application/json" },
      body: JSON.stringify({ model: cfg.model, temperature: 0.2, max_tokens: 400, messages, tools }),
    });
    if (!r.ok) return "";
    const body = await r.json() as { choices?: { message?: { content?: string; tool_calls?: { id: string; function: { name: string; arguments: string } }[] } }[] };
    const message = body.choices?.[0]?.message;
    const calls = message?.tool_calls || [];
    if (!calls.length) return tidy(String(message?.content || ""), 700);
    messages.push(message as unknown as Record<string, unknown>);
    for (const call of calls) {
      const args = JSON.parse(call.function.arguments || "{}") as Record<string, string | number>;
      const out = await runTool(call.function.name, args, ctx);
      if ("done" in out) return out.done;
      messages.push({ role: "tool", content: out.content, tool_call_id: call.id });
    }
  }
  return "";
}

async function askAnthropic(cfg: NonNullable<ReturnType<typeof modelConfig>>, ctx: Ctx, history: Turn[]) {
  const tools = TOOLS.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
  const messages: Record<string, unknown>[] = [...priorTurns(history), { role: "user", content: ctx.text }];
  // alternate roles strictly, as the Messages API requires
  for (let i = messages.length - 2; i >= 0; i--) if (messages[i].role === messages[i + 1].role) messages.splice(i, 1);
  if (messages[0]?.role !== "user") messages.shift();
  const system = [{ type: "text", text: systemPrompt(ctx.markets, ctx.focus, !!ctx.authority, ctx.text), cache_control: { type: "ephemeral" } }];
  const gathered: string[] = [];
  for (let step = 0; step < 8; step++) {
    const r = await modelRequest(cfg.root + "/v1/messages", {
      method: "POST",
      signal: AbortSignal.timeout(25000),
      headers: { "x-api-key": cfg.key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: cfg.model, max_tokens: 1024, thinking: { type: "disabled" }, system, messages, tools }),
    });
    if (!r.ok) return "";
    const body = await r.json() as { content?: ({ type: "text"; text: string } | { type: "tool_use"; id: string; name: string; input: Record<string, string | number> })[]; stop_reason?: string };
    const blocks = body.content || [];
    const uses = blocks.filter((b) => b.type === "tool_use") as { type: "tool_use"; id: string; name: string; input: Record<string, string | number> }[];
    if (!uses.length) {
      const text = tidy(blocks.filter((b) => b.type === "text").map((b) => (b as { text: string }).text).join(" "), 700);
      if (text) return text;
      console.error("[pulse] model returned no text (stop_reason " + body.stop_reason + ", step " + step + ")");
      return gathered.join("\n\n").slice(0, 900);
    }
    messages.push({ role: "assistant", content: blocks });
    const results: Record<string, unknown>[] = [];
    for (const use of uses) {
      const out = await runTool(use.name, use.input || {}, ctx);
      if ("done" in out) return out.done;
      if (out.content && !gathered.includes(out.content)) gathered.push(out.content);
      results.push({ type: "tool_result", tool_use_id: use.id, content: out.content });
    }
    messages.push({ role: "user", content: results });
  }
  console.error("[pulse] model gave up after 8 tool steps");
  return gathered.join("\n\n").slice(0, 900);
}


function num(v: unknown) {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}


export type { OrderPlan };
