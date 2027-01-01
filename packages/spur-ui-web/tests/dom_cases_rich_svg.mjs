// Rich inline prose, syntax-highlighted code blocks, and multi-shape / multi-color SVG tests.
import assert from "node:assert/strict";
import { patchTree, UI_KINDS } from "../dom.mjs";
import { mount, tags } from "./dom_shim.mjs";

export const cases = [];
const test = (name, fn) => cases.push([name, fn]);

test("richParagraph renders inline span, strong, em, inline_code and link children inside <p>", () => {
  for (const k of ["span", "strong", "em", "inline_code"]) assert.ok(UI_KINDS.includes(k), k);
  const { root } = mount();
  const tree = {
    k: "text",
    c: [
      { k: "span", text: "Use " },
      { k: "strong", text: "Spur UI" },
      { k: "span", text: " with " },
      { k: "em", text: "typed" },
      { k: "span", text: " " },
      { k: "inline_code", text: "richParagraph" },
      { k: "span", text: " and " },
      { k: "link", href: "/docs", text: "docs" },
      { k: "span", text: "!", s: { tone: "accent" } },
    ],
  };
  const p = patchTree(root, null, tree);
  assert.equal(p.tagName, "P");
  assert.equal(p.className, "spur-text");
  assert.deepEqual(tags(p), ["span", "strong", "span", "em", "span", "code", "span", "a", "span"]);
  assert.equal(p.childNodes[1].className, "spur-strong");
  assert.equal(p.childNodes[3].className, "spur-em");
  assert.equal(p.childNodes[5].className, "spur-inline-code");
  assert.equal(p.childNodes[7].getAttribute("href"), "/docs");
  assert.equal(p.childNodes[8].className, "spur-span spur-tone-accent");
  assert.equal(p.textContent, "Use Spur UI with typed richParagraph and docs!");

  // Switching back to plain leaf text works cleanly
  patchTree(root, tree, { k: "text", text: "plain again" });
  assert.equal(p.childNodes.length, 0);
  assert.equal(p.textContent, "plain again");

  // Switching from plain leaf text back to inline children works cleanly
  patchTree(root, null, { k: "text", c: [{ k: "strong", text: "bold" }] });
  assert.deepEqual(tags(p), ["strong"]);
  assert.equal(p.textContent, "bold");
});

test("syntax-highlighted code renders tone-styled <span> children inside <pre><code>", () => {
  const { root } = mount();
  const v1 = {
    k: "code",
    s: { surface: "code", pad: "md", radius: "md", size: "sm", mono: true },
    c: [
      { k: "span", text: "let", s: { tone: "accent" } },
      { k: "span", text: " x: " },
      { k: "span", text: "Int", s: { tone: "teal" } },
      { k: "span", text: " = " },
      { k: "span", text: "42", s: { tone: "ochre" } },
      { k: "span", text: " " },
      { k: "span", text: "-- ok", s: { tone: "muted" } },
    ],
  };
  const pre = patchTree(root, null, v1);
  assert.equal(pre.tagName, "PRE");
  assert.equal(pre.childNodes.length, 1, "only inner <code> lives directly under <pre>");
  const codeEl = pre.firstChild;
  assert.equal(codeEl.tagName, "CODE");
  assert.deepEqual(tags(codeEl), ["span", "span", "span", "span", "span", "span", "span"]);
  assert.equal(codeEl.childNodes[0].className, "spur-span spur-tone-accent");
  assert.equal(codeEl.childNodes[2].className, "spur-span spur-tone-teal");
  assert.equal(codeEl.childNodes[4].className, "spur-span spur-tone-ochre");
  assert.equal(codeEl.childNodes[6].className, "spur-span spur-tone-muted");
  assert.equal(pre.textContent, "let x: Int = 42 -- ok");

  // Patching highlighted code to updated tokens reuses <pre> and updates <code> children
  const v2 = {
    k: "code",
    c: [
      { k: "span", text: "return", s: { tone: "accent" } },
      { k: "span", text: " " },
      { k: "span", text: "\"hi\"", s: { tone: "success" } },
    ],
  };
  assert.equal(patchTree(root, v1, v2), pre);
  assert.equal(pre.childNodes.length, 1);
  assert.equal(pre.firstChild, codeEl);
  assert.deepEqual(tags(codeEl), ["span", "span", "span"]);
  assert.equal(codeEl.childNodes[2].className, "spur-span spur-tone-success");
  assert.equal(pre.textContent, "return \"hi\"");

  // Switching highlighted code back to leaf text clears spans even if text matches
  patchTree(root, v2, { k: "code", text: "return \"hi\"" });
  assert.equal(codeEl.childNodes.length, 0);
  assert.equal(codeEl.textContent, "return \"hi\"");
});

