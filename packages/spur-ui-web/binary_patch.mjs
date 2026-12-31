// Zero-copy SPURBP01 compact binary patch decoder and O(1) DOM patcher for spur-ui-web.
// Enforces the exact same URL, class allowlist, and zero-innerHTML safety invariants as dom.mjs.
import { UI_KINDS, computeClassName, isSafeUrl } from "./dom_style.mjs";
import { syncDialog } from "./dom_forms.mjs";
import { nonEmpty, setAttr, setProp, setText, tagFor } from "./dom_util.mjs";

const MAGIC_0 = 0x53; // 'S'
const MAGIC_1 = 0x50; // 'P'
const MAGIC_2 = 0x42; // 'B'
const MAGIC_3 = 0x50; // 'P'
const HEADER_LEN = 12;
const SVG_NS = "http://www.w3.org/2000/svg";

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
});

export const ATTR = Object.freeze({
  ID: 1,
  HREF: 2,
  SRC: 3,
  ALT: 4,
  PLACEHOLDER: 5,
  ARIA: 6,
});

export const KIND_BY_ID = Object.freeze([...UI_KINDS]);

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

function asViews(bytesOrBuffer) {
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
  throw new TypeError("binary patch must be an ArrayBuffer or ArrayBufferView");
}

/**
 * Zero-copy DataView decoder for SPURBP01 binary patch payloads.
 * Fails closed on bad magic, unsupported version/flags, invalid opcodes/kinds/attrs,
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

  let pos = HEADER_LEN;
  const need = (n) => {
    if (pos + n > total) throw new Error("truncated binary patch payload");
  };
  const readU8 = () => {
    need(1);
    const v = view.getUint8(pos);
    pos += 1;
    return v;
  };
  const readU32 = () => {
    need(4);
    const v = view.getUint32(pos, true);
    pos += 4;
    return v;
  };
  const readStr = () => {
    const len = readU32();
    need(len);
    const slice = bytes.subarray(pos, pos + len);
    pos += len;
    return len === 0 ? "" : utf8Decoder.decode(slice);
  };

  const ops = new Array(opCount);
  for (let i = 0; i < opCount; i += 1) {
    const opTag = readU8();
    switch (opTag) {
      case OP.CREATE_NODE: {
        const nodeId = readU32();
        const kindId = readU8();
        if (kindId >= KIND_BY_ID.length) throw new Error(`invalid node kind id: ${kindId}`);
        const key = readStr();
        const id = readStr();
        const text = readStr();
        const href = readStr();
        const src = readStr();
        const alt = readStr();
        const placeholder = readStr();
        const value = readStr();
        const flags = readU8();
        if (flags > 7) throw new Error(`invalid node flags: ${flags}`);
        const level = readU8();
        const aria = readStr();
        const styleJson = readStr();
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
          level,
          aria,
          styleJson,
        };
        break;
      }
      case OP.SET_TEXT:
        ops[i] = { op: opTag, tag: "SetText", nodeId: readU32(), text: readStr() };
        break;
      case OP.SET_VALUE:
        ops[i] = { op: opTag, tag: "SetValue", nodeId: readU32(), value: readStr() };
        break;
      case OP.SET_FLAGS: {
        const nodeId = readU32();
        const flags = readU8();
        if (flags > 7) throw new Error(`invalid node flags: ${flags}`);
        ops[i] = {
          op: opTag,
          tag: "SetFlags",
          nodeId,
          flags,
          checked: (flags & 1) !== 0,
          disabled: (flags & 2) !== 0,
          open: (flags & 4) !== 0,
        };
        break;
      }
      case OP.SET_ATTR: {
        const nodeId = readU32();
        const attrId = readU8();
        if (attrId < ATTR.ID || attrId > ATTR.ARIA) throw new Error(`invalid attr id: ${attrId}`);
        ops[i] = { op: opTag, tag: "SetAttr", nodeId, attrId, val: readStr() };
        break;
      }
      case OP.SET_STYLE:
        ops[i] = { op: opTag, tag: "SetStyle", nodeId: readU32(), styleJson: readStr() };
        break;
      case OP.APPEND_CHILD:
        ops[i] = { op: opTag, tag: "AppendChild", parentId: readU32(), childId: readU32() };
        break;
      case OP.INSERT_BEFORE:
        ops[i] = {
          op: opTag,
          tag: "InsertBefore",
          parentId: readU32(),
          childId: readU32(),
          beforeId: readU32(),
        };
        break;
      case OP.REMOVE_NODE:
        ops[i] = { op: opTag, tag: "RemoveNode", nodeId: readU32() };
        break;
      case OP.SET_ROOT:
        ops[i] = { op: opTag, tag: "SetRoot", rootId: readU32() };
        break;
      default:
        throw new Error(`unknown binary patch opcode: ${opTag}`);
    }
  }
  if (pos !== total) throw new Error("trailing bytes in binary patch payload");
  return { version, flags: headerFlags, ops };
}

function parseStyleJson(styleJson) {
  if (!styleJson) return null;
  try {
    const parsed = JSON.parse(styleJson);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function createSvgNode(doc, tag) {
  return typeof doc.createElementNS === "function" ? doc.createElementNS(SVG_NS, tag) : doc.createElement(tag);
}

/**
 * O(1) DOM patcher backed by a Map<nodeId, Element>.
 * Never uses innerHTML; enforces isSafeUrl and allowlisted computeClassName.
 */
