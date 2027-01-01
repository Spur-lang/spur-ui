// Zero-copy SPURBP01 / SPBF compact binary patch & frame decoder and O(1) DOM patcher for spur-ui-web.
// Enforces the exact same URL, class allowlist, SVG, a11y, sx, and zero-innerHTML safety invariants as dom.mjs.
import { UI_KINDS, computeClassName, isSafeUrl } from "./dom_style.mjs";
import { ensureCustomStyleClass, isSafeColor } from "./dom_custom_style.mjs";
import { applyA11y, syncReferencedA11yIds } from "./dom_a11y.mjs";
import { ALLOWED_DIRS, ALLOWED_INPUT_TYPES, isSvgImageSrc, safeRangeBound, safeRangeStep } from "./dom_build.mjs";
import { syncDialog } from "./dom_forms.mjs";
import { META, nonEmpty, setAttr, setProp, setText, tagFor } from "./dom_util.mjs";

const MAGIC_0 = 0x53; // 'S'
const MAGIC_1 = 0x50; // 'P'
const MAGIC_2 = 0x42; // 'B'
const MAGIC_3 = 0x50; // 'P'
const FRAME_MAGIC_3 = 0x46; // 'F'
const HEADER_LEN = 12;
const FRAME_HEADER_LEN = 8;
const SVG_NS = "http://www.w3.org/2000/svg";
const VIEWBOX_RE = /^-?\d+(?:\.\d+)?\s+-?\d+(?:\.\d+)?\s+\d+(?:\.\d+)?\s+\d+(?:\.\d+)?$/;
const SVG_PATH_RE = /^[0-9a-zA-Z.,\-\s]+$/;
const MAX_SVG_PATH_LEN = 4096;
const MAX_SVG_SHAPES = 256;

export const OP = Object.freeze({
  CREATE_NODE: 1,
  SET_TEXT: 2,
  SET_VALUE: 3,
  SET_FLAGS: 4,
  SET_ATTR: 5,
  SET_STYLE: 6,
  APPEND_CHILD: 7,
  INSERT_BEFORE: 8,
  REMOVE_NODE: 9,
  SET_ROOT: 10,
  SET_SX: 11,
  SET_A11Y: 12,
  SET_SVG: 13,
  SET_EV_MASK: 14,
});

export const ATTR = Object.freeze({
  ID: 1,
  HREF: 2,
  SRC: 3,
  ALT: 4,
  PLACEHOLDER: 5,
  ARIA: 6,
  INPUT_TYPE: 7,
  DIR: 8,
  MIN: 9,
  MAX: 10,
  STEP: 11,
});

export const KIND_BY_ID = Object.freeze([...UI_KINDS]);

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

function asViews(bytesOrBuffer, label = "binary patch") {
  if (bytesOrBuffer instanceof ArrayBuffer) {
    return {
      view: new DataView(bytesOrBuffer),
      bytes: new Uint8Array(bytesOrBuffer),
    };
  }
  if (ArrayBuffer.isView(bytesOrBuffer)) {
    return {
      view: new DataView(bytesOrBuffer.buffer, bytesOrBuffer.byteOffset, bytesOrBuffer.byteLength),
      bytes: new Uint8Array(bytesOrBuffer.buffer, bytesOrBuffer.byteOffset, bytesOrBuffer.byteLength),
    };
  }
  throw new TypeError(`${label} must be an ArrayBuffer or ArrayBufferView`);
}

function makeReader(view, bytes, startPos, label) {
  const total = view.byteLength;
  let pos = startPos;
  const need = (n) => {
    if (pos + n > total) throw new Error(`truncated ${label} payload`);
  };
  return {
    get pos() { return pos; },
    set pos(v) { pos = v; },
    need,
    readU8() {
      need(1);
      const v = view.getUint8(pos);
      pos += 1;
      return v;
    },
    readU16() {
      need(2);
      const v = view.getUint16(pos, true);
      pos += 2;
      return v;
    },
    readU32() {
      need(4);
      const v = view.getUint32(pos, true);
      pos += 4;
      return v;
    },
    readStr() {
      const len = this.readU32();
      need(len);
      const slice = bytes.subarray(pos, pos + len);
      pos += len;
      return len === 0 ? "" : utf8Decoder.decode(slice);
    },
  };
}

