// Element creation and in-place attribute/text updates for the spur-ui-web DOM patcher.
// Text only ever goes through `textContent`; URLs only through `isSafeUrl`; SVG paths and custom
// `sx` rules pass strict allowlists (zero `innerHTML`).
import { CONTAINERS, computeClassName, normalizeKind } from "./dom_style.mjs";
import { ensureCustomStyleClass } from "./dom_custom_style.mjs";
import { afterChildren } from "./dom_forms.mjs";
import { applyA11y } from "./dom_a11y.mjs";
import { META, keyOf, kids, nonEmpty, safeOrNull, setAttr, setProp, setText, strOrNull, tagFor, textOf } from "./dom_util.mjs";

const SVG_NS = "http://www.w3.org/2000/svg";
const VIEWBOX_RE = /^-?\d+(?:\.\d+)?\s+-?\d+(?:\.\d+)?\s+\d+(?:\.\d+)?\s+\d+(?:\.\d+)?$/;
const SVG_PATH_RE = /^[0-9a-zA-Z.,\-\s]+$/;
const MAX_SVG_PATH_LEN = 4096;

/** A `button` / `link` with no children renders its `text`; with children, the children are its label. */
export const textOnly = (k, node) => (k === "button" || k === "link") && kids(node).length === 0;

function createSvgNode(doc, tag) {
  return typeof doc.createElementNS === "function" ? doc.createElementNS(SVG_NS, tag) : doc.createElement(tag);
}

function safeViewBox(v) {
  if (typeof v !== "string") return "0 0 24 24";
  const trimmed = v.trim();
  return VIEWBOX_RE.test(trimmed) ? trimmed : "0 0 24 24";
}

function safeSvgPath(node) {
  const raw = node.svgPath !== undefined ? node.svgPath
    : node.d !== undefined ? node.d
      : node.path !== undefined ? node.path
        : node.text;
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_SVG_PATH_LEN) return null;
  return SVG_PATH_RE.test(raw) ? raw : null;
}

export function updateEl(el, node, k, tag) {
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
  let label = nonEmpty(node.aria); // `aria` on any node -> `aria-label`
  switch (k) {
    case "text": case "heading": case "badge":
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
      setAttr(el, "rel", href !== null && /^https?:/i.test(href) ? "noopener noreferrer" : null);
      break;
    }
    case "code":
      setText(el.firstChild, textOf(node));
      break;
    case "toggle":
      setProp(el.firstChild, "checked", node.checked === true);
      setProp(el.firstChild, "disabled", node.disabled === true);
      setText(el.lastChild, textOf(node));
      break;
    case "input": case "textarea": {
      // Only write when different: keeps focus, caret and selection intact.
      const v = strOrNull(node.value) ?? "";
      if (el.value !== v) el.value = v;
      setAttr(el, "placeholder", strOrNull(node.placeholder));
      label ??= strOrNull(node.placeholder);
      setProp(el, "disabled", node.disabled === true);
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
    case "image":
      setAttr(el, "src", safeOrNull(node.src));
      setAttr(el, "alt", strOrNull(node.alt) ?? "");
      break;
    case "svg":
      setAttr(el, "viewBox", safeViewBox(node.viewBox));
      if (el.firstChild) setAttr(el.firstChild, "d", safeSvgPath(node));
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
  else if (k === "image") {
    el.setAttribute("loading", "lazy");
    el.setAttribute("decoding", "async");
  } else if (k === "svg") {
    el.setAttribute("fill", "none");
    el.setAttribute("stroke", "currentColor");
    el.setAttribute("stroke-width", "2");
    el.setAttribute("stroke-linecap", "round");
    el.setAttribute("stroke-linejoin", "round");
    el.appendChild(createSvgNode(st.doc, "path"));
  } else if (k === "spacer") el.setAttribute("aria-hidden", "true");
  updateEl(el, node, k, tag);
  if (CONTAINERS.has(k)) for (const child of kids(node)) el.appendChild(createEl(child, st, k));
  afterChildren(el, node, k, st);
  if (k === "island") st.mounts.push([el, node]);
  return el;
}
