// Element creation and in-place attribute/text updates for the spur-ui-web DOM patcher.
// Text only ever goes through `textContent`; URLs only through `isSafeUrl`; SVG paths and custom
// `sx` rules pass strict allowlists (zero `innerHTML`).
import { CONTAINERS, computeClassName, normalizeKind } from "./dom_style.mjs";
import { ensureCustomStyleClass, isSafeColor } from "./dom_custom_style.mjs";
import { afterChildren } from "./dom_forms.mjs";
import { applyA11y } from "./dom_a11y.mjs";
import { META, keyOf, kids, nonEmpty, safeOrNull, setAttr, setProp, setText, strOrNull, tagFor, textOf } from "./dom_util.mjs";

const SVG_NS = "http://www.w3.org/2000/svg";
const VIEWBOX_RE = /^-?\d+(?:\.\d+)?\s+-?\d+(?:\.\d+)?\s+\d+(?:\.\d+)?\s+\d+(?:\.\d+)?$/;
const SVG_PATH_RE = /^[0-9a-zA-Z.,\-\s]+$/;
const MAX_SVG_PATH_LEN = 4096;
const MAX_SVG_SHAPES = 256;

export const ALLOWED_INPUT_TYPES = new Set([
  "text", "password", "email", "number", "search", "url", "tel", "date", "time", "range", "color",
]);
export const ALLOWED_DIRS = new Set(["ltr", "rtl", "auto"]);
const NUM_BOUND_RE = /^-?\d+(?:\.\d+)?$/;

export function safeRangeBound(v) {
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : null;
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (s.length === 0 || s.length > 32 || !NUM_BOUND_RE.test(s)) return null;
  return Number.isFinite(Number(s)) ? s : null;
}

export function safeRangeStep(v) {
  if (typeof v === "string" && v.trim() === "any") return "any";
  const s = safeRangeBound(v);
  if (s === null) return null;
  return Number(s) > 0 ? s : null;
}