export function createBinaryPatcher(rootEl, opts = {}) {
  const doc = opts.doc ?? rootEl?.ownerDocument ?? globalThis.document;
  const nodes = new Map();
  const metas = new Map();
  const elToId = new WeakMap();

  function applyClassName(el, meta) {
    const cls = computeClassName({ k: meta.k, level: meta.level, s: meta.style });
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
      case "text":
      case "heading":
      case "badge":
      case "option":
        setText(el, text);
        break;
      case "button":
      case "link":
        if (el.children.length === 0) setText(el, text);
        break;
      case "code":
        if (el.firstChild) setText(el.firstChild, text);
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

  function applyFlags(el, meta, flags) {
    const checked = (flags & 1) !== 0;
    const disabled = (flags & 2) !== 0;
    const open = (flags & 4) !== 0;
    meta.checked = checked;
    meta.disabled = disabled;
    meta.open = open;
    switch (meta.k) {
      case "toggle":
        if (el.firstChild) {
          setProp(el.firstChild, "checked", checked);
          setProp(el.firstChild, "disabled", disabled);
        }
        break;
      case "button":
      case "input":
      case "textarea":
      case "select":
      case "option":
        setProp(el, "disabled", disabled);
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
        setAttr(el, "data-spur-id", nonEmpty(val));
        break;
      case ATTR.HREF:
        if (meta.k === "link") {
          const safe = isSafeUrl(val) ? val : null;
          setAttr(el, "href", safe);
          setAttr(el, "rel", safe !== null && /^https?:/i.test(safe) ? "noopener noreferrer" : null);
        }
        break;
      case ATTR.SRC:
        if (meta.k === "image") {
          setAttr(el, "src", isSafeUrl(val) ? val : null);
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
      default:
        throw new Error(`invalid attr id: ${attrId}`);
    }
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
    } else if (k === "image") {
      el.setAttribute("loading", "lazy");
      el.setAttribute("decoding", "async");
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
      text: "",
      value: "",
      placeholder: "",
      aria: "",
      checked: false,
      disabled: false,
      open: false,
      style: parseStyleJson(op.styleJson),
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
  }

  function dropSubtree(node) {
    const id = elToId.get(node);
    if (id !== undefined) {
      nodes.delete(id);
      metas.delete(id);
      elToId.delete(node);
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

  function applyBinaryPatch(bytesOrBuffer) {
    const decoded = decodeBinaryPatch(bytesOrBuffer);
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
          break;
        case OP.SET_STYLE: {
          const el = requireNode(op.nodeId, "SetStyle");
          const meta = metas.get(op.nodeId);
          meta.style = parseStyleJson(op.styleJson);
          applyClassName(el, meta);
          break;
        }
        case OP.APPEND_CHILD: {
          const parent = requireNode(op.parentId, "AppendChild");
          const child = requireNode(op.childId, "AppendChild");
          parent.appendChild(child);
          const pMeta = metas.get(op.parentId);
          if (pMeta?.k === "select" && parent.value !== pMeta.value) parent.value = pMeta.value;
          break;
        }
        case OP.INSERT_BEFORE: {
          const parent = requireNode(op.parentId, "InsertBefore");
          const child = requireNode(op.childId, "InsertBefore");
          const before = requireNode(op.beforeId, "InsertBefore");
          parent.insertBefore(child, before);
          const pMeta = metas.get(op.parentId);
          if (pMeta?.k === "select" && parent.value !== pMeta.value) parent.value = pMeta.value;
          break;
        }
        case OP.REMOVE_NODE: {
          const el = nodes.get(op.nodeId);
          if (!el) break;
          if (el.parentNode) el.parentNode.removeChild(el);
          dropSubtree(el);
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
        default:
          throw new Error(`unsupported op: ${op.op}`);
      }
    }
    return { opCount: decoded.ops.length, nodeCount: nodes.size };
  }

  return {
    applyBinaryPatch,
    getNode: (id) => nodes.get(id) ?? null,
    get nodeCount() { return nodes.size; },
  };
}
