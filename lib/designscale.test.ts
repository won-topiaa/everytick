import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";

/**
 * The design scale, enforced. Type sizes, weights and motion timings are named once (app/design.css,
 * app/motion.css) and every rule uses the names: a size between two steps, a fourth weight or a hand-picked
 * duration fails here instead of drifting into the product. Counted before this test existed: 27 different type
 * sizes (10.5, 11.4, 11.5, 12.5, 13.5 …), five weights and a dozen timings with three different curves.
 *
 * Not covered: landing.css (the public landing page sets its own display type) and text inside an SVG drawing,
 * which is sized in the drawing's units.
 */
const dir = new URL("../app/", import.meta.url);
const files = readdirSync(dir).filter((f) => f.endsWith(".css") && f !== "landing.css");
const SVG_TEXT = [".risk-gauge"];

/** every innermost rule of a stylesheet: its selector and its declarations */
function rules(css: string): { sel: string; body: string }[] {
  const out: { sel: string; body: string }[] = [];
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const m of plain.matchAll(/([^{}]*)\{([^{}]*)\}/g)) out.push({ sel: m[1].trim(), body: m[2] });
  return out;
}
const all = files.flatMap((f) => rules(readFileSync(new URL(f, dir), "utf8")).map((r) => ({ ...r, file: f })));

test("the scale itself: eight type sizes and a touch size, three weights, two curves, six durations", () => {
  const root = readFileSync(new URL("design.css", dir), "utf8") + readFileSync(new URL("motion.css", dir), "utf8");
  const px = (name: string) => Number(root.match(new RegExp("--" + name + ":\\s*([0-9.]+)px"))?.[1]);
  assert.deepEqual(["micro", "label", "value", "ticker", "body", "title", "head", "display", "hero"].map((n) => px("fs-" + n)), [10, 11, 12, 13, 14, 16, 20, 24, 30]);
  assert.equal(px("fs-touch"), 16);
  for (const n of ["ease-out", "ease-io", "t-fast", "t-med", "t-move", "t-data", "t-flash", "t-loop"]) assert.match(root, new RegExp("--" + n + ":"));
});

test("every type size is a step of the scale", () => {
  const bad: string[] = [];
  for (const r of all) {
    if (SVG_TEXT.some((s) => r.sel.includes(s))) continue;
    for (const m of r.body.matchAll(/font-size:\s*([^;]+)/g)) {
      const v = m[1].replace("!important", "").trim();
      // a size relative to its own line (a subscript beside a price) is not a step off the scale; nor is the
      // letter that stands in for a missing logo, which is a share of the logo's size
      if (!/^var\(--fs-[a-z]+\)$/.test(v) && v !== "0" && v !== "inherit" && !/^\d*\.?\d+em$/.test(v) && v !== "calc(var(--coin) * .45)") bad.push(r.file + "  " + r.sel.slice(-60) + "  font-size: " + v);
    }
    for (const m of r.body.matchAll(/font:\s*([^;]+)/g)) if (/\d(px|rem|em)\b/.test(m[1].replace(/\/[\d.]+/, ""))) bad.push(r.file + "  " + r.sel.slice(-60) + "  font: " + m[1].trim());
  }
  assert.deepEqual(bad, []);
});

test("weights are 400, 500 and 600", () => {
  const bad: string[] = [];
  for (const r of all) {
    if (SVG_TEXT.some((s) => r.sel.includes(s))) continue;
    for (const m of r.body.matchAll(/font-weight:\s*([^;]+)/g)) {
      const v = m[1].trim();
      if (!/^(400|500|600|inherit|normal|var\(--fw-[a-z]+\))$/.test(v)) bad.push(r.file + "  " + r.sel.slice(-60) + "  font-weight: " + v);
    }
  }
  assert.deepEqual(bad, []);
});

