// Typed `<input type="...">` allowlist and RTL/LTR/auto `dir` attribute tests.
import assert from "node:assert/strict";
import { patchTree } from "../dom.mjs";
import { ALLOWED_DIRS, ALLOWED_INPUT_TYPES, safeRangeBound, safeRangeStep } from "../dom_build.mjs";
import { renderFrameToSsr } from "../ssr.mjs";
import { mount } from "./dom_shim.mjs";

export const cases = [];
const test = (name, fn) => cases.push([name, fn]);

test("inputType: renders allowlisted types and updates cleanly across patches", () => {
  assert.equal(ALLOWED_INPUT_TYPES.size, 11);
  const { root } = mount();
  const el = patchTree(root, null, {
    k: "col",
    c: [
      { k: "input", id: "i-default", value: "plain" },
      { k: "input", id: "i-pw", inputType: "password", value: "secret" },
      { k: "input", id: "i-email", inputType: "email", value: "a@b.c" },
      { k: "input", id: "i-date", inputType: "date", value: "2026-12-31" },
      { k: "input", id: "i-range", inputType: "range", value: "50" },
      { k: "input", id: "i-num", inputType: "number", value: "42" },
      { k: "input", id: "i-search", inputType: "search", value: "q" },
      { k: "input", id: "i-url", inputType: "url", value: "https://example.com" },
      { k: "input", id: "i-tel", inputType: "tel", value: "555-1234" },
      { k: "input", id: "i-time", inputType: "time", value: "09:30" },
      { k: "input", id: "i-color", inputType: "color", value: "#ff0000" },
    ],
  });

  const expected = ["text", "password", "email", "date", "range", "number", "search", "url", "tel", "time", "color"];
  assert.deepEqual(el.childNodes.map((n) => n.getAttribute("type")), expected);

  // Patching password -> text (omitted inputType) resets type back to "text" in place.
  const pwNode = el.childNodes[1];
  patchTree(root, null, {
    k: "col",
    c: [
      { k: "input", id: "i-default", inputType: "email", value: "plain" },
      { k: "input", id: "i-pw", value: "secret" },
    ],
  });
  assert.equal(el.childNodes[0].getAttribute("type"), "email");
  assert.equal(el.childNodes[1], pwNode);
  assert.equal(pwNode.getAttribute("type"), "text");
});

test("inputType: rejects hostile or unknown types back to text (and never touches textarea)", () => {
  const { root } = mount();
  const hostile = ["file", "submit", "hidden", "button", "image", "reset", "checkbox", "radio", "PASSWORD", "", 42, null, "text\" onclick=x"];
  const el = patchTree(root, null, {
    k: "col",
    c: [
      ...hostile.map((t, i) => ({ k: "input", id: `h-${i}`, inputType: t })),
      { k: "textarea", id: "ta", inputType: "password", value: "hi" },
    ],
  });

  for (let i = 0; i < hostile.length; i += 1) {
    assert.equal(el.childNodes[i].getAttribute("type"), "text", `rejects inputType=${String(hostile[i])}`);
  }
  const ta = el.childNodes[hostile.length];
  assert.equal(ta.tagName, "TEXTAREA");
  assert.equal(ta.getAttribute("type"), null);

  // Downgrading a valid typed input to a hostile type resets it to "text".
  const single = patchTree(root, null, { k: "input", id: "dyn", inputType: "password" });
  assert.equal(single.getAttribute("type"), "password");
  patchTree(root, null, { k: "input", id: "dyn", inputType: "file" });
  assert.equal(single.getAttribute("type"), "text");
  patchTree(root, null, { k: "input", id: "dyn", inputType: "submit" });
  assert.equal(single.getAttribute("type"), "text");
});

