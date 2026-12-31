// Tests for custom MediaQuery / @container compilation & container: true in dom_custom_style.mjs.
import assert from "node:assert/strict";
import { patchTree } from "../dom.mjs";
import { compileCustomStyleRules, ensureCustomStyleClass } from "../dom_custom_style.mjs";
import { mount } from "./dom_shim.mjs";

export const cases = [];
const test = (name, fn) => cases.push([name, fn]);

test("sx media/container: all 13 MediaQuery variants and container: true", () => {
  const rules = compileCustomStyleRules("spur-x-mq", {
    base: { container: true, display: "grid", cols: 1 },
    md: { cols: 2 },
    rules: [
      { q: { k: "min_w", px: 520 }, p: { padX: "16px" } },
      { q: { k: "max_w", px: 1440 }, p: { maxW: "1200px" } },
      { q: { k: "between_w", min: 600, max: 900 }, p: { gapPx: 12 } },
      { q: { k: "cq_min", px: 360 }, p: { cols: 2 } },
      { q: { k: "cq_max", px: 720 }, p: { display: "flex-col" } },
      { q: { k: "touch" }, p: { padY: "12px" } },
      { q: { k: "mouse" }, p: { cursor: "pointer" } },
      { q: { k: "portrait" }, p: { display: "block" } },
      { q: { k: "landscape" }, p: { display: "flex-row" } },
      { q: { k: "dark" }, p: { bg: "#0b0d10" } },
      { q: { k: "light" }, p: { bg: "#ffffff" } },
      { q: { k: "reduced_motion" }, p: { transition: "none" } },
      { q: { k: "high_contrast" }, p: { borderW: 2, borderStyle: "solid" } },
    ],
  });

  assert.equal(rules.length, 15, "base + md + 13 custom rules");
  assert.equal(
    rules[0],
    ".spur-x-mq{display:grid;grid-template-columns:repeat(1,minmax(0,1fr));container-type:inline-size}",
  );
  assert.equal(
    rules[1],
    "@media (min-width:768px){.spur-x-mq{grid-template-columns:repeat(2,minmax(0,1fr))}}",
  );
  assert.equal(rules[2], "@media (min-width:520px){.spur-x-mq{padding-left:16px;padding-right:16px}}");
  assert.equal(rules[3], "@media (max-width:1440px){.spur-x-mq{max-width:1200px}}");
  assert.equal(rules[4], "@media (min-width:600px) and (max-width:900px){.spur-x-mq{gap:12px}}");
  assert.equal(rules[5], "@container (min-width:360px){.spur-x-mq{grid-template-columns:repeat(2,minmax(0,1fr))}}");
  assert.equal(rules[6], "@container (max-width:720px){.spur-x-mq{display:flex;flex-direction:column}}");
  assert.equal(rules[7], "@media (pointer:coarse){.spur-x-mq{padding-top:12px;padding-bottom:12px}}");
  assert.equal(rules[8], "@media (pointer:fine){.spur-x-mq{cursor:pointer}}");
  assert.equal(rules[9], "@media (orientation:portrait){.spur-x-mq{display:block}}");
  assert.equal(rules[10], "@media (orientation:landscape){.spur-x-mq{display:flex;flex-direction:row}}");
  assert.equal(rules[11], "@media (prefers-color-scheme:dark){.spur-x-mq{background-color:#0b0d10}}");
  assert.equal(rules[12], "@media (prefers-color-scheme:light){.spur-x-mq{background-color:#ffffff}}");
  assert.equal(rules[13], "@media (prefers-reduced-motion:reduce){.spur-x-mq{transition:none}}");
  assert.equal(rules[14], "@media (prefers-contrast:more){.spur-x-mq{border-width:2px;border-style:solid}}");

  // Top-level container: true and boundary values (1, 10000, min === max) work too
  const edge = compileCustomStyleRules("spur-x-edge", {
    container: true,
    rules: [
      { q: { k: "min_w", px: 1 }, p: { opacity: 50 } },
      { q: { k: "max_w", px: 10000 }, p: { opacity: 100 } },
      { q: { k: "between_w", min: 640, max: 640 }, p: { fontPx: 14 } },
    ],
  });
  assert.deepEqual(edge, [
    ".spur-x-edge{container-type:inline-size}",
    "@media (min-width:1px){.spur-x-edge{opacity:0.5}}",
    "@media (max-width:10000px){.spur-x-edge{opacity:1}}",
    "@media (min-width:640px) and (max-width:640px){.spur-x-edge{font-size:14px}}",
  ]);
});

