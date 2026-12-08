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

function streamed(blocks: (typeof search | typeof results | ReturnType<typeof text>)[], cited = false) {
  const events = [
    { type: "message_start", message: { ...message, stop_reason: null } },
    ...blocks.flatMap((block, index) => [
      { type: "content_block_start", index, content_block: "text" in block ? { ...block, text: "" } : block },
      ...("text" in block ? [{ type: "content_block_delta", index, delta: { type: "text_delta", text: block.text } }] : []),
      ...(cited && index === blocks.length - 1 ? [{ type: "content_block_delta", index, delta: { type: "citations_delta", citation: {
        type: "web_search_result_location", ...source, encrypted_index: "fixture", cited_text: "SpaceX filed plans.",
      } } }] : []),
      { type: "content_block_stop", index },
    ]),
    { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage },
    { type: "message_stop" },
  ];
  return new Response(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
}

async function run(question: string, label: "RESEARCH" | "DATA", ...streams: Response[]) {
  const requests: Anthropic.MessageCreateParams[] = [];
  const client = new Anthropic({ apiKey: "test-key", maxRetries: 0, fetch: async (_url, init) => {
    const request: Anthropic.MessageCreateParams = JSON.parse(String(init?.body));
    requests.push(request);
    if (!request.stream) return Response.json({ ...message, content: [text(label)], stop_reason: "end_turn" });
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
  assert.match(JSON.stringify(requests[1].system), /whole search query in English.*official filings \(SEC EDGAR\).*Reuters.*only if no relevant international source/s);
  assert.deepEqual(parts, [{ text: reply }]);
  assert.deepEqual(meter.sources, [source]);
  assert.equal(meter.searchFailed, false);
  assert.ok(meter.usd > 0.01);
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