/** True when `src` path ends with `.svg` (case-insensitive, ignoring `?query` and `#hash`). */
export function isSvgImageSrc(src) {
  if (typeof src !== "string" || src.length === 0) return false;
  const pathEnd = src.search(/[?#]/);
  const pathPart = pathEnd >= 0 ? src.slice(0, pathEnd) : src;
  return pathPart.toLowerCase().endsWith(".svg");
}

/** `button` / `link` / `text` with no children render `text`; `code` manages its inner `<code>` children. */
export const textOnly = (k, node) =>
  k === "code" || ((k === "button" || k === "link" || k === "text") && kids(node).length === 0);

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

function safeSvgPath(node) {
  const raw = node.svgPath !== undefined ? node.svgPath
    : node.d !== undefined ? node.d
      : node.path !== undefined ? node.path
        : node.text;
  return safePathData(raw);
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
    const sw = Math.min(32, Math.max(0, sh.sw));
    setAttr(shapeEl, "stroke-width", String(sw));
  }
  if (typeof sh.op === "number" && Number.isFinite(sh.op)) {
    const op = Math.min(100, Math.max(0, sh.op));
    setAttr(shapeEl, "opacity", String(op / 100));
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

function sameSx(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) if (a[k] !== b[k]) return false;
  return true;
}

function codeKidsEqual(prevKids, nextKids) {
  if (!Array.isArray(prevKids) || !Array.isArray(nextKids) || prevKids.length !== nextKids.length) {
    return false;
  }
  for (let i = 0; i < nextKids.length; i += 1) {
    const a = prevKids[i];
    const b = nextKids[i];
    if (a === b) continue;
    if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
    if (normalizeKind(a.k) !== normalizeKind(b.k)) return false;
    if (textOf(a) !== textOf(b)) return false;
    if (a.cls !== b.cls) return false;
    if (computeClassName(a) !== computeClassName(b)) return false;
    if (strOrNull(a.id) !== strOrNull(b.id) || keyOf(a) !== keyOf(b)) return false;
    if (nonEmpty(a.aria) !== nonEmpty(b.aria) || a.dir !== b.dir || a.ev !== b.ev) return false;
    if (a.href !== b.href || !sameSx(a.sx, b.sx)) return false;
    if (kids(a).length > 0 || kids(b).length > 0) return false;
  }
  return true;
}

export function updateEl(el, node, k, tag) {
  const prevNode = META.get(el)?.node ?? null;
  META.set(el, { node, k, tag, island: strOrNull(node.island), chunk: strOrNull(node.chunk) });
  const baseCls = computeClassName(node);
  const customCls = node.sx ? ensureCustomStyleClass(el.ownerDocument, node.sx) : "";
  const cls = customCls ? `${baseCls} ${customCls}` : baseCls;
  if (k === "svg") {
    setAttr(el, "class", cls);
  } else if (el.className !== cls) {
    el.className = cls;
  }
  setAttr(el, "data-spur-id", strOrNull(node.id));
  setAttr(el, "data-spur-key", keyOf(node));
  const rawDir = typeof node.dir === "string" ? node.dir : "";
  setAttr(el, "dir", ALLOWED_DIRS.has(rawDir) ? rawDir : null);
  const evBits = typeof node.ev === "number" && Number.isFinite(node.ev) && node.ev > 0 && node.ev <= 15
    ? (node.ev | 0)
    : 0;
  setAttr(el, "data-spur-ev", evBits > 0 ? String(evBits) : null);
  let label = nonEmpty(node.aria); // `aria` on any node -> `aria-label`
  switch (k) {
    case "text":
      if (textOnly(k, node)) setText(el, textOf(node));
      break;
    case "heading": case "badge": case "span": case "strong": case "em": case "inline_code":
      setText(el, textOf(node));
      break;
    case "button":
      if (textOnly(k, node)) setText(el, textOf(node));
      setProp(el, "disabled", node.disabled === true);
      break;
    case "link": {
      const href = safeOrNull(node.href);
      if (textOnly(k, node)) setText(el, textOf(node));
      setAttr(el, "href", href);
      const reload = node.reload === true;
      const newTab = node.newTab === true;
      setAttr(el, "data-spur-reload", reload ? "1" : null);
      setAttr(el, "target", newTab ? "_blank" : null);
      const isHttp = href !== null && /^https?:/i.test(href);
      setAttr(el, "rel", newTab || isHttp ? "noopener noreferrer" : null);
      break;
    }
    case "code": {
      const codeEl = el.firstChild;
      const codeKids = kids(node);
      const prevKids = kids(prevNode);
      if (codeKids.length > 0) {
        if (codeEl.childNodes.length === codeKids.length && codeKidsEqual(prevKids, codeKids)) {
          break;
        }
        codeEl.textContent = "";
        const subSt = { doc: el.ownerDocument, ctx: {}, mounts: [], updates: [], dialogs: [] };
        for (const child of codeKids) codeEl.appendChild(createEl(child, subSt, "code"));
      } else {
        const txt = textOf(node);
        if (prevKids.length > 0 || (codeEl.children?.length ?? codeEl.childNodes.length) > 0) {
          codeEl.textContent = txt;
        } else {
          setText(codeEl, txt);
        }
      }
      break;
    }
    case "toggle":
      setProp(el.firstChild, "checked", node.checked === true);
      setProp(el.firstChild, "disabled", node.disabled === true);
      setText(el.lastChild, textOf(node));
      break;
    case "input": case "textarea": {
      if (k === "input") {
        const rawType = typeof node.inputType === "string" ? node.inputType : "";
        setAttr(el, "type", ALLOWED_INPUT_TYPES.has(rawType) ? rawType : "text");
        setAttr(el, "min", safeRangeBound(node.min));
        setAttr(el, "max", safeRangeBound(node.max));
        setAttr(el, "step", safeRangeStep(node.step));
      }
      // Set type/min/max/step before value so browsers do not clamp range values against stale bounds.
      // Only write when different: keeps focus, caret and selection intact.
      const v = strOrNull(node.value) ?? "";
      if (el.value !== v) el.value = v;
      setAttr(el, "placeholder", strOrNull(node.placeholder));
      label ??= strOrNull(node.placeholder);
      setProp(el, "disabled", node.disabled === true);
      const ro = node.readOnly === true;
      setProp(el, "readOnly", ro);
      setAttr(el, "readonly", ro ? "" : null);
      break;
    }
    case "select":
      setProp(el, "disabled", node.disabled === true); // value is synced after the options (`afterChildren`)
      break;
    case "option":
      setProp(el, "value", strOrNull(node.value) ?? "");
      setText(el, strOrNull(node.text) ?? "");
      setProp(el, "disabled", Boolean(node.disabled));
      break;
    case "dialog":
      label ??= nonEmpty(textOf(node)); // `open` is synced once the dialog is connected (`syncDialog`)
      break;
    case "image": {
      const src = safeOrNull(node.src);
      if (isSvgImageSrc(src)) {
        setAttr(el, "loading", null);
        setAttr(el, "decoding", "sync");
      } else {
        setAttr(el, "loading", "lazy");
        setAttr(el, "decoding", "async");
      }
      setAttr(el, "src", src);
      setAttr(el, "alt", strOrNull(node.alt) ?? "");
      break;
    }
    case "svg":
      setAttr(el, "viewBox", safeViewBox(node.viewBox));
      if (Array.isArray(node.shapes) && node.shapes.length > 0) {
        setAttr(el, "stroke", null);
        setAttr(el, "stroke-width", null);
        while (el.firstChild) el.removeChild(el.firstChild);
        const limit = Math.min(node.shapes.length, MAX_SVG_SHAPES);
        for (let i = 0; i < limit; i += 1) {
          const shapeEl = createSvgShape(el.ownerDocument, node.shapes[i]);
          if (shapeEl !== null) el.appendChild(shapeEl);
        }
      } else {
        setAttr(el, "stroke", "currentColor");
        setAttr(el, "stroke-width", "2");
        if (el.childNodes.length !== 1 || el.firstChild.tagName !== "PATH" || el.firstChild.hasAttribute("fill")) {
          while (el.firstChild) el.removeChild(el.firstChild);
          el.appendChild(createSvgNode(el.ownerDocument, "path"));
        }
        setAttr(el.firstChild, "d", safeSvgPath(node));
      }
      setAttr(el, "aria-hidden", label ? null : "true");
      break;
    case "island":
      setAttr(el, "data-spur-island", strOrNull(node.island));
      setAttr(el, "data-spur-chunk", strOrNull(node.chunk));
      break;
    default:
      break;
  }
  setAttr(el, "aria-label", label);
  applyA11y(el, node);
}

export function createEl(node, st, parentK) {
  const k = normalizeKind(node.k);
  const tag = tagFor(node, parentK);
  const el = k === "svg" ? createSvgNode(st.doc, "svg") : st.doc.createElement(tag);
  if (k === "button") el.setAttribute("type", "button");
  else if (k === "input") el.setAttribute("type", "text");
  else if (k === "toggle") {
    const box = st.doc.createElement("input");
    box.setAttribute("type", "checkbox");
    el.appendChild(box);
    el.appendChild(st.doc.createElement("span"));
  } else if (k === "code") el.appendChild(st.doc.createElement("code"));
  else if (k === "svg") {
    el.setAttribute("fill", "none");
    el.setAttribute("stroke", "currentColor");
    el.setAttribute("stroke-width", "2");
    el.setAttribute("stroke-linecap", "round");
    el.setAttribute("stroke-linejoin", "round");
    el.appendChild(createSvgNode(st.doc, "path"));
  } else if (k === "spacer") el.setAttribute("aria-hidden", "true");
  updateEl(el, node, k, tag);
  if (CONTAINERS.has(k) && k !== "code") for (const child of kids(node)) el.appendChild(createEl(child, st, k));
  afterChildren(el, node, k, st);
  if (k === "island") st.mounts.push([el, node]);
  return el;
}