/**
 * Zero-copy DataView decoder for SPBF v1 binary frame envelopes.
 * Format: "SPBF" + u16 version(1) + u16 flags(bit0=hasState) + str title + str state + str cmdsJson + u32 patchLen + <SPBP>.
 */
export function decodeBinaryFrame(bytesOrBuffer) {
  const { view, bytes } = asViews(bytesOrBuffer, "binary frame");
  const total = view.byteLength;
  if (total < FRAME_HEADER_LEN) throw new Error("truncated binary frame header");
  if (
    view.getUint8(0) !== MAGIC_0 ||
    view.getUint8(1) !== MAGIC_1 ||
    view.getUint8(2) !== MAGIC_2 ||
    view.getUint8(3) !== FRAME_MAGIC_3
  ) {
    throw new Error("invalid binary frame magic");
  }
  const version = view.getUint16(4, true);
  if (version !== 1) throw new Error(`unsupported binary frame version: ${version}`);
  const flags = view.getUint16(6, true);
  if ((flags & ~1) !== 0) throw new Error(`unsupported binary frame flags: ${flags}`);
  const hasState = (flags & 1) !== 0;

  const r = makeReader(view, bytes, FRAME_HEADER_LEN, "binary frame");
  const title = r.readStr();
  const state = r.readStr();
  const cmdsJson = r.readStr();
  let cmds = [];
  if (cmdsJson !== "") {
    const parsed = JSON.parse(cmdsJson);
    if (!Array.isArray(parsed)) throw new Error("binary frame cmds must be a JSON array");
    cmds = parsed;
  }
  const patchLen = r.readU32();
  r.need(patchLen);
  const patchBytes = bytes.subarray(r.pos, r.pos + patchLen);
  r.pos += patchLen;
  if (r.pos !== total) throw new Error("trailing bytes in binary frame payload");
  return { version, title, hasState, state, cmds, patchBytes };
}

/**
 * Zero-copy DataView decoder for SPURBP01 binary patch payloads.
 * Fails closed on bad magic, unsupported version/flags, invalid opcodes/kinds/attrs/masks,
 * invalid UTF-8, truncated reads, or trailing bytes.
 */
