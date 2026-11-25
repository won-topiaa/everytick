import assert from "node:assert/strict";
import test from "node:test";
import {promotionEvidence as policy} from "./promotion.ts";
const days=Array.from({length:8},()=>({both:20,candidateIssued:20,incumbentIssued:20,gain:.008}));
test("publication requires paired support, multiple UTC days, coverage and consistent advantage",()=>{
 assert.equal(policy([]).reason,"collecting_pairs");
 assert.equal(policy([{...days[0],both:160}]).reason,"collecting_days");
 assert.equal(policy(days.map(d=>({...d,candidateIssued:19}))).reason,"lower_coverage");
 assert.equal(policy(days.map(d=>({...d,gain:.0009}))).reason,"insufficient_gain");
 assert.equal(policy(days.map((d,i)=>({...d,gain:i%2?.13:-.11}))).reason,"insufficient_gain");
 assert.equal(policy(days).reason,"validated");
});
