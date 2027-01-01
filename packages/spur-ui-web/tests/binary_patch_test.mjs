// Standalone Node test suite for packages/spur-ui-web/binary_patch.mjs (zero npm deps).
// Run: node packages/spur-ui-web/tests/binary_patch_test.mjs
import assert from "node:assert/strict";
import { ATTR, KIND_BY_ID, OP, createBinaryPatcher, decodeBinaryFrame, decodeBinaryPatch } from "../binary_patch.mjs";
import { mount, tags } from "./dom_shim.mjs";

const utf8Encoder = new TextEncoder();

/** Minimal little-endian SPURBP01 encoder mirroring src/ui/diff.spur::encodePatchBinary. */
function encodeOps(ops) {
  const chunks = [];
  const pushU8 = (v) => chunks.push(Uint8Array.of(v & 0xff));
  const pushU16 = (v) => chunks.push(Uint8Array.of(v & 0xff, (v >>> 8) & 0xff));
  const pushU32 = (v) => chunks.push(Uint8Array.of(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff));
  const pushStr = (s) => {
    const b = utf8Encoder.encode(s ?? "");
    pushU32(b.byteLength);
    if (b.byteLength > 0) chunks.push(b);
  };

  // 8-byte header ("SPBP" + u16 version=1 + u16 flags=0) + u32 opCount
  chunks.push(Uint8Array.of(0x53, 0x50, 0x42, 0x50));
  pushU16(1);
  pushU16(0);
  pushU32(ops.length);

  for (const op of ops) {
    pushU8(op.op);
    switch (op.op) {
      case OP.CREATE_NODE:
        pushU32(op.nodeId);
        pushU8(op.kindId);
        pushStr(op.key);
        pushStr(op.id);
        pushStr(op.text);
        pushStr(op.href);
        pushStr(op.src);
        pushStr(op.alt);
        pushStr(op.placeholder);
        pushStr(op.value);
        pushU8(op.flags ?? 0);
        pushU8(op.level ?? 0);
        pushStr(op.aria);
        pushStr(op.styleJson);
        break;
      case OP.SET_TEXT:
        pushU32(op.nodeId);
        pushStr(op.text);
        break;
      case OP.SET_VALUE:
        pushU32(op.nodeId);
        pushStr(op.value);
        break;
      case OP.SET_FLAGS:
        pushU32(op.nodeId);
        pushU8(op.flags);
        break;
      case OP.SET_ATTR:
        pushU32(op.nodeId);
        pushU8(op.attrId);
        pushStr(op.val);
        break;
      case OP.SET_STYLE:
        pushU32(op.nodeId);
        pushStr(op.styleJson);
        break;
      case OP.APPEND_CHILD:
        pushU32(op.parentId);
        pushU32(op.childId);
        break;
      case OP.INSERT_BEFORE:
        pushU32(op.parentId);
        pushU32(op.childId);
        pushU32(op.beforeId);
        break;
      case OP.REMOVE_NODE:
        pushU32(op.nodeId);
        break;
      case OP.SET_ROOT:
        pushU32(op.rootId);
        break;
      case OP.SET_SX:
        pushU32(op.nodeId);
        pushStr(op.sxJson);
        break;
      case OP.SET_A11Y:
        pushU32(op.nodeId);
        pushStr(op.a11yJson);
        break;
      case OP.SET_SVG:
        pushU32(op.nodeId);
        pushStr(op.viewBox);
        pushStr(op.svgPath);
        pushStr(op.shapesJson);
        break;
      case OP.SET_EV_MASK:
        pushU32(op.nodeId);
        pushU8(op.eventMask);
        break;
      default:
        throw new Error(`unexpected op: ${op.op}`);
    }
  }
  const total = chunks.reduce((n, c) => n + c.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

const KIND_ID = Object.fromEntries(KIND_BY_ID.map((k, i) => [k, i]));
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test("initial mount: CreateNode + AppendChild + SetRoot", () => {
  const { doc, root } = mount();
  const patcher = createBinaryPatcher(root, { doc });
  const bin = encodeOps([
    { op: OP.CREATE_NODE, nodeId: 0, kindId: KIND_ID.col, styleJson: '{"surface":"card","pad":"lg"}' },
    { op: OP.CREATE_NODE, nodeId: 1, kindId: KIND_ID.heading, text: "Welcome", level: 1 },
    { op: OP.CREATE_NODE, nodeId: 2, kindId: KIND_ID.button, id: "go", text: "Start", styleJson: '{"tone":"accent"}' },
    { op: OP.APPEND_CHILD, parentId: 0, childId: 1 },
    { op: OP.APPEND_CHILD, parentId: 0, childId: 2 },
    { op: OP.SET_ROOT, rootId: 0 },
  ]);

  const res = patcher.applyBinaryPatch(bin);
  assert.deepEqual(res, { opCount: 6, nodeCount: 3 });
  assert.equal(tags(root).join(","), "div");
  const col = root.firstChild;
  assert.equal(col.className, "spur-col spur-surface-card spur-pad-4");
  assert.deepEqual(tags(col), ["h1", "button"]);
  assert.equal(col.childNodes[0].textContent, "Welcome");
  assert.equal(col.childNodes[1].getAttribute("data-spur-id"), "go");
  assert.equal(col.childNodes[1].className, "spur-btn spur-tone-accent");
  assert.equal(col.childNodes[1].textContent, "Start");
});

test("O(1) SetText, SetValue, SetFlags, SetAttr, SetStyle preserve element identity", () => {
  const { doc, root } = mount();
  const patcher = createBinaryPatcher(root, { doc });
  patcher.applyBinaryPatch(encodeOps([
    { op: OP.CREATE_NODE, nodeId: 0, kindId: KIND_ID.col },
    { op: OP.CREATE_NODE, nodeId: 1, kindId: KIND_ID.text, text: "old" },
    { op: OP.CREATE_NODE, nodeId: 2, kindId: KIND_ID.input, id: "q", value: "a", placeholder: "Type..." },
    { op: OP.CREATE_NODE, nodeId: 3, kindId: KIND_ID.toggle, id: "dark", text: "Dark", flags: 0 },
    { op: OP.CREATE_NODE, nodeId: 4, kindId: KIND_ID.link, href: "/v1", text: "Docs" },
    { op: OP.CREATE_NODE, nodeId: 5, kindId: KIND_ID.image, src: "/a.png", alt: "A" },
    { op: OP.APPEND_CHILD, parentId: 0, childId: 1 },
    { op: OP.APPEND_CHILD, parentId: 0, childId: 2 },
    { op: OP.APPEND_CHILD, parentId: 0, childId: 3 },
    { op: OP.APPEND_CHILD, parentId: 0, childId: 4 },
    { op: OP.APPEND_CHILD, parentId: 0, childId: 5 },
    { op: OP.SET_ROOT, rootId: 0 },
  ]));

  const textEl = patcher.getNode(1);
  const inputEl = patcher.getNode(2);
  const toggleEl = patcher.getNode(3);
  const linkEl = patcher.getNode(4);
  const imgEl = patcher.getNode(5);
  inputEl.focus();

  const res = patcher.applyBinaryPatch(encodeOps([
    { op: OP.SET_TEXT, nodeId: 1, text: "new UTF-8 🚀" },
    { op: OP.SET_VALUE, nodeId: 2, value: "hello" },
    { op: OP.SET_FLAGS, nodeId: 2, flags: 2 }, // disabled=true
    { op: OP.SET_ATTR, nodeId: 2, attrId: ATTR.PLACEHOLDER, val: "Search" },
    { op: OP.SET_ATTR, nodeId: 2, attrId: ATTR.ARIA, val: "Search box" },
    { op: OP.SET_FLAGS, nodeId: 3, flags: 1 }, // checked=true
    { op: OP.SET_ATTR, nodeId: 4, attrId: ATTR.HREF, val: "https://spur.dev/docs" },
    { op: OP.SET_ATTR, nodeId: 4, attrId: ATTR.ID, val: "docs-link" },
    { op: OP.SET_ATTR, nodeId: 5, attrId: ATTR.SRC, val: "/b.png" },
    { op: OP.SET_ATTR, nodeId: 5, attrId: ATTR.ALT, val: "B" },
    { op: OP.SET_STYLE, nodeId: 1, styleJson: '{"tone":"success","weight":"bold"}' },
  ]));

  assert.equal(res.opCount, 11);
  assert.equal(patcher.getNode(1), textEl, "element identity preserved");
  assert.equal(textEl.textContent, "new UTF-8 🚀");
  assert.equal(textEl.className, "spur-text spur-tone-success spur-weight-bold");
  assert.equal(inputEl.value, "hello");
  assert.equal(inputEl.disabled, true);
  assert.equal(inputEl.getAttribute("placeholder"), "Search");
  assert.equal(inputEl.getAttribute("aria-label"), "Search box");
  assert.equal(doc.activeElement, inputEl, "focus preserved");
  assert.equal(toggleEl.firstChild.checked, true);
  assert.equal(toggleEl.firstChild.disabled, false);
  assert.equal(linkEl.getAttribute("href"), "https://spur.dev/docs");
  assert.equal(linkEl.getAttribute("rel"), "noopener noreferrer");
  assert.equal(linkEl.getAttribute("data-spur-id"), "docs-link");
  assert.equal(imgEl.getAttribute("src"), "/b.png");
  assert.equal(imgEl.getAttribute("alt"), "B");
});

test("InsertBefore reorder and RemoveNode subtree cleanup", () => {
  const { doc, root } = mount();
  const patcher = createBinaryPatcher(root, { doc });
  patcher.applyBinaryPatch(encodeOps([
    { op: OP.CREATE_NODE, nodeId: 0, kindId: KIND_ID.col },
    { op: OP.CREATE_NODE, nodeId: 1, kindId: KIND_ID.text, key: "a", text: "A" },
    { op: OP.CREATE_NODE, nodeId: 2, kindId: KIND_ID.box, key: "b" },
    { op: OP.CREATE_NODE, nodeId: 3, kindId: KIND_ID.text, text: "nested" },
    { op: OP.APPEND_CHILD, parentId: 2, childId: 3 },
    { op: OP.CREATE_NODE, nodeId: 4, kindId: KIND_ID.text, key: "c", text: "C" },
    { op: OP.APPEND_CHILD, parentId: 0, childId: 1 },
    { op: OP.APPEND_CHILD, parentId: 0, childId: 2 },
    { op: OP.APPEND_CHILD, parentId: 0, childId: 4 },
    { op: OP.SET_ROOT, rootId: 0 },
  ]));
  assert.equal(patcher.nodeCount, 5);

  const elA = patcher.getNode(1);
  const elC = patcher.getNode(4);
  const res = patcher.applyBinaryPatch(encodeOps([
    { op: OP.REMOVE_NODE, nodeId: 2 }, // removes box #2 AND nested child #3 from map
    { op: OP.INSERT_BEFORE, parentId: 0, childId: 4, beforeId: 1 },
    { op: OP.CREATE_NODE, nodeId: 5, kindId: KIND_ID.text, key: "d", text: "D" },
    { op: OP.APPEND_CHILD, parentId: 0, childId: 5 },
  ]));

  assert.deepEqual(res, { opCount: 4, nodeCount: 4 });
  assert.equal(patcher.getNode(2), null);
  assert.equal(patcher.getNode(3), null, "removed subtree descendants evicted from map");
  const col = root.firstChild;
  assert.equal(col.childNodes.length, 3);
  assert.equal(col.childNodes[0], elC);
  assert.equal(col.childNodes[1], elA);
  assert.equal(col.childNodes[2].textContent, "D");
});

test("fail-closed: rejects bad magic, unsupported version, truncated buffers, and trailing bytes", () => {
  const valid = encodeOps([{ op: OP.SET_TEXT, nodeId: 1, text: "hi" }]);

  // Bad magic
  const badMagic = valid.slice();
  badMagic[0] = 0x58;
  assert.throws(() => decodeBinaryPatch(badMagic), /magic/i);

  // Unsupported version
  const badVer = valid.slice();
  badVer[4] = 2;
  assert.throws(() => decodeBinaryPatch(badVer), /version/i);

  // Unsupported header flags
  const badFlags = valid.slice();
  badFlags[6] = 1;
  assert.throws(() => decodeBinaryPatch(badFlags), /flags/i);

  // Truncated at every prefix
  for (let len = 0; len < valid.byteLength; len += 1) {
    assert.throws(() => decodeBinaryPatch(valid.subarray(0, len)), /truncated|exceeds/i);
  }

  // Trailing byte
  const trailing = new Uint8Array(valid.byteLength + 1);
  trailing.set(valid);
  assert.throws(() => decodeBinaryPatch(trailing), /trailing/i);

  // Invalid opcode
  const badOp = encodeOps([{ op: OP.REMOVE_NODE, nodeId: 1 }]);
  badOp[12] = 99;
  assert.throws(() => decodeBinaryPatch(badOp), /opcode/i);

  // Zero-copy subarray with non-zero byteOffset works cleanly
  const padded = new Uint8Array(valid.byteLength + 6);
  padded.set(valid, 3);
  const sliced = padded.subarray(3, 3 + valid.byteLength);
  const decoded = decodeBinaryPatch(sliced);
  assert.equal(decoded.version, 1);
  assert.equal(decoded.ops.length, 1);
  assert.equal(decoded.ops[0].text, "hi");
});

test("safety: rejects unsafe javascript: href and data: src in CreateNode and SetAttr", () => {
  const { doc, root } = mount();
  const patcher = createBinaryPatcher(root, { doc });
  patcher.applyBinaryPatch(encodeOps([
    { op: OP.CREATE_NODE, nodeId: 0, kindId: KIND_ID.col },
    { op: OP.CREATE_NODE, nodeId: 1, kindId: KIND_ID.link, href: "https://ok.test/", text: "Link" },
    { op: OP.CREATE_NODE, nodeId: 2, kindId: KIND_ID.image, src: "data:text/html,<script>alert(1)</script>", alt: "x" },
    { op: OP.APPEND_CHILD, parentId: 0, childId: 1 },
    { op: OP.APPEND_CHILD, parentId: 0, childId: 2 },
    { op: OP.SET_ROOT, rootId: 0 },
  ]));

  const linkEl = patcher.getNode(1);
  const imgEl = patcher.getNode(2);
  assert.equal(linkEl.getAttribute("href"), "https://ok.test/");
  assert.equal(linkEl.getAttribute("rel"), "noopener noreferrer");
  assert.equal(imgEl.hasAttribute("src"), false, "unsafe data: src rejected on CreateNode");

  // Mutating href to javascript: via SetAttr strips href and rel
  patcher.applyBinaryPatch(encodeOps([
    { op: OP.SET_ATTR, nodeId: 1, attrId: ATTR.HREF, val: "javascript:alert(1)" },
    { op: OP.SET_ATTR, nodeId: 2, attrId: ATTR.SRC, val: "javascript:alert(2)" },
  ]));
  assert.equal(linkEl.hasAttribute("href"), false, "unsafe javascript: href rejected in SetAttr");
  assert.equal(linkEl.hasAttribute("rel"), false, "rel cleared when href becomes unsafe");
  assert.equal(imgEl.hasAttribute("src"), false, "unsafe javascript: src rejected in SetAttr");
});

test("cross-language wire format compatibility with src/ui/diff.spur exact bytes", () => {
  // Exact byte sequence produced by src/ui/diff.spur::encodePatchBinary for:
  //   SetText(nodeId: 26, text: "updated!")
  // Header: "SPBP" (53 50 42 50) | ver=1 LE (01 00) | flags=0 (00 00) | opCount=1 LE (01 00 00 00)
  // Op 0:   tag=2 (02) | nodeId=26 LE (1a 00 00 00) | len=8 LE (08 00 00 00) | "updated!"
  const expectedBytes = Uint8Array.of(
    0x53, 0x50, 0x42, 0x50,
    0x01, 0x00,
    0x00, 0x00,
    0x01, 0x00, 0x00, 0x00,
    0x02,
    0x1a, 0x00, 0x00, 0x00,
    0x08, 0x00, 0x00, 0x00,
    0x75, 0x70, 0x64, 0x61, 0x74, 0x65, 0x64, 0x21,
  );
  const encoded = encodeOps([{ op: OP.SET_TEXT, nodeId: 26, text: "updated!" }]);
  assert.deepEqual(encoded, expectedBytes);

  const decoded = decodeBinaryPatch(expectedBytes.buffer);
  assert.equal(decoded.version, 1);
  assert.equal(decoded.ops.length, 1);
  assert.deepEqual(decoded.ops[0], { op: 2, tag: "SetText", nodeId: 26, text: "updated!" });
});

/** Minimal little-endian SPBF v1 frame encoder mirroring src/ui/diff_codec.spur::encodeBinaryFrame. */
function encodeFrame({ title = "", hasState = false, state = "", cmds = [], patchBytes }) {
  const chunks = [];
  const pushU16 = (v) => chunks.push(Uint8Array.of(v & 0xff, (v >>> 8) & 0xff));
  const pushU32 = (v) => chunks.push(Uint8Array.of(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff));
  const pushStr = (s) => {
    const b = utf8Encoder.encode(s ?? "");
    pushU32(b.byteLength);
    if (b.byteLength > 0) chunks.push(b);
  };
  chunks.push(Uint8Array.of(0x53, 0x50, 0x42, 0x46)); // "SPBF"
  pushU16(1);
  pushU16(hasState ? 1 : 0);
  pushStr(title);
  pushStr(hasState ? state : "");
  pushStr(JSON.stringify(cmds));
  pushU32(patchBytes.byteLength);
  chunks.push(patchBytes);
  const total = chunks.reduce((n, c) => n + c.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

test("all 27 NodeKinds: inline rich text (span, strong, em, inline_code) and code tokens", () => {
  assert.equal(KIND_BY_ID.length, 27);
  assert.deepEqual(KIND_BY_ID.slice(22), ["svg", "span", "strong", "em", "inline_code"]);

  const { doc, root } = mount();
  const patcher = createBinaryPatcher(root, { doc });
  patcher.applyBinaryPatch(encodeOps([
    { op: OP.CREATE_NODE, nodeId: 0, kindId: KIND_ID.col },
    { op: OP.CREATE_NODE, nodeId: 1, kindId: KIND_ID.text, text: "" },
    { op: OP.CREATE_NODE, nodeId: 2, kindId: KIND_ID.span, text: "Hello " },
    { op: OP.CREATE_NODE, nodeId: 3, kindId: KIND_ID.strong, text: "bold" },
    { op: OP.CREATE_NODE, nodeId: 4, kindId: KIND_ID.em, text: " italic " },
    { op: OP.CREATE_NODE, nodeId: 5, kindId: KIND_ID.inline_code, text: "x()" },
    { op: OP.APPEND_CHILD, parentId: 1, childId: 2 },
    { op: OP.APPEND_CHILD, parentId: 1, childId: 3 },
    { op: OP.APPEND_CHILD, parentId: 1, childId: 4 },
    { op: OP.APPEND_CHILD, parentId: 1, childId: 5 },
    { op: OP.CREATE_NODE, nodeId: 6, kindId: KIND_ID.code, text: "" },
    { op: OP.CREATE_NODE, nodeId: 7, kindId: KIND_ID.span, text: "let" },
    { op: OP.APPEND_CHILD, parentId: 6, childId: 7 },
    { op: OP.APPEND_CHILD, parentId: 0, childId: 1 },
    { op: OP.APPEND_CHILD, parentId: 0, childId: 6 },
    { op: OP.SET_ROOT, rootId: 0 },
  ]));

  const p = patcher.getNode(1);
  assert.deepEqual(tags(p), ["span", "strong", "em", "code"]);
  assert.equal(p.textContent, "Hello bold italic x()");
  assert.equal(patcher.getNode(5).className, "spur-inline-code");
  const pre = patcher.getNode(6);
  assert.equal(pre.firstChild.tagName, "CODE");
  assert.equal(pre.firstChild.childNodes[0].tagName, "SPAN");
  assert.equal(pre.firstChild.childNodes[0].textContent, "let");
});

test("readOnly flag (bit 3), inputType (attr 7), dir (attr 8), and SetEvMask (op 14)", () => {
  const { doc, root } = mount();
  const patcher = createBinaryPatcher(root, { doc });
  patcher.applyBinaryPatch(encodeOps([
    { op: OP.CREATE_NODE, nodeId: 0, kindId: KIND_ID.col },
    { op: OP.CREATE_NODE, nodeId: 1, kindId: KIND_ID.input, id: "pw", flags: 8 },
    { op: OP.SET_ATTR, nodeId: 1, attrId: ATTR.INPUT_TYPE, val: "password" },
    { op: OP.SET_ATTR, nodeId: 1, attrId: ATTR.DIR, val: "rtl" },
    { op: OP.SET_EV_MASK, nodeId: 1, eventMask: 15 },
    { op: OP.APPEND_CHILD, parentId: 0, childId: 1 },
    { op: OP.SET_ROOT, rootId: 0 },
  ]));

  const inp = patcher.getNode(1);
  assert.equal(inp.readOnly, true);
  assert.equal(inp.getAttribute("readonly"), "");
  assert.equal(inp.getAttribute("type"), "password");
  assert.equal(inp.getAttribute("dir"), "rtl");
  assert.equal(inp.getAttribute("data-spur-ev"), "15");

  // Mutate and test allowlist fallback + clearing
  patcher.applyBinaryPatch(encodeOps([
    { op: OP.SET_FLAGS, nodeId: 1, flags: 0 },
    { op: OP.SET_ATTR, nodeId: 1, attrId: ATTR.INPUT_TYPE, val: "file" },
    { op: OP.SET_ATTR, nodeId: 1, attrId: ATTR.DIR, val: "bogus" },
    { op: OP.SET_EV_MASK, nodeId: 1, eventMask: 0 },
  ]));
  assert.equal(inp.readOnly, false);
  assert.equal(inp.hasAttribute("readonly"), false);
  assert.equal(inp.getAttribute("type"), "text", "disallowed inputType falls back to text");
  assert.equal(inp.hasAttribute("dir"), false, "disallowed dir cleared");
  assert.equal(inp.hasAttribute("data-spur-ev"), false, "zero event mask clears data-spur-ev");

  // Out-of-range eventMask and flags rejected
  const badMask = encodeOps([{ op: OP.SET_EV_MASK, nodeId: 1, eventMask: 16 }]);
  assert.throws(() => decodeBinaryPatch(badMask), /event mask/i);
  const badFlags = encodeOps([{ op: OP.SET_FLAGS, nodeId: 1, flags: 64 }]);
  assert.throws(() => decodeBinaryPatch(badFlags), /flags/i);
});

test("range input min/max/step (attrs 9, 10, 11) apply, validate, clear, and reject invalid attrId", () => {
  const { doc, root } = mount();
  const patcher = createBinaryPatcher(root, { doc });
  patcher.applyBinaryPatch(encodeOps([
    { op: OP.CREATE_NODE, nodeId: 0, kindId: KIND_ID.col },
    { op: OP.CREATE_NODE, nodeId: 1, kindId: KIND_ID.input, id: "slider", value: "250" },
    { op: OP.SET_ATTR, nodeId: 1, attrId: ATTR.INPUT_TYPE, val: "range" },
    { op: OP.SET_ATTR, nodeId: 1, attrId: ATTR.MIN, val: "0" },
    { op: OP.SET_ATTR, nodeId: 1, attrId: ATTR.MAX, val: "500" },
    { op: OP.SET_ATTR, nodeId: 1, attrId: ATTR.STEP, val: "5" },
    { op: OP.APPEND_CHILD, parentId: 0, childId: 1 },
    { op: OP.SET_ROOT, rootId: 0 },
  ]));

  const slider = patcher.getNode(1);
  assert.equal(slider.getAttribute("type"), "range");
  assert.equal(slider.getAttribute("min"), "0");
  assert.equal(slider.getAttribute("max"), "500");
  assert.equal(slider.getAttribute("step"), "5");
  assert.equal(slider.value, "250");

  // Update, allow "any" step, and reject hostile values (clearing attribute).
  patcher.applyBinaryPatch(encodeOps([
    { op: OP.SET_ATTR, nodeId: 1, attrId: ATTR.MIN, val: "-10.5" },
    { op: OP.SET_ATTR, nodeId: 1, attrId: ATTR.MAX, val: "10\" onclick=x" },
    { op: OP.SET_ATTR, nodeId: 1, attrId: ATTR.STEP, val: "any" },
  ]));
  assert.equal(slider.getAttribute("min"), "-10.5");
  assert.equal(slider.hasAttribute("max"), false);
  assert.equal(slider.getAttribute("step"), "any");

  // Clear bounds cleanly
  patcher.applyBinaryPatch(encodeOps([
    { op: OP.SET_ATTR, nodeId: 1, attrId: ATTR.MIN, val: "" },
    { op: OP.SET_ATTR, nodeId: 1, attrId: ATTR.STEP, val: "0" },
  ]));
  assert.equal(slider.hasAttribute("min"), false);
  assert.equal(slider.hasAttribute("step"), false);

  const badAttr = encodeOps([{ op: OP.SET_ATTR, nodeId: 1, attrId: 12, val: "1" }]);
  assert.throws(() => decodeBinaryPatch(badAttr), /invalid attr id/i);
});

test("link reload (bit 4) and newTab (bit 5) flags in CreateNode and SetFlags", () => {
  const { doc, root } = mount();
  const patcher = createBinaryPatcher(root, { doc });
  patcher.applyBinaryPatch(encodeOps([
    { op: OP.CREATE_NODE, nodeId: 0, kindId: KIND_ID.col },
    { op: OP.CREATE_NODE, nodeId: 1, kindId: KIND_ID.link, href: "/install.sh", text: "Install", flags: 16 },
    { op: OP.CREATE_NODE, nodeId: 2, kindId: KIND_ID.link, href: "/docs/", text: "Docs", flags: 32 },
    { op: OP.CREATE_NODE, nodeId: 3, kindId: KIND_ID.link, href: "https://spur.dev", text: "Spur", flags: 48 },
    { op: OP.APPEND_CHILD, parentId: 0, childId: 1 },
    { op: OP.APPEND_CHILD, parentId: 0, childId: 2 },
    { op: OP.APPEND_CHILD, parentId: 0, childId: 3 },
    { op: OP.SET_ROOT, rootId: 0 },
  ]));

  const l1 = patcher.getNode(1);
  const l2 = patcher.getNode(2);
  const l3 = patcher.getNode(3);
  assert.equal(l1.getAttribute("data-spur-reload"), "1");
  assert.equal(l1.hasAttribute("target"), false);
  assert.equal(l1.hasAttribute("rel"), false);

  assert.equal(l2.hasAttribute("data-spur-reload"), false);
  assert.equal(l2.getAttribute("target"), "_blank");
  assert.equal(l2.getAttribute("rel"), "noopener noreferrer");

  assert.equal(l3.getAttribute("data-spur-reload"), "1");
  assert.equal(l3.getAttribute("target"), "_blank");
  assert.equal(l3.getAttribute("rel"), "noopener noreferrer");

  // Mutate flags via SetFlags: swap reload/newTab and clear
  patcher.applyBinaryPatch(encodeOps([
    { op: OP.SET_FLAGS, nodeId: 1, flags: 32 },
    { op: OP.SET_FLAGS, nodeId: 2, flags: 0 },
    { op: OP.SET_FLAGS, nodeId: 3, flags: 0 },
  ]));
  assert.equal(l1.hasAttribute("data-spur-reload"), false);
  assert.equal(l1.getAttribute("target"), "_blank");
  assert.equal(l1.getAttribute("rel"), "noopener noreferrer");

  assert.equal(l2.hasAttribute("target"), false);
  assert.equal(l2.hasAttribute("rel"), false);

  assert.equal(l3.hasAttribute("data-spur-reload"), false);
  assert.equal(l3.hasAttribute("target"), false);
  assert.equal(l3.getAttribute("rel"), "noopener noreferrer", "https:// link retains rel even when newTab cleared");
});

test("SetSx (op 11) injects scoped CSS rules and composes with SetStyle", () => {
  const { doc, root } = mount();
  const patcher = createBinaryPatcher(root, { doc });
  patcher.applyBinaryPatch(encodeOps([
    { op: OP.CREATE_NODE, nodeId: 0, kindId: KIND_ID.box, styleJson: '{"pad":"sm"}' },
    { op: OP.SET_SX, nodeId: 0, sxJson: '{"base":{"bg":"#112233","radiusPx":12},"hover":{"opacity":80}}' },
    { op: OP.SET_ROOT, rootId: 0 },
  ]));

  const box = patcher.getNode(0);
  const classes = box.className.split(" ");
  assert.ok(classes.includes("spur-box"));
  assert.ok(classes.includes("spur-pad-2"));
  const sxCls = classes.find((c) => c.startsWith("spur-x-"));
  assert.ok(sxCls, "SetSx adds scoped spur-x-* class");
  const styleEl = doc.head.querySelector('style[data-spur-custom-styles="1"]');
  assert.ok(styleEl, "managed <style> sheet created in doc.head");
  assert.match(styleEl.textContent, new RegExp(`\\.${sxCls}\\{background-color:#112233;border-radius:12px\\}`));
  assert.match(styleEl.textContent, new RegExp(`\\.${sxCls}:hover\\{opacity:0\\.8\\}`));

  // SetStyle preserves sx class; SetSx("") clears it
  patcher.applyBinaryPatch(encodeOps([{ op: OP.SET_STYLE, nodeId: 0, styleJson: '{"tone":"accent"}' }]));
  assert.ok(box.className.includes(sxCls), "SetStyle preserves custom sx class");
  assert.ok(box.className.includes("spur-tone-accent"));
  patcher.applyBinaryPatch(encodeOps([{ op: OP.SET_SX, nodeId: 0, sxJson: "" }]));
  assert.equal(box.className.includes("spur-x-"), false, "empty SetSx clears custom class");
});

test("SetA11y (op 12) applies ARIA attributes and runs syncReferencedA11yIds", () => {
  const { doc, root } = mount();
  const patcher = createBinaryPatcher(root, { doc });
  patcher.applyBinaryPatch(encodeOps([
    { op: OP.CREATE_NODE, nodeId: 0, kindId: KIND_ID.col },
    { op: OP.CREATE_NODE, nodeId: 1, kindId: KIND_ID.input, id: "combo" },
    { op: OP.SET_A11Y, nodeId: 1, a11yJson: '{"role":"combobox","expanded":true,"controls":"list-1","describedBy":"help-1"}' },
    { op: OP.CREATE_NODE, nodeId: 2, kindId: KIND_ID.box, id: "list-1" },
    { op: OP.CREATE_NODE, nodeId: 3, kindId: KIND_ID.text, id: "help-1", text: "Pick one" },
    { op: OP.APPEND_CHILD, parentId: 0, childId: 1 },
    { op: OP.APPEND_CHILD, parentId: 0, childId: 2 },
    { op: OP.APPEND_CHILD, parentId: 0, childId: 3 },
    { op: OP.SET_ROOT, rootId: 0 },
  ]));

  const combo = patcher.getNode(1);
  const listEl = patcher.getNode(2);
  const helpEl = patcher.getNode(3);
  assert.equal(combo.getAttribute("role"), "combobox");
  assert.equal(combo.getAttribute("aria-expanded"), "true");
  assert.equal(combo.getAttribute("aria-controls"), "list-1");
  assert.equal(combo.getAttribute("aria-describedby"), "help-1");
  assert.equal(combo.getAttribute("id"), "combo");
  assert.equal(listEl.getAttribute("id"), "list-1", "referenced target synced with DOM id");
  assert.equal(helpEl.getAttribute("id"), "help-1", "describedBy target synced with DOM id");

  // Clearing a11y removes ARIA attrs and releases synced referenced IDs
  patcher.applyBinaryPatch(encodeOps([{ op: OP.SET_A11Y, nodeId: 1, a11yJson: "" }]));
  assert.equal(combo.hasAttribute("role"), false);
  assert.equal(combo.hasAttribute("id"), false);
  assert.equal(listEl.hasAttribute("id"), false);
  assert.equal(helpEl.hasAttribute("id"), false);
});

test("SetSvg (op 13) renders validated single-path and multi-shape SVG elements via createElementNS", () => {
  const { doc, root } = mount();
  const patcher = createBinaryPatcher(root, { doc });
  const shapesJson = JSON.stringify([
    { t: "circle", x: 12, y: 12, r: 8, fill: "#3b82f6", stroke: "#ffffff", sw: 2, op: 50 },
    { t: "rect", x: 2, y: 2, w: 20, h: 10, rx: 3, fill: "none", stroke: "var(--spur-accent)", sw: 1 },
    { t: "line", x: 0, y: 0, x2: 24, y2: 24, stroke: "#111111", sw: 2 },
    { t: "path", d: "M1 1 L10 10", fill: "none", stroke: "#222222" },
    { t: "path", d: "M0 0; alert(1)" }, // rejected by SVG_PATH_RE
  ]);

  patcher.applyBinaryPatch(encodeOps([
    { op: OP.CREATE_NODE, nodeId: 0, kindId: KIND_ID.svg, aria: "Chart icon" },
    { op: OP.SET_SVG, nodeId: 0, viewBox: "0 0 24 24", svgPath: "", shapesJson },
    { op: OP.SET_ROOT, rootId: 0 },
  ]));

  const svgEl = patcher.getNode(0);
  assert.equal(svgEl.namespaceURI, "http://www.w3.org/2000/svg");
  assert.equal(svgEl.getAttribute("viewBox"), "0 0 24 24");
  assert.equal(svgEl.getAttribute("aria-label"), "Chart icon");
  assert.equal(svgEl.hasAttribute("aria-hidden"), false);
  assert.deepEqual(tags(svgEl), ["circle", "rect", "line", "path"], "invalid path shape skipped");
  assert.equal(svgEl.childNodes[0].namespaceURI, "http://www.w3.org/2000/svg");
  assert.equal(svgEl.childNodes[0].getAttribute("fill"), "#3b82f6");
  assert.equal(svgEl.childNodes[0].getAttribute("opacity"), "0.5");
  assert.equal(svgEl.childNodes[1].getAttribute("rx"), "3");

  // Switch back to single-path mode and validate bad viewBox fallback
  patcher.applyBinaryPatch(encodeOps([
    { op: OP.SET_SVG, nodeId: 0, viewBox: "bad", svgPath: "M4 12h16", shapesJson: "" },
  ]));
  assert.equal(svgEl.getAttribute("viewBox"), "0 0 24 24");
  assert.deepEqual(tags(svgEl), ["path"]);
  assert.equal(svgEl.firstChild.getAttribute("d"), "M4 12h16");
});

test("decodeBinaryFrame decodes SPBF v1 envelope and fails closed on corruption", () => {
  const patch = encodeOps([{ op: OP.SET_TEXT, nodeId: 1, text: "hi" }]);
  const frameBytes = encodeFrame({
    title: "Dashboard",
    hasState: true,
    state: "s=7",
    cmds: [{ k: "kv_set", id: "c1", key: "k", value: "v" }],
    patchBytes: patch,
  });

  const frame = decodeBinaryFrame(frameBytes);
  assert.equal(frame.version, 1);
  assert.equal(frame.title, "Dashboard");
  assert.equal(frame.hasState, true);
  assert.equal(frame.state, "s=7");
  assert.deepEqual(frame.cmds, [{ k: "kv_set", id: "c1", key: "k", value: "v" }]);
  assert.deepEqual(frame.patchBytes, patch);
  assert.equal(decodeBinaryPatch(frame.patchBytes).ops[0].text, "hi");

  // Fail closed
  const badMagic = frameBytes.slice();
  badMagic[3] = 0x50;
  assert.throws(() => decodeBinaryFrame(badMagic), /magic/i);
  const badFlags = frameBytes.slice();
  badFlags[6] = 2;
  assert.throws(() => decodeBinaryFrame(badFlags), /flags/i);
  const trailing = new Uint8Array(frameBytes.byteLength + 1);
  trailing.set(frameBytes);
  assert.throws(() => decodeBinaryFrame(trailing), /trailing/i);
});

test("binary patch image loading/decoding: .svg uses eager + sync, raster keeps lazy + async", () => {
  const { doc, root } = mount();
  const patcher = createBinaryPatcher(root, doc);
  patcher.applyBinaryPatch(encodeOps([
    { op: OP.CREATE_NODE, nodeId: 0, kindId: KIND_ID.col },
    { op: OP.CREATE_NODE, nodeId: 1, kindId: KIND_ID.image, src: "/brand/logo.svg?v=2#mark", alt: "Logo" },
    { op: OP.CREATE_NODE, nodeId: 2, kindId: KIND_ID.image, src: "/media/hero.png", alt: "Hero" },
    { op: OP.APPEND_CHILD, parentId: 0, childId: 1 },
    { op: OP.APPEND_CHILD, parentId: 0, childId: 2 },
    { op: OP.SET_ROOT, rootId: 0 },
  ]));
  const [svgImg, pngImg] = root.firstChild.childNodes;
  assert.equal(svgImg.hasAttribute("loading"), false);
  assert.equal(svgImg.getAttribute("decoding"), "sync");
  assert.equal(pngImg.getAttribute("loading"), "lazy");
  assert.equal(pngImg.getAttribute("decoding"), "async");

  patcher.applyBinaryPatch(encodeOps([
    { op: OP.SET_ATTR, nodeId: 1, attrId: ATTR.SRC, val: "/brand/logo.png" },
    { op: OP.SET_ATTR, nodeId: 2, attrId: ATTR.SRC, val: "/media/hero.svg" },
  ]));
  assert.equal(svgImg.getAttribute("loading"), "lazy");
  assert.equal(svgImg.getAttribute("decoding"), "async");
  assert.equal(pngImg.hasAttribute("loading"), false);
  assert.equal(pngImg.getAttribute("decoding"), "sync");
});

let failed = 0;
for (const [name, fn] of tests) {
  try {
    await fn();
    console.log(`ok   ${name}`);
  } catch (err) {
    failed += 1;
    console.log(`FAIL ${name}\n${err?.stack ?? err}`);
  }
}
console.log(`\n${tests.length - failed}/${tests.length} passed`);
if (failed > 0) process.exit(1);