export function decodeBinaryPatch(bytesOrBuffer) {
  const { view, bytes } = asViews(bytesOrBuffer);
  const total = view.byteLength;
  if (total < HEADER_LEN) throw new Error("truncated binary patch header");
  if (
    view.getUint8(0) !== MAGIC_0 ||
    view.getUint8(1) !== MAGIC_1 ||
    view.getUint8(2) !== MAGIC_2 ||
    view.getUint8(3) !== MAGIC_3
  ) {
    throw new Error("invalid binary patch magic");
  }
  const version = view.getUint16(4, true);
  if (version !== 1) throw new Error(`unsupported binary patch version: ${version}`);
  const headerFlags = view.getUint16(6, true);
  if (headerFlags !== 0) throw new Error(`unsupported binary patch flags: ${headerFlags}`);
  const opCount = view.getUint32(8, true);
  if (opCount * 5 > total - HEADER_LEN) throw new Error("binary patch op count exceeds payload");

  const r = makeReader(view, bytes, HEADER_LEN, "binary patch");
  const ops = new Array(opCount);
  for (let i = 0; i < opCount; i += 1) {
    const opTag = r.readU8();
    switch (opTag) {
      case OP.CREATE_NODE: {
        const nodeId = r.readU32();
        const kindId = r.readU8();
        if (kindId >= KIND_BY_ID.length) throw new Error(`invalid node kind id: ${kindId}`);
        const key = r.readStr();
        const id = r.readStr();
        const text = r.readStr();
        const href = r.readStr();
        const src = r.readStr();
        const alt = r.readStr();
        const placeholder = r.readStr();
        const value = r.readStr();
        const flags = r.readU8();
        if (flags > 63) throw new Error(`invalid node flags: ${flags}`);
        const level = r.readU8();
        const aria = r.readStr();
        const styleJson = r.readStr();
        ops[i] = {
          op: opTag,
          tag: "CreateNode",
          nodeId,
          kindId,
          kind: KIND_BY_ID[kindId],
          key,
          id,
          text,
          href,
          src,
          alt,
          placeholder,
          value,
          flags,
          checked: (flags & 1) !== 0,
          disabled: (flags & 2) !== 0,
          open: (flags & 4) !== 0,
          readOnly: (flags & 8) !== 0,
          reload: (flags & 16) !== 0,
          newTab: (flags & 32) !== 0,
          level,
          aria,
          styleJson,
        };
        break;
      }
      case OP.SET_TEXT:
        ops[i] = { op: opTag, tag: "SetText", nodeId: r.readU32(), text: r.readStr() };
        break;
      case OP.SET_VALUE:
        ops[i] = { op: opTag, tag: "SetValue", nodeId: r.readU32(), value: r.readStr() };
        break;
      case OP.SET_FLAGS: {
        const nodeId = r.readU32();
        const flags = r.readU8();
        if (flags > 63) throw new Error(`invalid node flags: ${flags}`);
        ops[i] = {
          op: opTag,
          tag: "SetFlags",
          nodeId,
          flags,
          checked: (flags & 1) !== 0,
          disabled: (flags & 2) !== 0,
          open: (flags & 4) !== 0,
          readOnly: (flags & 8) !== 0,
          reload: (flags & 16) !== 0,
          newTab: (flags & 32) !== 0,
        };
        break;
      }
      case OP.SET_ATTR: {
        const nodeId = r.readU32();
        const attrId = r.readU8();
        if (attrId < ATTR.ID || attrId > ATTR.STEP) throw new Error(`invalid attr id: ${attrId}`);
        ops[i] = { op: opTag, tag: "SetAttr", nodeId, attrId, val: r.readStr() };
        break;
      }
      case OP.SET_STYLE:
        ops[i] = { op: opTag, tag: "SetStyle", nodeId: r.readU32(), styleJson: r.readStr() };
        break;
      case OP.APPEND_CHILD:
        ops[i] = { op: opTag, tag: "AppendChild", parentId: r.readU32(), childId: r.readU32() };
        break;
      case OP.INSERT_BEFORE:
        ops[i] = {
          op: opTag,
          tag: "InsertBefore",
          parentId: r.readU32(),
          childId: r.readU32(),
          beforeId: r.readU32(),
        };
        break;
      case OP.REMOVE_NODE:
        ops[i] = { op: opTag, tag: "RemoveNode", nodeId: r.readU32() };
        break;
      case OP.SET_ROOT:
        ops[i] = { op: opTag, tag: "SetRoot", rootId: r.readU32() };
        break;
      case OP.SET_SX:
        ops[i] = { op: opTag, tag: "SetSx", nodeId: r.readU32(), sxJson: r.readStr() };
        break;
      case OP.SET_A11Y:
        ops[i] = { op: opTag, tag: "SetA11y", nodeId: r.readU32(), a11yJson: r.readStr() };
        break;
      case OP.SET_SVG:
        ops[i] = {
          op: opTag,
          tag: "SetSvg",
          nodeId: r.readU32(),
          viewBox: r.readStr(),
          svgPath: r.readStr(),
          shapesJson: r.readStr(),
        };
        break;
      case OP.SET_EV_MASK: {
        const nodeId = r.readU32();
        const eventMask = r.readU8();
        if (eventMask > 15) throw new Error(`invalid event mask: ${eventMask}`);
        ops[i] = { op: opTag, tag: "SetEvMask", nodeId, eventMask };
        break;
      }
      default:
        throw new Error(`unknown binary patch opcode: ${opTag}`);
    }
  }
  if (r.pos !== total) throw new Error("trailing bytes in binary patch payload");
  return { version, flags: headerFlags, ops };
}

