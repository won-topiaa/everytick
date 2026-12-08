import { test } from "node:test";
import assert from "node:assert/strict";
import Anthropic from "@anthropic-ai/sdk";
import { newMeter, streamAnswer } from "./search.ts";

const MODEL = "claude-haiku-5-5";
const usage = { input_tokens: 500, output_tokens: 8 };
const message = { type: "message", id: "msg_test", role: "assistant", model: MODEL, content: [], usage };
const text = (value: string) => ({ type: "text", text: value, citations: null } as const);
const source = { title: "SpaceX files a Terafab plan", url: "https://www.reuters.com/example" };
const search = { type: "server_tool_use", id: "srvtoolu_test", name: "web_search", input: { query: "SpaceX Terafab official filings Tesla Reuters" } };
const results = { type: "web_search_tool_result", tool_use_id: search.id, content: [{ type: "web_search_result", ...source, encrypted_content: "fixture", page_age: null }] };

function streamed(blocks: (typeof search | typeof results | ReturnType<typeof text>)[], cited = false, stopReason = "end_turn", citationSource = source) {
  const events = [
    { type: "message_start", message: { ...message, stop_reason: null } },
    ...blocks.flatMap((block, index) => [
      { type: "content_block_start", index, content_block: "text" in block ? { ...block, text: "" } : block },
      ...("text" in block ? [{ type: "content_block_delta", index, delta: { type: "text_delta", text: block.text } }] : []),
      ...(cited && index === blocks.length - 1 ? [{ type: "content_block_delta", index, delta: { type: "citations_delta", citation: {
        type: "web_search_result_location", ...citationSource, encrypted_index: "fixture", cited_text: "SpaceX filed plans.",
      } } }] : []),
      { type: "content_block_stop", index },
    ]),
    { type: "message_delta", delta: { stop_reason: stopReason, stop_sequence: null }, usage },
    { type: "message_stop" },
  ];
  return new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
}

async function run(question: string, label: "RESEARCH" | "DATA" | "MIXED" | "UNKNOWN", ...streams: Response[]) {
  const requests: Anthropic.MessageCreateParams[] = [];
  const client = new Anthropic({ apiKey: "test-key", maxRetries: 0, fetch: async (_url, init) => {
    const request: Anthropic.MessageCreateParams = JSON.parse(String(init?.body));
    requests.push(request);
    if (!request.stream) return Response.json({ ...message, content: [text(JSON.stringify({
      intent: label === "MIXED" ? "RESEARCH" : label, chart_context: label === "DATA" || label === "MIXED",
      official_domains: ["spacex.com", "tesla.com", "https://not-a-domain", "electrek.co", "namu.wiki"],
    }))], stop_reason: "end_turn" });
    const response = streams.shift();
    assert.ok(response, "unexpected streaming request");
    return response;
  } });
  const meter = newMeter(), parts = [];
  for await (const part of streamAnswer(client, { question, subject: { name: "SpaceX" }, history: [] }, [
    { type: "text", text: "DATA: SpaceX chart. Recent headlines already name Terafab." },
    { type: "text", text: "THE USER'S OWN DATA: private drawdown." },
  ], new AbortController().signal, meter, MODEL)) parts.push(part);
  return { requests, parts, meter };
}

test("a Korean company follow-up forces a search even with headlines and streams only the sourced answer", async () => {
  const reply = "관련 있습니다. 로이터에 따르면 스페이스X는 테라팹 반도체 시설 계획을 제출했습니다.";
  const { requests, parts, meter } = await run("테라펩은 관련이 없어?", "RESEARCH", streamed([
    text("검색해도 될까요?"), search, results, text(reply),
  ], true));
  assert.equal(requests.length, 2);
  assert.doesNotMatch(JSON.stringify(requests[0]), /headlines|private drawdown/i);
  assert.deepEqual(requests[1].tool_choice, { type: "tool", name: "web_search" });
  assert.match(JSON.stringify(requests[1].system), /whole search query in English.*official filings \(SEC EDGAR\).*Reuters/s);
  const tool = requests[1].tools?.find((value) => "name" in value && value.name === "web_search");
  assert.ok(tool && "allowed_domains" in tool);
  assert.deepEqual(tool.allowed_domains, ["sec.gov", "nasdaq.com", "nyse.com", "londonstockexchange.com", "hkexnews.hk", "spacex.com", "tesla.com", "reuters.com", "bloomberg.com", "wsj.com", "ft.com", "cnbc.com", "apnews.com"]);
  assert.equal(parts.map((part) => part.text || "").join(""), reply);
  assert.deepEqual(meter.sources, [source]);
  assert.equal(meter.searchFailed, false);
  assert.ok(meter.usd > 0.01);
});

test("the exact live-model disclaimer cannot be streamed even if the answer model ignores its prompt", async () => {
  const { parts } = await run("테라펩은 관련이 없어?", "RESEARCH", streamed([
    search, results, text("관련 있습니다. SpaceX SEC 10-Q에 언급됩니다(DATA 기준 2026-10-22). 이 내용은 차트 데이터가 아닌 뉴스와 공시에 근거한 것입니다."),
  ]));
  assert.equal(parts.map((part) => part.text || "").join("").trim(), "관련 있습니다. SpaceX SEC 10-Q에 언급됩니다(2026-10-22).");
});

