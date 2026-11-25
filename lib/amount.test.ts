import { test } from "node:test";
import assert from "node:assert/strict";
import { parseAmount } from "./amount.ts";

test("a typed or pasted number is read the way it was meant", () => {
  const is = (text: string, n: number) => assert.equal(parseAmount(text), n, text);
  is("1.5", 1.5); is("0.25", 0.25); is(".5", 0.5); is("15", 15); is("-2.5", -2.5);
  is("1,234.5", 1234.5); is("12,345,678", 12345678); is("1,234", 1234); is("$1,000", 1000);
  is("1,5", 1.5); is("0,25", 0.25); is("1,2345", 1.2345);            // a comma for the decimal point: never fifteen
  is("1.234,5", 1234.5); is("1 234,5", 1234.5); is(" 7 ", 7);
  assert.equal(parseAmount(2.5), 2.5);
});

test("what is not a number is not guessed at", () => {
  for (const bad of ["", "abc", "1,2,3", "1.2.3", "1,23,456", "1.234.5,6,7", "1e5", "--1", "5 SOL"]) assert.ok(Number.isNaN(parseAmount(bad)), bad);
  assert.ok(Number.isNaN(parseAmount(null))); assert.ok(Number.isNaN(parseAmount(undefined)));
});

import { amountText, typedAmount } from "./amount.ts";

test("amountText: the same reading, as digits and one point, with no float on the way", () => {
  assert.equal(amountText("1,234.5"), "1234.5");
  assert.equal(amountText("1 234,5"), "1234.5");
  assert.equal(amountText("1,5"), "1.5");
  assert.equal(amountText("0.0000001"), "0.0000001");
  assert.equal(amountText("123456789012345678901234567890"), "123456789012345678901234567890");
  assert.equal(amountText("1,2,3"), null);
  assert.equal(amountText(""), null);
  assert.equal(amountText("."), null);
});

test("typedAmount: a comma typed is kept as the decimal point, never dropped", () => {
  assert.equal(typedAmount("1,", "1"), "1.");
  assert.equal(typedAmount("1.5", "1."), "1.5");
  assert.equal(typedAmount("1.5,", "1.5"), "1.5", "a second mark is not a second point");
  assert.equal(typedAmount("0,25", "0,2"), "0.25");
  assert.equal(typedAmount("12a", "12"), "12");
});

test("typedAmount: a paste is read whole", () => {
  assert.equal(typedAmount("1,234.5", ""), "1234.5");
  assert.equal(typedAmount("1,234", ""), "1234");
  assert.equal(typedAmount("1,5", ""), "1.5");
  assert.equal(typedAmount("$1,000", ""), "1000");
  assert.equal(typedAmount("1.2.3", ""), "1.23");
});

import { loc, places } from "./format.ts";
test("places: a count of decimal places a number format accepts, whatever a market reports", () => {
  assert.equal(places(-2), 0); assert.equal(places(4), 4); assert.equal(places(99), 20); assert.equal(places(NaN), 0); assert.equal(places(null), 0); assert.equal(places(2.7), 2);
  assert.equal(loc(125000, { maximumFractionDigits: -2 }), "125,000");
  assert.equal(loc(1.5, { minimumFractionDigits: 2, maximumFractionDigits: -1 }), "1.50");
});