function parseJsonObj(raw) {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function parseJsonArr(raw) {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function createSvgNode(doc, tag) {
  return typeof doc.createElementNS === "function" ? doc.createElementNS(SVG_NS, tag) : doc.createElement(tag);
}

function safeViewBox(v) {
  if (typeof v !== "string") return "0 0 24 24";
  const trimmed = v.trim();
  return VIEWBOX_RE.test(trimmed) ? trimmed : "0 0 24 24";
}

function safePathData(raw) {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_SVG_PATH_LEN) return null;
  return SVG_PATH_RE.test(raw) ? raw : null;
}

function safeSvgColor(v) {
  if (v === "none") return "none";
  return isSafeColor(v) ? v : null;
}

function safeSvgNum(v, min, max) {
  return typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? String(v) : null;
}

function applyShapePaint(shapeEl, sh) {
  const fill = safeSvgColor(sh.fill);
  setAttr(shapeEl, "fill", fill ?? "none");
  const stroke = safeSvgColor(sh.stroke);
  setAttr(shapeEl, "stroke", stroke);
  if (typeof sh.sw === "number" && Number.isFinite(sh.sw)) {
    setAttr(shapeEl, "stroke-width", String(Math.min(32, Math.max(0, sh.sw))));
  }
  if (typeof sh.op === "number" && Number.isFinite(sh.op)) {
    setAttr(shapeEl, "opacity", String(Math.min(100, Math.max(0, sh.op)) / 100));
  }
}

function createSvgShape(doc, sh) {
  if (sh === null || typeof sh !== "object") return null;
  if (sh.t === "path") {
    const d = safePathData(sh.d);
    if (d === null) return null;
    const s = createSvgNode(doc, "path");
    s.setAttribute("d", d);
    applyShapePaint(s, sh);
    return s;
  }
  if (sh.t === "circle") {
    const cx = safeSvgNum(sh.x, -10000, 10000);
    const cy = safeSvgNum(sh.y, -10000, 10000);
    const r = safeSvgNum(sh.r, 0, 10000);
    if (cx === null || cy === null || r === null) return null;
    const s = createSvgNode(doc, "circle");
    s.setAttribute("cx", cx);
    s.setAttribute("cy", cy);
    s.setAttribute("r", r);
    applyShapePaint(s, sh);
    return s;
  }
  if (sh.t === "rect") {
    const x = safeSvgNum(sh.x, -10000, 10000);
    const y = safeSvgNum(sh.y, -10000, 10000);
    const w = safeSvgNum(sh.w, 0, 10000);
    const h = safeSvgNum(sh.h, 0, 10000);
    if (x === null || y === null || w === null || h === null) return null;
    const s = createSvgNode(doc, "rect");
    s.setAttribute("x", x);
    s.setAttribute("y", y);
    s.setAttribute("width", w);
    s.setAttribute("height", h);
    const rx = safeSvgNum(sh.rx, 0, 10000);
    if (rx !== null && sh.rx > 0) s.setAttribute("rx", rx);
    applyShapePaint(s, sh);
    return s;
  }
  if (sh.t === "line") {
    const x1 = safeSvgNum(sh.x, -10000, 10000);
    const y1 = safeSvgNum(sh.y, -10000, 10000);
    const x2 = safeSvgNum(sh.x2, -10000, 10000);
    const y2 = safeSvgNum(sh.y2, -10000, 10000);
    if (x1 === null || y1 === null || x2 === null || y2 === null) return null;
    const s = createSvgNode(doc, "line");
    s.setAttribute("x1", x1);
    s.setAttribute("y1", y1);
    s.setAttribute("x2", x2);
    s.setAttribute("y2", y2);
    applyShapePaint(s, sh);
    return s;
  }
  return null;
}

/**
 * O(1) DOM patcher backed by a Map<nodeId, Element>.
 * Never uses innerHTML; enforces isSafeUrl, allowlisted computeClassName, sx, a11y, and SVG validation.
 */
export function createBinaryPatcher(rootEl, opts = {}) {
  const doc = opts.doc ?? rootEl?.ownerDocument ?? globalThis.document;
  const nodes = new Map();
  const metas = new Map();
  const elToId = new WeakMap();
  let a11yCount = 0;

  function applyClassName(el, meta) {
    const baseCls = computeClassName({ k: meta.k, level: meta.level, s: meta.style });
    const cls = meta.customCls ? `${baseCls} ${meta.customCls}` : baseCls;
    if (meta.k === "svg") {
      setAttr(el, "class", cls);
    } else if (el.className !== cls) {
      el.className = cls;
    }
  }

  function syncAriaLabel(el, meta) {
    const label = nonEmpty(meta.aria)
      ?? (meta.k === "input" || meta.k === "textarea" ? nonEmpty(meta.placeholder)
        : meta.k === "dialog" ? nonEmpty(meta.text) : null);
    setAttr(el, "aria-label", label);
    if (meta.k === "svg") setAttr(el, "aria-hidden", label ? null : "true");
  }

  function applyText(el, meta, text) {
    meta.text = text;
    switch (meta.k) {
      case "heading":
      case "badge":
      case "option":
      case "span":
      case "strong":
      case "em":
      case "inline_code":
        setText(el, text);
        break;
      case "text":
      case "button":
      case "link":
        if (el.children.length === 0) setText(el, text);
        break;
      case "code":
        if (el.firstChild && el.firstChild.children.length === 0) setText(el.firstChild, text);
        break;
      case "toggle":
        if (el.lastChild) setText(el.lastChild, text);
        break;
      case "dialog":
        syncAriaLabel(el, meta);
        break;
      default:
        break;
    }
  }

  function applyValue(el, meta, value) {
    meta.value = value;
    if (meta.k === "input" || meta.k === "textarea" || meta.k === "select" || meta.k === "option") {
      if (el.value !== value) el.value = value;
    }
  }

  function syncLinkRel(el, meta) {
    const isHttp = meta.safeHref !== null && /^https?:/i.test(meta.safeHref);
    setAttr(el, "rel", meta.newTab || isHttp ? "noopener noreferrer" : null);
  }

  function applyFlags(el, meta, flags) {
    const checked = (flags & 1) !== 0;
    const disabled = (flags & 2) !== 0;
    const open = (flags & 4) !== 0;
    const readOnly = (flags & 8) !== 0;
    const reload = (flags & 16) !== 0;
    const newTab = (flags & 32) !== 0;
    meta.checked = checked;
    meta.disabled = disabled;
    meta.open = open;
    meta.readOnly = readOnly;
    meta.reload = reload;
    meta.newTab = newTab;
    switch (meta.k) {
      case "toggle":
        if (el.firstChild) {
          setProp(el.firstChild, "checked", checked);
          setProp(el.firstChild, "disabled", disabled);
        }
        break;
      case "input":
      case "textarea":
        setProp(el, "disabled", disabled);
        setProp(el, "readOnly", readOnly);
        setAttr(el, "readonly", readOnly ? "" : null);
        break;
      case "button":
      case "select":
      case "option":
        setProp(el, "disabled", disabled);
        break;
      case "link":
        setAttr(el, "data-spur-reload", reload ? "1" : null);
        setAttr(el, "target", newTab ? "_blank" : null);
        syncLinkRel(el, meta);
        break;
      case "dialog":
        syncDialog(el, { open });
        break;
      default:
        break;
    }
  }

  function applyAttr(el, meta, attrId, val) {
    switch (attrId) {
      case ATTR.ID:
        meta.id = val;
        setAttr(el, "data-spur-id", nonEmpty(val));
        if (meta.a11y) applyA11y(el, { id: meta.id, a11y: meta.a11y });
        break;
      case ATTR.HREF:
        if (meta.k === "link") {
          const safe = isSafeUrl(val) ? val : null;
          meta.safeHref = safe;
          setAttr(el, "href", safe);
          syncLinkRel(el, meta);
        }
        break;
      case ATTR.SRC:
        if (meta.k === "image") {
          const safe = isSafeUrl(val) ? val : null;
          if (isSvgImageSrc(safe)) {
            setAttr(el, "loading", null);
            setAttr(el, "decoding", "sync");
          } else {
            setAttr(el, "loading", "lazy");
            setAttr(el, "decoding", "async");
          }
          setAttr(el, "src", safe);
        }
        break;
      case ATTR.ALT:
        if (meta.k === "image") setAttr(el, "alt", val);
        break;
      case ATTR.PLACEHOLDER:
        meta.placeholder = val;
        if (meta.k === "input" || meta.k === "textarea") {
          setAttr(el, "placeholder", nonEmpty(val));
          syncAriaLabel(el, meta);
        }
        break;
      case ATTR.ARIA:
        meta.aria = val;
        syncAriaLabel(el, meta);
        break;
      case ATTR.INPUT_TYPE:
        if (meta.k === "input") {
          setAttr(el, "type", ALLOWED_INPUT_TYPES.has(val) ? val : "text");
          if (meta.value !== "" && el.value !== meta.value) el.value = meta.value;
        }
        break;
      case ATTR.DIR:
        setAttr(el, "dir", ALLOWED_DIRS.has(val) ? val : null);
        break;
      case ATTR.MIN:
        if (meta.k === "input") {
          setAttr(el, "min", safeRangeBound(val));
          if (meta.value !== "" && el.value !== meta.value) el.value = meta.value;
        }
        break;
      case ATTR.MAX:
        if (meta.k === "input") {
          setAttr(el, "max", safeRangeBound(val));
          if (meta.value !== "" && el.value !== meta.value) el.value = meta.value;
        }
        break;
      case ATTR.STEP:
        if (meta.k === "input") {
          setAttr(el, "step", safeRangeStep(val));
          if (meta.value !== "" && el.value !== meta.value) el.value = meta.value;
        }
        break;
      default:
        throw new Error(`invalid attr id: ${attrId}`);
    }
  }

  function applySx(el, meta, sxJson) {
    const sxObj = parseJsonObj(sxJson);
    meta.customCls = sxObj ? ensureCustomStyleClass(doc, sxObj) : "";
    applyClassName(el, meta);
  }

  function applyA11yOp(el, meta, a11yJson) {
    const hadA11y = meta.a11y !== null;
    const nextA11y = parseJsonObj(a11yJson);
    meta.a11y = nextA11y;
    if (!hadA11y && nextA11y !== null) a11yCount += 1;
    else if (hadA11y && nextA11y === null) a11yCount = Math.max(0, a11yCount - 1);
    applyA11y(el, { id: meta.id, a11y: nextA11y });
  }

  function applySvg(el, meta, viewBox, svgPath, shapesJson) {
    if (meta.k !== "svg") return;
    setAttr(el, "viewBox", safeViewBox(viewBox));
    const shapes = parseJsonArr(shapesJson);
    if (shapes && shapes.length > 0) {
      setAttr(el, "stroke", null);
      setAttr(el, "stroke-width", null);
      while (el.firstChild) el.removeChild(el.firstChild);
      const limit = Math.min(shapes.length, MAX_SVG_SHAPES);
      for (let i = 0; i < limit; i += 1) {
        const shapeEl = createSvgShape(doc, shapes[i]);
        if (shapeEl !== null) el.appendChild(shapeEl);
      }
    } else {
      setAttr(el, "stroke", "currentColor");
      setAttr(el, "stroke-width", "2");
      if (el.childNodes.length !== 1 || el.firstChild.tagName !== "PATH" || el.firstChild.hasAttribute("fill")) {
        while (el.firstChild) el.removeChild(el.firstChild);
        el.appendChild(createSvgNode(doc, "path"));
      }
      setAttr(el.firstChild, "d", safePathData(svgPath));
    }
    syncAriaLabel(el, meta);
  }

  function applyEvMask(el, eventMask) {
    const evBits = Number.isInteger(eventMask) && eventMask > 0 && eventMask <= 15 ? eventMask : 0;
    setAttr(el, "data-spur-ev", evBits > 0 ? String(evBits) : null);
  }

  function createNode(op) {
    const k = op.kind;
    const tag = tagFor({ k, level: op.level }, null);
    const el = k === "svg" ? createSvgNode(doc, "svg") : doc.createElement(tag);
    if (k === "button") el.setAttribute("type", "button");
    else if (k === "input") el.setAttribute("type", "text");
    else if (k === "toggle") {
      const box = doc.createElement("input");
      box.setAttribute("type", "checkbox");
      el.appendChild(box);
      el.appendChild(doc.createElement("span"));
    } else if (k === "code") {
      el.appendChild(doc.createElement("code"));
    } else if (k === "svg") {
      el.setAttribute("fill", "none");
      el.setAttribute("stroke", "currentColor");
      el.setAttribute("stroke-width", "2");
      el.setAttribute("stroke-linecap", "round");
      el.setAttribute("stroke-linejoin", "round");
      el.appendChild(createSvgNode(doc, "path"));
    } else if (k === "spacer") {
      el.setAttribute("aria-hidden", "true");
    }

    const meta = {
      k,
      level: op.level,
      id: "",
      text: "",
      value: "",
      placeholder: "",
      aria: "",
      checked: false,
      disabled: false,
      open: false,
      readOnly: false,
      reload: false,
      newTab: false,
      safeHref: null,
      style: parseJsonObj(op.styleJson),
      customCls: "",
      a11y: null,
    };
    applyClassName(el, meta);
    setAttr(el, "data-spur-key", nonEmpty(op.key));
    applyAttr(el, meta, ATTR.ID, op.id);
    if (k === "link") applyAttr(el, meta, ATTR.HREF, op.href);
    if (k === "image") {
      applyAttr(el, meta, ATTR.SRC, op.src);
      applyAttr(el, meta, ATTR.ALT, op.alt);
    }
    if (k === "input" || k === "textarea") applyAttr(el, meta, ATTR.PLACEHOLDER, op.placeholder);
    applyText(el, meta, op.text);
    applyValue(el, meta, op.value);
    applyFlags(el, meta, op.flags);
    applyAttr(el, meta, ATTR.ARIA, op.aria);

    nodes.set(op.nodeId, el);
    metas.set(op.nodeId, meta);
    elToId.set(el, op.nodeId);
    META.set(el, { k, tag, node: meta });
  }

  function dropSubtree(node) {
    const id = elToId.get(node);
    if (id !== undefined) {
      const m = metas.get(id);
      if (m?.a11y !== null) a11yCount = Math.max(0, a11yCount - 1);
      nodes.delete(id);
      metas.delete(id);
      elToId.delete(node);
      META.delete(node);
    }
    if (node.childNodes) {
      for (const child of node.childNodes) dropSubtree(child);
    }
  }

  function requireNode(id, ctx) {
    const el = nodes.get(id);
    if (!el) throw new Error(`${ctx}: unknown nodeId ${id}`);
    return el;
  }

  function childContainer(parent, pMeta) {
    if (pMeta?.k === "code" && parent.firstChild) {
      const codeEl = parent.firstChild;
      if (codeEl.children.length === 0 && codeEl.textContent !== "") codeEl.textContent = "";
      return codeEl;
    }
    return parent;
  }

  function applyBinaryPatch(bytesOrBuffer) {
    const decoded = decodeBinaryPatch(bytesOrBuffer);
    let a11yTouched = false;
    for (const op of decoded.ops) {
      switch (op.op) {
        case OP.CREATE_NODE:
          createNode(op);
          break;
        case OP.SET_TEXT:
          applyText(requireNode(op.nodeId, "SetText"), metas.get(op.nodeId), op.text);
          break;
        case OP.SET_VALUE:
          applyValue(requireNode(op.nodeId, "SetValue"), metas.get(op.nodeId), op.value);
          break;
        case OP.SET_FLAGS:
          applyFlags(requireNode(op.nodeId, "SetFlags"), metas.get(op.nodeId), op.flags);
          break;
        case OP.SET_ATTR:
          applyAttr(requireNode(op.nodeId, "SetAttr"), metas.get(op.nodeId), op.attrId, op.val);
          if (op.attrId === ATTR.ID) a11yTouched = true;
          break;
        case OP.SET_STYLE: {
          const el = requireNode(op.nodeId, "SetStyle");
          const meta = metas.get(op.nodeId);
          meta.style = parseJsonObj(op.styleJson);
          applyClassName(el, meta);
          break;
        }
        case OP.APPEND_CHILD: {
          const parent = requireNode(op.parentId, "AppendChild");
          const child = requireNode(op.childId, "AppendChild");
          const pMeta = metas.get(op.parentId);
          childContainer(parent, pMeta).appendChild(child);
          if (pMeta?.k === "select" && parent.value !== pMeta.value) parent.value = pMeta.value;
          break;
        }
        case OP.INSERT_BEFORE: {
          const parent = requireNode(op.parentId, "InsertBefore");
          const child = requireNode(op.childId, "InsertBefore");
          const before = requireNode(op.beforeId, "InsertBefore");
          const pMeta = metas.get(op.parentId);
          childContainer(parent, pMeta).insertBefore(child, before);
          if (pMeta?.k === "select" && parent.value !== pMeta.value) parent.value = pMeta.value;
          break;
        }
        case OP.REMOVE_NODE: {
          const el = nodes.get(op.nodeId);
          if (!el) break;
          if (el.parentNode) el.parentNode.removeChild(el);
          dropSubtree(el);
          a11yTouched = true;
          break;
        }
        case OP.SET_ROOT: {
          const el = requireNode(op.rootId, "SetRoot");
          while (rootEl.firstChild && rootEl.firstChild !== el) rootEl.removeChild(rootEl.firstChild);
          while (rootEl.lastChild && rootEl.lastChild !== el) rootEl.removeChild(rootEl.lastChild);
          if (el.parentNode !== rootEl) rootEl.appendChild(el);
          const rMeta = metas.get(op.rootId);
          if (rMeta?.k === "dialog") syncDialog(el, { open: rMeta.open });
          break;
        }
        case OP.SET_SX:
          applySx(requireNode(op.nodeId, "SetSx"), metas.get(op.nodeId), op.sxJson);
          break;
        case OP.SET_A11Y:
          applyA11yOp(requireNode(op.nodeId, "SetA11y"), metas.get(op.nodeId), op.a11yJson);
          a11yTouched = true;
          break;
        case OP.SET_SVG:
          applySvg(requireNode(op.nodeId, "SetSvg"), metas.get(op.nodeId), op.viewBox, op.svgPath, op.shapesJson);
          break;
        case OP.SET_EV_MASK:
          applyEvMask(requireNode(op.nodeId, "SetEvMask"), op.eventMask);
          break;
        default:
          throw new Error(`unsupported op: ${op.op}`);
      }
    }
    if (a11yTouched || a11yCount > 0) syncReferencedA11yIds(rootEl);
    return { opCount: decoded.ops.length, nodeCount: nodes.size };
  }

  return {
    applyBinaryPatch,
    getNode: (id) => nodes.get(id) ?? null,
    get nodeCount() { return nodes.size; },
  };
}