test("sx media/container: deduplication, rules-only nodes, and 32-rule cap", () => {
  const { doc, root } = mount();
  const sx1 = {
    rules: [
      { q: { k: "cq_min", px: 420 }, p: { cols: 2, gapPx: 16 } },
      { q: { k: "dark" }, p: { bg: "#111111" } },
    ],
  };
  const sx2 = {
    rules: [
      { q: { k: "cq_min", px: 420 }, p: { gapPx: 16, cols: 2 } },
      { q: { k: "unknown_mq" }, p: { bg: "#ff0000" } }, // ignored; canonical output matches sx1
      { q: { k: "dark" }, p: { bg: "#111111" } },
    ],
  };
  const sx3 = {
    rules: [
      { q: { k: "cq_min", px: 480 }, p: { cols: 2, gapPx: 16 } },
      { q: { k: "dark" }, p: { bg: "#111111" } },
    ],
  };

  const row = patchTree(root, null, {
    k: "row",
    c: [
      { k: "box", id: "a", sx: sx1 },
      { k: "box", id: "b", sx: sx2 },
      { k: "box", id: "c", sx: sx3 },
    ],
  });
  const [a, b, c] = row.childNodes;
  const clsA = a.className.split(" ").find((x) => x.startsWith("spur-x-"));
  const clsB = b.className.split(" ").find((x) => x.startsWith("spur-x-"));
  const clsC = c.className.split(" ").find((x) => x.startsWith("spur-x-"));

  assert.ok(clsA && clsA.startsWith("spur-x-"));
  assert.equal(clsA, clsB, "identical compiled custom rules share one class");
  assert.notEqual(clsA, clsC, "different breakpoints get distinct classes");

  const styleEl = doc.head.children.find((el) => el.tagName === "STYLE");
  const lines = styleEl.textContent.trim().split("\n");
  assert.equal(lines.length, 4, "2 deduped rules for sx1/sx2 + 2 rules for sx3");
  assert.ok(lines.some((l) => l.startsWith(`@container (min-width:420px){.${clsA}{`)));
  assert.ok(lines.some((l) => l.startsWith(`@container (min-width:480px){.${clsC}{`)));

  // Cap at 32 custom rules per node
  const many = Array.from({ length: 45 }, (_, i) => ({
    q: { k: "min_w", px: 100 + i },
    p: { gapPx: i },
  }));
  const capped = compileCustomStyleRules("spur-x-cap", { rules: many });
  assert.equal(capped.length, 32, "custom rules capped at 32 per node");
  assert.equal(capped[0], "@media (min-width:100px){.spur-x-cap{gap:0px}}");
  assert.equal(capped[31], "@media (min-width:131px){.spur-x-cap{gap:31px}}");
});

test("sx media/container security: rejects adversarial queries, bad bounds, and injection payloads", () => {
  const hostile = compileCustomStyleRules("spur-x-sec", {
    base: { container: "inline-size; } body{display:none" },
    rules: [
      { q: { k: "min_w", px: -5 }, p: { bg: "#fff" } },
      { q: { k: "min_w", px: 0 }, p: { bg: "#fff" } },
      { q: { k: "min_w", px: 10001 }, p: { bg: "#fff" } },
      { q: { k: "min_w", px: 520.5 }, p: { bg: "#fff" } },
      { q: { k: "min_w", px: "100px; } body{}" }, p: { bg: "#fff" } },
      { q: { k: "max_w", px: -1 }, p: { bg: "#fff" } },
      { q: { k: "max_w", px: "1440" }, p: { bg: "#fff" } },
      { q: { k: "between_w", min: 900, max: 600 }, p: { bg: "#fff" } },
      { q: { k: "between_w", min: 0, max: 600 }, p: { bg: "#fff" } },
      { q: { k: "between_w", min: 100, max: 10001 }, p: { bg: "#fff" } },
      { q: { k: "between_w", min: "600", max: 900 }, p: { bg: "#fff" } },
      { q: { k: "cq_min", px: 0 }, p: { bg: "#fff" } },
      { q: { k: "cq_min", px: "300px) { body { display:none } } @container (min-width:1" }, p: { bg: "#fff" } },
      { q: { k: "cq_max", px: 10001 }, p: { bg: "#fff" } },
      { q: { k: "screen and (min-width:1px)" }, p: { bg: "#fff" } },
      { q: { k: "toString" }, p: { bg: "#fff" } },
      { q: { k: "__proto__" }, p: { bg: "#fff" } },
      { q: { k: "constructor" }, p: { bg: "#fff" } },
      { q: null, p: { bg: "#fff" } },
      { q: { k: "dark" }, p: { bg: "url(javascript:alert(1))" } },
      { q: { k: "dark" }, p: {} },
      "not-an-object",
      null,
    ],
  });
  assert.deepEqual(hostile, [], "every invalid/hostile rule is rejected fail-closed");

  const { doc } = mount();
  assert.equal(ensureCustomStyleClass(doc, { rules: [{ q: { k: "min_w", px: -1 }, p: { bg: "#fff" } }] }), "");
  assert.equal(ensureCustomStyleClass(doc, { rules: "not-an-array" }), "");
});
