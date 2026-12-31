// Standalone Node test suite for packages/spur-ui-web/binary_patch.mjs (zero npm deps).
// Run: node packages/spur-ui-web/tests/binary_patch_test.mjs
import assert from "node:assert/strict";
import { ATTR, KIND_BY_ID, OP, createBinaryPatcher, decodeBinaryPatch } from "../binary_patch.mjs";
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