test("dir: sets rtl/ltr/auto on any element, clears when omitted, and rejects invalid values", () => {
  assert.deepEqual([...ALLOWED_DIRS], ["ltr", "rtl", "auto"]);
  const { root } = mount();
  const el = patchTree(root, null, {
    k: "col",
    dir: "rtl",
    c: [
      { k: "text", text: "مرحبا", dir: "rtl" },
      { k: "text", text: "Hello", dir: "ltr" },
      { k: "input", id: "auto-in", dir: "auto", value: "" },
      { k: "box", id: "plain-box" },
    ],
  });

  assert.equal(el.getAttribute("dir"), "rtl");
  assert.equal(el.childNodes[0].getAttribute("dir"), "rtl");
  assert.equal(el.childNodes[1].getAttribute("dir"), "ltr");
  assert.equal(el.childNodes[2].getAttribute("dir"), "auto");
  assert.equal(el.childNodes[3].hasAttribute("dir"), false);

  // Clearing dir removes the attribute on re-patch.
  patchTree(root, null, {
    k: "col",
    c: [
      { k: "text", text: "مرحبا", dir: "ltr" },
      { k: "text", text: "Hello" },
      { k: "input", id: "auto-in", value: "" },
      { k: "box", id: "plain-box", dir: "auto" },
    ],
  });
  assert.equal(el.hasAttribute("dir"), false);
  assert.equal(el.childNodes[0].getAttribute("dir"), "ltr");
  assert.equal(el.childNodes[1].hasAttribute("dir"), false);
  assert.equal(el.childNodes[2].hasAttribute("dir"), false);
  assert.equal(el.childNodes[3].getAttribute("dir"), "auto");

  // Invalid / hostile dir values are rejected and remove any stale dir attribute.
  for (const bad of ["RTL", "LTR", "ttb", "btt", "", "rtl; onclick=1", "<script>", 123, true, null]) {
    patchTree(root, null, { k: "col", dir: "rtl" });
    assert.equal(el.getAttribute("dir"), "rtl");
    patchTree(root, null, { k: "col", dir: bad });
    assert.equal(el.hasAttribute("dir"), false, `rejects dir=${String(bad)}`);
  }
});

test("range input props: min/max/step render, update, clear, validate, and match SSR", () => {
  assert.equal(safeRangeBound(0), "0");
  assert.equal(safeRangeBound("-12.5"), "-12.5");
  assert.equal(safeRangeBound("1\" onclick=x"), null);
  assert.equal(safeRangeBound(Number.POSITIVE_INFINITY), null);
  assert.equal(safeRangeStep("0.25"), "0.25");
  assert.equal(safeRangeStep("any"), "any");
  assert.equal(safeRangeStep("0"), null);
  assert.equal(safeRangeStep("-5"), null);

  const { root } = mount();
  const el = patchTree(root, null, {
    k: "col",
    c: [
      { k: "input", id: "vol", inputType: "range", min: "0", max: "200", step: "5", value: "150" },
      { k: "input", id: "dec", inputType: "range", min: -1.5, max: 1.5, step: "any", value: "0.5" },
      { k: "input", id: "bad", inputType: "range", min: "nope", max: "1;alert(1)", step: "0", value: "50" },
      { k: "textarea", id: "ta", min: "0", max: "100", step: "1", value: "text" },
    ],
  });

  const vol = el.childNodes[0];
  assert.equal(vol.getAttribute("type"), "range");
  assert.equal(vol.getAttribute("min"), "0");
  assert.equal(vol.getAttribute("max"), "200");
  assert.equal(vol.getAttribute("step"), "5");
  assert.equal(vol.value, "150");

  const dec = el.childNodes[1];
  assert.equal(dec.getAttribute("min"), "-1.5");
  assert.equal(dec.getAttribute("max"), "1.5");
  assert.equal(dec.getAttribute("step"), "any");

  const bad = el.childNodes[2];
  assert.equal(bad.hasAttribute("min"), false);
  assert.equal(bad.hasAttribute("max"), false);
  assert.equal(bad.hasAttribute("step"), false);

  const ta = el.childNodes[3];
  assert.equal(ta.hasAttribute("min"), false);
  assert.equal(ta.hasAttribute("max"), false);
  assert.equal(ta.hasAttribute("step"), false);

  // Updating and clearing bounds in place preserves element identity.
  patchTree(root, null, {
    k: "col",
    c: [
      { k: "input", id: "vol", inputType: "range", min: "10", max: "300", value: "250" },
    ],
  });
  assert.equal(el.childNodes[0], vol);
  assert.equal(vol.getAttribute("min"), "10");
  assert.equal(vol.getAttribute("max"), "300");
  assert.equal(vol.hasAttribute("step"), false);
  assert.equal(vol.value, "250");

  // SSR emits min, max, step before value and strips hostile bounds.
  const ssr = renderFrameToSsr({
    v: 1,
    title: "Range SSR",
    tree: {
      k: "col",
      c: [
        { k: "input", id: "vol", inputType: "range", min: "0", max: "500", step: "10", value: "250" },
        { k: "input", id: "bad", inputType: "range", min: "<x>", max: "Infinity", step: "-1", value: "10" },
      ],
    },
    cmds: [],
  });
  assert.match(ssr.html, /type="range"[^>]*min="0" max="500" step="10" value="250"/);
  assert.equal(ssr.html.includes("<x>"), false);
  assert.equal(ssr.html.includes("Infinity"), false);
});