test("web evidence remains visible when the provider names its sources without sending citation deltas", async () => {
  const { meter } = await run("What is Terafab?", "RESEARCH", streamed([search, results, text("SpaceX mentions Terafab in a filing.")]));
  assert.deepEqual(meter.sources, [source]);
});

test("crawler-inaccessible domains are removed on one retry without widening the trusted sources", async () => {
  const { requests, parts, meter } = await run("What is Terafab?", "RESEARCH",
    Response.json({ type: "error", error: { type: "invalid_request_error", message: "The following domains are not accessible to our user agent: ['reuters.com', 'wsj.com', 'ft.com', 'apnews.com']." } }, { status: 400 }),
    streamed([search, results, text("SpaceX mentions Terafab in a filing.")]));
  assert.equal(requests.length, 3);
  const tools = requests.slice(1).map((request) => request.tools?.find((tool) => "name" in tool && tool.name === "web_search"));
  assert.ok(tools[0] && "allowed_domains" in tools[0] && tools[1] && "allowed_domains" in tools[1]);
  assert.deepEqual(tools[1].allowed_domains, tools[0].allowed_domains?.filter((domain) => !["reuters.com", "wsj.com", "ft.com", "apnews.com"].includes(domain)));
  assert.deepEqual(requests[2].tool_choice, { type: "tool", name: "web_search" });
  assert.equal(parts.map((part) => part.text || "").join(""), "SpaceX mentions Terafab in a filing.");
  assert.equal(meter.searchFailed, false);
});

test("a partial sentence survives a paused search, boilerplate is removed and official citations appear first", async () => {
  const filing = { url: "https://www.sec.gov/Archives/edgar/example", title: "SpaceX filing" };
  const { parts, requests, meter } = await run("What is Terafab?", "RESEARCH",
    streamed([search, results, text("SpaceX mentions Terafab in a filing. This is unrelated ")], true, "pause_turn"),
    streamed([text("to chart data.")], true, "end_turn", filing));
  assert.equal(parts.map((part) => part.text || "").join("").trim(), "SpaceX mentions Terafab in a filing.");
  assert.deepEqual(requests[2].tool_choice, { type: "none" });
  assert.deepEqual(meter.sources, [filing, source]);
});

test("chart-only questions have no search tool or search note", async () => {
  const reply = "The candle closed at $42.";
  const { requests, parts, meter } = await run("What was the close in this chart period?", "DATA", streamed([text(reply)]));
  assert.equal(requests.length, 2);
  assert.equal(requests[1].tools, undefined);
  assert.deepEqual(parts, [{ text: reply }]);
  assert.equal(meter.searchFailed, false);
  assert.ok(meter.usd < 0.01);
});

test("mixed chart/news questions search but retain requested chart facts and genuine causal uncertainty", async () => {
  const reply = "The chart rose 2.00%. 이 뉴스가 차트 가격 움직임의 원인인지는 확인되지 않았습니다.";
  const { requests, parts } = await run("How did Terafab news affect the chart?", "MIXED", streamed([search, results, text(reply)]));
  assert.deepEqual(requests[1].tool_choice, { type: "tool", name: "web_search" });
  assert.equal(parts.map((part) => part.text || "").join(""), reply);
});

test("an invalid classification conservatively forces research rather than silently making search optional", async () => {
  const { requests, meter } = await run("What is Terafab?", "UNKNOWN", streamed([search, results, text("SpaceX mentions Terafab.")], true));
  assert.deepEqual(requests[1].tool_choice, { type: "tool", name: "web_search" });
  assert.equal(meter.searchFailed, false);
});

test("a reply without the required search is discarded, not counted as a searched or cacheable answer", async () => {
  const reply = "테라팹과의 관련성은 확인되지 않았습니다.";
  const { requests, parts, meter } = await run("테라펩은 관련이 없어?", "RESEARCH",
    streamed([text("웹 검색이 필요하지 않다고 판단했습니다.")]), streamed([text(reply)]));
  assert.equal(requests.length, 3);
  assert.equal(requests[2].tools, undefined);
  assert.deepEqual(parts, [{ text: reply }, { note: "웹 검색으로 확인하지 못했습니다." }]);
  assert.equal(meter.searchFailed, true);
  assert.deepEqual(meter.sources, []);
});

test("an empty search falls back within the same reply and is not cacheable", async () => {
  const { requests, parts, meter } = await run("Does SpaceX have any Terafab filings?", "RESEARCH",
    streamed([search, { ...results, content: [] }, text("I can search again if you like.")]),
    streamed([text("I couldn't verify a filing about Terafab.")]));
  assert.equal(requests.length, 3);
  assert.equal(requests[2].tools, undefined);
  assert.deepEqual(parts, [{ text: "I couldn't verify a filing about Terafab." }, { note: "Web search could not verify this." }]);
  assert.equal(meter.searchFailed, true);
});