test("every transition and animation is timed and eased by the motion tokens", () => {
  const bad: string[] = [];
  const literal = /(?<![\w.-])\d*\.?\d+m?s\b/g;
  for (const r of all) {
    for (const m of r.body.matchAll(/(transition|animation|animation-duration|transition-duration|transition-delay|animation-delay):\s*([^;]+)/g)) {
      const v = m[2];
      // 1ms: reduced motion, and a state that must switch at once; a wait of whole seconds before a fallback is not motion
      const times = (v.match(literal) || []).filter((t) => t !== "1ms" && !/^\d+s$/.test(t));
      const curves = /\b(ease|ease-in|ease-out|ease-in-out)\b(?!\))/.test(v.replace(/var\(--ease-[a-z]+\)/g, ""));
      if (times.length || curves) bad.push(r.file + "  " + r.sel.slice(-60) + "  " + m[1] + ": " + v.trim().slice(0, 90));
    }
  }
  assert.deepEqual(bad, []);
});

test("every stylesheet's braces balance", () => {
  // a rule cut in half by an edit is found here in a second, not by the build two minutes later
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".css"))) {
    const css = readFileSync(new URL(f, dir), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    assert.equal((css.match(/\{/g) || []).length, (css.match(/\}/g) || []).length, f);
  }
});

test("the slant is taken off in one place", () => {
  // no italics in this design; <em> and <i> are made upright once in the base rules, not rule by rule
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".css") && x !== "landing.css")) {
    const css = readFileSync(new URL(f, dir), "utf8");
    const styles = css.match(/font-style:[^;}]+/g) || [];
    assert.deepEqual(styles, f === "design.css" ? ["font-style: normal"] : [], f);
  }
});

test("a colour is written once, in the palette", () => {
  // hex values and the words white and black appear only where a variable is defined (the two theme blocks and
  // :root in design.css); a rule says which colour it means by name
  const bad: string[] = [];
  for (const r of all) {
    for (const d of r.body.split(";")) {
      const i = d.indexOf(":"); if (i < 0) continue;
      const prop = d.slice(0, i).trim().split(/\s/).pop() || "", val = d.slice(i + 1);
      if (prop.startsWith("--") || prop.includes("/*")) continue;
      if (/#[0-9a-fA-F]{3,8}\b/.test(val) || /(^|[\s(,])(white|black)([\s),]|$)/.test(val)) bad.push(r.file + "  " + r.sel.slice(-50) + "  " + d.trim().slice(0, 70));
    }
  }
  assert.deepEqual(bad, []);
});

test("every static className in TSX components is defined in app/*.css", () => {
  const root = new URL("../", import.meta.url).pathname;
  const defined = new Set<string>();
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".css"))) {
    const css = readFileSync(new URL(f, dir), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    for (const m of css.matchAll(/\.([a-zA-Z_][a-zA-Z0-9_-]*)/g)) defined.add(m[1]);
  }
  const tsxFiles: string[] = [];
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      if (f === "node_modules" || f.startsWith(".")) continue;
      const p = d + "/" + f;
      if (statSync(p).isDirectory()) walk(p);
      else if (f.endsWith(".tsx") && !f.endsWith(".test.tsx")) tsxFiles.push(p);
    }
  };
  ["app", "features", "ui"].forEach((d) => walk(root + d));
  const missing: string[] = [];
  for (const f of tsxFiles) {
    const rel = f.slice(root.length);
    const txt = readFileSync(f, "utf8");
    for (const m of txt.matchAll(/className\s*=\s*"([^"]+)"/g)) {
      for (const cls of m[1].split(/\s+/).filter(Boolean)) {
        if (!defined.has(cls) && !cls.startsWith("lucide")) missing.push(`${rel}: .${cls}`);
      }
    }
  }
  assert.deepEqual(missing, []);
});

test("no color emojis in client TSX components", () => {
  const root = new URL("../", import.meta.url).pathname;
  const emoji = /[\u{1F300}-\u{1FAFF}]/u;
  const bad: string[] = [];
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      if (f === "node_modules" || f.startsWith(".")) continue;
      const p = d + "/" + f;
      if (statSync(p).isDirectory()) walk(p);
      else if (f.endsWith(".tsx") && !f.endsWith(".test.tsx")) {
        readFileSync(p, "utf8").split("\n").forEach((line, i) => {
          if (emoji.test(line)) bad.push(`${p.slice(root.length)}:${i + 1}`);
        });
      }
    }
  };
  ["app", "features", "ui"].forEach((d) => walk(root + d));
  assert.deepEqual(bad, []);
});