test("syntax-highlighted code preserves existing <span> DOM nodes when tokens are unchanged and rebuilds on change", () => {
  const { root } = mount();
  const makeCode = (tokens) => ({
    k: "code",
    s: { surface: "code", pad: "md", radius: "md", size: "sm", mono: true },
    c: tokens,
  });

  const v1 = makeCode([
    { k: "span", text: "fn", s: { tone: "accent" } },
    { k: "span", text: " main()" },
    { k: "span", text: " -> Int", s: { tone: "teal" } },
  ]);
  const pre = patchTree(root, null, v1);
  const codeEl = pre.firstChild;
  const prevSpans = [...codeEl.childNodes];
  const writesAfterInit = codeEl.textWrites;
  assert.equal(prevSpans.length, 3);

  // Patching with a freshly allocated identical tree must skip wiping/recreating spans
  const v1Clone = JSON.parse(JSON.stringify(v1));
  assert.equal(patchTree(root, v1, v1Clone), pre);
  assert.equal(codeEl.childNodes.length, 3);
  assert.equal(codeEl.childNodes[0], prevSpans[0], "first <span> DOM node reference preserved");
  assert.equal(codeEl.childNodes[1], prevSpans[1], "second <span> DOM node reference preserved");
  assert.equal(codeEl.childNodes[2], prevSpans[2], "third <span> DOM node reference preserved");
  assert.equal(codeEl.textWrites, writesAfterInit, "codeEl.textContent is not wiped on identical patch");

  // Changing a token's text rebuilds children and updates text
  const v2 = makeCode([
    { k: "span", text: "fn", s: { tone: "accent" } },
    { k: "span", text: " run()" },
    { k: "span", text: " -> Int", s: { tone: "teal" } },
  ]);
  patchTree(root, v1Clone, v2);
  assert.notEqual(codeEl.childNodes[0], prevSpans[0], "changed token triggers rebuild");
  assert.equal(codeEl.childNodes[1].textContent, " run()");
  assert.equal(pre.textContent, "fn run() -> Int");
  const v2Spans = [...codeEl.childNodes];

  // Changing only a token's class/tone also rebuilds children
  const v3 = makeCode([
    { k: "span", text: "fn", s: { tone: "ochre" } },
    { k: "span", text: " run()" },
    { k: "span", text: " -> Int", s: { tone: "teal" } },
  ]);
  patchTree(root, v2, v3);
  assert.notEqual(codeEl.childNodes[0], v2Spans[0], "changed token class triggers rebuild");
  assert.equal(codeEl.childNodes[0].className, "spur-span spur-tone-ochre");
  assert.equal(pre.textContent, "fn run() -> Int");
});

