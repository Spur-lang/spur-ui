// Typed `<input type="...">` allowlist and RTL/LTR/auto `dir` attribute tests.
import assert from "node:assert/strict";
import { patchTree } from "../dom.mjs";
import { ALLOWED_DIRS, ALLOWED_INPUT_TYPES } from "../dom_build.mjs";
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
