import test from "node:test";
import assert from "node:assert/strict";
import { pickStories } from "./stories.ts";

const s = (title: string, time: number, url = "https://example.com/" + encodeURIComponent(title) + time, source = "News") => ({ title, source, time, url });

test("newest first, one row per story, the outlet cut off the headline", () => {
  const got = pickStories([
    s("Bad News: A New Red Flag Ahead of the Anthropic IPO - Yahoo Finance", 300),
    s("Bad News: A New Red Flag Ahead of the Anthropic IPO - The Motley Fool", 200),
    s("TSMC is buying stakes in Anthropic and OpenAI worth up to $1 billion - Quartz", 400),
    s("Anthropic Sets IPO Price Range at $70 to $78", 100, undefined, "Decrypt"),
  ], 6);
  assert.deepEqual(got.map((x) => [x.title, x.time]), [
    ["TSMC is buying stakes in Anthropic and OpenAI worth up to $1 billion", 400],
    ["Bad News: A New Red Flag Ahead of the Anthropic IPO", 300],
    ["Anthropic Sets IPO Price Range at $70 to $78", 100],
  ]);
});

test("only web addresses are links; nothing odd breaks it; the row limit holds", () => {
  const got = pickStories([
    s("ok one", 5), s("script", 9, "javascript:alert(1)"), s("", 8), s("   ", 7), { title: "no url", source: "x", time: 6 } as never, null as never,
    s("A - B", 4), s("Dash-in-word stays - Reuters", 3), s("ok two", 2), s("ok three", 1),
  ], 4);
  assert.deepEqual(got.map((x) => x.title), ["ok one", "A - B", "Dash-in-word stays", "ok two"]);
  assert.deepEqual(pickStories([], 5), []);
});