test("multi-color / multi-shape SVG renders path, circle, rect, line with validated colors", () => {
  const { root } = mount();
  const v1 = {
    k: "svg",
    viewBox: "0 0 24 24",
    aria: "Chart",
    shapes: [
      { t: "path", d: "M4 12 L12 4 L20 12 Z", fill: "#3b82f6", stroke: "#1d4ed8", sw: 2, op: 80 },
      { t: "circle", x: 12, y: 12, r: 6, fill: "rgba(255, 128, 0, 0.5)" },
      { t: "rect", x: 2, y: 2, w: 20, h: 16, rx: 4, fill: "var(--spur-accent)", stroke: "#ffffff", sw: 1 },
      { t: "line", x: 0, y: 0, x2: 24, y2: 24, stroke: "#22c55e", sw: 99, op: 100 },
    ],
  };
  const svg = patchTree(root, null, v1);
  assert.equal(svg.tagName, "SVG");
  assert.equal(svg.namespaceURI, "http://www.w3.org/2000/svg");
  assert.equal(svg.getAttribute("viewBox"), "0 0 24 24");
  assert.equal(svg.getAttribute("aria-label"), "Chart");
  assert.equal(svg.getAttribute("stroke"), null, "multi-shape svg does not leak parent stroke");
  assert.deepEqual(tags(svg), ["path", "circle", "rect", "line"]);

  const [pathEl, circleEl, rectEl, lineEl] = svg.childNodes;
  for (const ch of svg.childNodes) assert.equal(ch.namespaceURI, "http://www.w3.org/2000/svg");

  assert.equal(pathEl.getAttribute("d"), "M4 12 L12 4 L20 12 Z");
  assert.equal(pathEl.getAttribute("fill"), "#3b82f6");
  assert.equal(pathEl.getAttribute("stroke"), "#1d4ed8");
  assert.equal(pathEl.getAttribute("stroke-width"), "2");
  assert.equal(pathEl.getAttribute("opacity"), "0.8");

  assert.equal(circleEl.getAttribute("cx"), "12");
  assert.equal(circleEl.getAttribute("cy"), "12");
  assert.equal(circleEl.getAttribute("r"), "6");
  assert.equal(circleEl.getAttribute("fill"), "rgba(255, 128, 0, 0.5)");
  assert.equal(circleEl.getAttribute("stroke"), null);

  assert.equal(rectEl.getAttribute("x"), "2");
  assert.equal(rectEl.getAttribute("y"), "2");
  assert.equal(rectEl.getAttribute("width"), "20");
  assert.equal(rectEl.getAttribute("height"), "16");
  assert.equal(rectEl.getAttribute("rx"), "4");
  assert.equal(rectEl.getAttribute("fill"), "var(--spur-accent)");
  assert.equal(rectEl.getAttribute("stroke"), "#ffffff");
  assert.equal(rectEl.getAttribute("stroke-width"), "1");

  assert.equal(lineEl.getAttribute("x1"), "0");
  assert.equal(lineEl.getAttribute("y1"), "0");
  assert.equal(lineEl.getAttribute("x2"), "24");
  assert.equal(lineEl.getAttribute("y2"), "24");
  assert.equal(lineEl.getAttribute("stroke"), "#22c55e");
  assert.equal(lineEl.getAttribute("stroke-width"), "32", "stroke-width clamped to 32");
  assert.equal(lineEl.getAttribute("opacity"), "1");

  // Switching back to single-path SVG restores default stroke and single <path>
  patchTree(root, v1, { k: "svg", viewBox: "0 0 24 24", svgPath: "M5 12h14" });
  assert.equal(svg.getAttribute("stroke"), "currentColor");
  assert.equal(svg.getAttribute("stroke-width"), "2");
  assert.deepEqual(tags(svg), ["path"]);
  assert.equal(svg.firstChild.getAttribute("d"), "M5 12h14");
});

test("multi-shape SVG security: rejects hostile colors, invalid paths, unknown tags, bad coords", () => {
  const { root } = mount();
  const svg = patchTree(root, null, {
    k: "svg",
    viewBox: "0 0 24 24",
    shapes: [
      { t: "script", d: "alert(1)" },
      { t: "foreignObject", x: 0, y: 0, w: 10, h: 10 },
      { t: "path", d: "M0 0\"><script>alert(1)</script>", fill: "#fff" },
      { t: "circle", x: "12\" onload=\"alert(1)", y: 12, r: 5, fill: "#fff" },
      { t: "circle", x: 12, y: 12, r: -4, fill: "#fff" },
      { t: "rect", x: 0, y: 0, w: -5, h: 10, fill: "#fff" },
      {
        t: "circle",
        x: 10,
        y: 10,
        r: 5,
        fill: "url(javascript:alert(1))",
        stroke: "red; background: url(evil)",
        sw: -5,
        op: 250,
      },
    ],
  });
  assert.equal(svg.childNodes.length, 1, "only the valid-geometry circle survives");
  const c = svg.firstChild;
  assert.equal(c.tagName, "CIRCLE");
  assert.equal(c.getAttribute("fill"), "none", "hostile fill falls back to none");
  assert.equal(c.getAttribute("stroke"), null, "hostile stroke is dropped");
  assert.equal(c.getAttribute("stroke-width"), "0", "negative sw clamped to 0");
  assert.equal(c.getAttribute("opacity"), "1", "over-100 op clamped to 1");
});
