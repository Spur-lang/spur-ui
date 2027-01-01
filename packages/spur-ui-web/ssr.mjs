// Zero-dependency Node ESM build-time SSR prerenderer for `spur-ui/v1` frames and WASM apps.
// Mirrors `dom_build.mjs`, `dom_style.mjs`, `dom_custom_style.mjs`, `dom_a11y.mjs`, and `dom_util.mjs`
// so SSR HTML + scoped CSS have 100% parity with browser hydration (Zero-FOUC).

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { loadSpur, resolveSpurApp } from "./app_boot.mjs";
import { ALLOWED_ARIA_ROLES } from "./dom_a11y.mjs";
import { ALLOWED_DIRS, ALLOWED_INPUT_TYPES, isSvgImageSrc, safeRangeBound, safeRangeStep } from "./dom_build.mjs";
import { compileCustomStyleRules, ensureCustomStyleClass, isSafeColor } from "./dom_custom_style.mjs";
import { CONTAINERS, computeClassName, isSafeUrl, normalizeKind } from "./dom_style.mjs";
import { isNode, keyOf, kids, nonEmpty, safeOrNull, strOrNull, tagFor, textOf } from "./dom_util.mjs";

const ALLOWED_LIVE = new Set(["polite", "assertive"]);
const ALLOWED_HASPOPUP = new Set(["listbox", "menu", "dialog", "true"]);
const ALLOWED_SORT = new Set(["none", "ascending", "descending"]);
const SAFE_ID_RE = /^[A-Za-z0-9_:-]{1,128}$/;
const MAX_ID_LIST_LEN = 256;
const VIEWBOX_RE = /^-?\d+(?:\.\d+)?\s+-?\d+(?:\.\d+)?\s+\d+(?:\.\d+)?\s+\d+(?:\.\d+)?$/;
const SVG_PATH_RE = /^[0-9a-zA-Z.,\-\s]+$/;
const MAX_SVG_PATH_LEN = 4096;
const MAX_SVG_SHAPES = 256;
const MAX_TREE_DEPTH = 256;

const own = (obj, key) => (Object.hasOwn(obj, key) ? obj[key] : undefined);
const isNonEmptyA11y = (v) =>
  v !== null && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length > 0;
const triState = (v) => (typeof v === "boolean" ? (v ? "true" : "false") : null);
const boolFlag = (v) => (v === true ? "true" : null);
const safeId = (v) => (typeof v === "string" && SAFE_ID_RE.test(v) ? v : null);
const safeTabIndex = (v) => (v === 0 ? "0" : v === -1 ? "-1" : null);

function escapeHtml(raw) {
  return String(raw)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function attrStr(name, value) {
  if (value === null || value === undefined || value === "") return "";
  return ` ${name}="${escapeHtml(value)}"`;
}

function attrAlways(name, value) {
  return ` ${name}="${escapeHtml(value ?? "")}"`;
}

function safeIdList(v) {
  if (typeof v !== "string" || v.length === 0 || v.length > MAX_ID_LIST_LEN) return null;
  const tokens = v.split(" ").filter((t) => t.length > 0);
  if (tokens.length === 0) return null;
  for (const tok of tokens) {
    if (!SAFE_ID_RE.test(tok)) return null;
  }
  return tokens.join(" ");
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

function renderShapePaint(sh) {
  let out = attrAlways("fill", safeSvgColor(sh.fill) ?? "none");
  const stroke = safeSvgColor(sh.stroke);
  if (stroke !== null) out += attrStr("stroke", stroke);
  if (typeof sh.sw === "number" && Number.isFinite(sh.sw)) {
    const sw = Math.min(32, Math.max(0, sh.sw));
    out += attrStr("stroke-width", String(sw));
  }
  if (typeof sh.op === "number" && Number.isFinite(sh.op)) {
    const op = Math.min(100, Math.max(0, sh.op));
    out += attrStr("opacity", String(op / 100));
  }
  return out;
}

function renderSvgShape(sh) {
  if (sh === null || typeof sh !== "object") return "";
  if (sh.t === "path") {
    const d = safePathData(sh.d);
    if (d === null) return "";
    return `<path d="${escapeHtml(d)}"${renderShapePaint(sh)}></path>`;
  }
  if (sh.t === "circle") {
    const cx = safeSvgNum(sh.x, -10000, 10000);
    const cy = safeSvgNum(sh.y, -10000, 10000);
    const r = safeSvgNum(sh.r, 0, 10000);
    if (cx === null || cy === null || r === null) return "";
    return `<circle cx="${cx}" cy="${cy}" r="${r}"${renderShapePaint(sh)}></circle>`;
  }
  if (sh.t === "rect") {
    const x = safeSvgNum(sh.x, -10000, 10000);
    const y = safeSvgNum(sh.y, -10000, 10000);
    const w = safeSvgNum(sh.w, 0, 10000);
    const h = safeSvgNum(sh.h, 0, 10000);
    if (x === null || y === null || w === null || h === null) return "";
    const rx = safeSvgNum(sh.rx, 0, 10000);
    const rxAttr = rx !== null && sh.rx > 0 ? ` rx="${rx}"` : "";
    return `<rect x="${x}" y="${y}" width="${w}" height="${h}"${rxAttr}${renderShapePaint(sh)}></rect>`;
  }
  if (sh.t === "line") {
    const x1 = safeSvgNum(sh.x, -10000, 10000);
    const y1 = safeSvgNum(sh.y, -10000, 10000);
    const x2 = safeSvgNum(sh.x2, -10000, 10000);
    const y2 = safeSvgNum(sh.y2, -10000, 10000);
    if (x1 === null || y1 === null || x2 === null || y2 === null) return "";
    return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"${renderShapePaint(sh)}></line>`;
  }
  return "";
}

/** Pre-pass matching `dom_a11y.mjs::syncReferencedA11yIds`: find first target node per referenced ID. */
function collectReferencedIdTargets(rootNode) {
  const refs = new Set();
  const firstBySpurId = new Map();
  const walk = (node, depth) => {
    if (!isNode(node) || depth > MAX_TREE_DEPTH) return;
    const spurId = strOrNull(node.id);
    if (spurId !== null && SAFE_ID_RE.test(spurId) && !firstBySpurId.has(spurId)) {
      firstBySpurId.set(spurId, node);
    }
    const a = node.a11y;
    if (isNonEmptyA11y(a)) {
      const c = safeId(own(a, "controls"));
      if (c !== null) refs.add(c);
      const ad = safeId(own(a, "activeDescendant"));
      if (ad !== null) refs.add(ad);
      const db = safeIdList(own(a, "describedBy"));
      if (db !== null) for (const tok of db.split(" ")) refs.add(tok);
      const lb = safeIdList(own(a, "labelledBy"));
      if (lb !== null) for (const tok of lb.split(" ")) refs.add(tok);
    }
    for (const child of kids(node)) walk(child, depth + 1);
  };
  walk(rootNode, 0);

  const syncedTargets = new WeakSet();
  for (const id of refs) {
    const target = firstBySpurId.get(id);
    if (target) syncedTargets.add(target);
  }
  return syncedTargets;
}

function collectStyleClass(ctx, sx) {
  if (!sx || typeof sx !== "object") return "";
  const rawClass = ensureCustomStyleClass(null, sx);
  if (!rawClass) return "";
  const canonicalRules = compileCustomStyleRules("x", sx);
  if (canonicalRules.length === 0) return "";
  const canonicalKey = canonicalRules.join("\n");
  const existing = ctx.styleCache.get(canonicalKey);
  if (existing !== undefined) return existing;

  let className = rawClass;
  let suffix = 1;
  while (ctx.usedClasses.has(className)) {
    className = `${rawClass}-${suffix++}`;
  }
  ctx.styleCache.set(canonicalKey, className);
  ctx.usedClasses.add(className);
  for (const rule of compileCustomStyleRules(className, sx)) {
    ctx.cssRules.push(rule);
  }
  return className;
}

function renderA11yAttrs(node, syncedTargets) {
  const a = node.a11y;
  const hasA11y = isNonEmptyA11y(a);
  const rawId = strOrNull(node.id);
  const domId = rawId !== null && SAFE_ID_RE.test(rawId) ? rawId : null;
  if (!hasA11y) {
    return domId !== null && syncedTargets.has(node) ? attrStr("id", domId) : "";
  }
  let out = "";
  const role = own(a, "role");
  if (typeof role === "string" && ALLOWED_ARIA_ROLES.has(role)) out += attrStr("role", role);
  out += attrStr("aria-expanded", triState(own(a, "expanded")));
  out += attrStr("aria-selected", triState(own(a, "selected")));
  out += attrStr("aria-pressed", triState(own(a, "pressed")));
  out += attrStr("aria-checked", triState(own(a, "checked")));
  out += attrStr("aria-invalid", boolFlag(own(a, "invalid")));
  out += attrStr("aria-required", boolFlag(own(a, "required")));
  out += attrStr("aria-modal", boolFlag(own(a, "modal")));
  out += attrStr("aria-busy", boolFlag(own(a, "busy")));
  const live = own(a, "live");
  if (typeof live === "string" && ALLOWED_LIVE.has(live)) out += attrStr("aria-live", live);
  const hasPopup = own(a, "hasPopup");
  if (typeof hasPopup === "string" && ALLOWED_HASPOPUP.has(hasPopup)) out += attrStr("aria-haspopup", hasPopup);
  const sort = own(a, "sort");
  if (typeof sort === "string" && ALLOWED_SORT.has(sort)) out += attrStr("aria-sort", sort);
  out += attrStr("aria-controls", safeId(own(a, "controls")));
  out += attrStr("aria-activedescendant", safeId(own(a, "activeDescendant")));
  out += attrStr("aria-describedby", safeIdList(own(a, "describedBy")));
  out += attrStr("aria-labelledby", safeIdList(own(a, "labelledBy")));
  out += attrStr("tabindex", safeTabIndex(own(a, "tabIndex")));
  if (own(a, "navKeys") === true) out += ' data-spur-nav-keys="1"';
  if (own(a, "dismissOutside") === true) out += ' data-spur-dismiss-outside="1"';
  if (domId !== null) out += attrStr("id", domId);
  return out;
}

function renderCommonAttrs(node, k, ctx) {
  const baseCls = computeClassName(node);
  const sxCls = node.sx ? collectStyleClass(ctx, node.sx) : "";
  const cls = sxCls ? `${baseCls} ${sxCls}` : baseCls;
  let out = attrAlways("class", cls);
  out += attrStr("data-spur-id", strOrNull(node.id));
  out += attrStr("data-spur-key", keyOf(node));
  const rawDir = typeof node.dir === "string" ? node.dir : "";
  if (ALLOWED_DIRS.has(rawDir)) out += attrStr("dir", rawDir);
  if (typeof node.ev === "number" && Number.isFinite(node.ev) && node.ev > 0 && node.ev <= 15) {
    out += attrStr("data-spur-ev", String(node.ev | 0));
  }
  let label = nonEmpty(node.aria);
  if (label === null && (k === "input" || k === "textarea")) label = strOrNull(node.placeholder);
  else if (label === null && k === "dialog") label = nonEmpty(textOf(node));
  out += attrStr("aria-label", label);
  out += renderA11yAttrs(node, ctx.syncedTargets);
  return { attrs: out, hasLabel: Boolean(label) };
}

function renderNode(node, parentK, selectValue, ctx, depth) {
  if (!isNode(node) || depth > MAX_TREE_DEPTH) return "";
  const k = normalizeKind(node.k);
  const { attrs: commonAttrs, hasLabel } = renderCommonAttrs(node, k, ctx);

  if (k === "svg") {
    const hasShapes = Array.isArray(node.shapes) && node.shapes.length > 0;
    let open = `<svg xmlns="http://www.w3.org/2000/svg"${commonAttrs} viewBox="${escapeHtml(safeViewBox(node.viewBox))}" fill="none" stroke-linecap="round" stroke-linejoin="round"`;
    if (!hasShapes) open += ' stroke="currentColor" stroke-width="2"';
    if (!hasLabel) open += ' aria-hidden="true"';
    open += ">";
    let body = "";
    if (hasShapes) {
      const limit = Math.min(node.shapes.length, MAX_SVG_SHAPES);
      for (let i = 0; i < limit; i += 1) body += renderSvgShape(node.shapes[i]);
    } else {
      const d = safeSvgPath(node);
      if (d !== null) body = `<path d="${escapeHtml(d)}"></path>`;
    }
    return `${open}${body}</svg>`;
  }

  const tag = tagFor(node, parentK);
  let open = `<${tag}`;
  if (k === "button") open += ' type="button"';
  else if (k === "input") {
    const rawType = typeof node.inputType === "string" ? node.inputType : "";
    const inputType = ALLOWED_INPUT_TYPES.has(rawType) ? rawType : "text";
    open += attrAlways("type", inputType);
  }
  open += commonAttrs;

  if (k === "input" || k === "textarea") {
    const val = strOrNull(node.value) ?? "";
    if (k === "input") {
      open += attrStr("min", safeRangeBound(node.min));
      open += attrStr("max", safeRangeBound(node.max));
      open += attrStr("step", safeRangeStep(node.step));
      if (val.length > 0) open += attrStr("value", val);
    }
    open += attrStr("placeholder", strOrNull(node.placeholder));
    if (node.disabled === true) open += " disabled";
    if (node.readOnly === true) open += " readonly";
  } else if (k === "button" || k === "select") {
    if (node.disabled === true) open += " disabled";
  } else if (k === "option") {
    const val = strOrNull(node.value) ?? "";
    open += attrAlways("value", val);
    if (selectValue !== null && selectValue.length > 0 && selectValue === val) open += " selected";
    if (Boolean(node.disabled)) open += " disabled";
  } else if (k === "image") {
    const src = isSafeUrl(node.src) ? node.src : null;
    if (src !== null) open += attrStr("src", src);
    open += attrAlways("alt", strOrNull(node.alt) ?? "");
    open += isSvgImageSrc(src) ? ' decoding="sync"' : ' loading="lazy" decoding="async"';
  } else if (k === "island") {
    open += attrStr("data-spur-island", strOrNull(node.island));
    open += attrStr("data-spur-chunk", strOrNull(node.chunk));
  } else if (k === "link") {
    const href = safeOrNull(node.href);
    const isHttp = href !== null && /^https?:/i.test(href);
    if (href !== null) {
      open += attrStr("href", href);
    }
    if (node.reload === true) open += ' data-spur-reload="1"';
    if (node.newTab === true) open += ' target="_blank"';
    if (node.newTab === true || isHttp) open += ' rel="noopener noreferrer"';
  } else if (k === "spacer") {
    open += ' aria-hidden="true"';
  } else if (k === "dialog") {
    if (node.open === true) open += " open";
  }

  open += ">";
  if (k === "input" || k === "divider" || k === "image") return open;

  if (k === "toggle") {
    let cb = '<input type="checkbox"';
    if (node.checked === true) cb += " checked";
    if (node.disabled === true) cb += " disabled";
    cb += ">";
    return `${open}${cb}<span>${escapeHtml(textOf(node))}</span></label>`;
  }

  if (k === "textarea") {
    return `${open}${escapeHtml(strOrNull(node.value) ?? "")}</textarea>`;
  }

  if (k === "code") {
    const codeKids = kids(node);
    const inner = codeKids.length > 0
      ? codeKids.map((c) => renderNode(c, "code", null, ctx, depth + 1)).join("")
      : escapeHtml(textOf(node));
    return `${open}<code>${inner}</code></pre>`;
  }

  const nodeKids = kids(node);
  if (CONTAINERS.has(k) && nodeKids.length > 0) {
    const childSel = k === "select" ? (strOrNull(node.value) ?? "") : null;
    const inner = nodeKids.map((c) => renderNode(c, k, childSel, ctx, depth + 1)).join("");
    return `${open}${inner}</${tag}>`;
  }

  if (
    k === "text" || k === "heading" || k === "button" || k === "link" ||
    k === "badge" || k === "span" || k === "strong" || k === "em" ||
    k === "inline_code" || k === "option"
  ) {
    return `${open}${escapeHtml(textOf(node))}</${tag}>`;
  }

  return `${open}</${tag}>`;
}

/**
 * Render a `spur-ui/v1` UiFrame (or JSON string) into Zero-FOUC SSR `{ title, html, css }`.
 */
export function renderFrameToSsr(frameOrJson) {
  let frame = frameOrJson;
  if (typeof frameOrJson === "string") {
    if (frameOrJson.trim() === "") return { title: "", html: "", css: "" };
    frame = JSON.parse(frameOrJson);
  }
  if (!isNode(frame)) return { title: "", html: "", css: "" };
  const title = typeof frame.title === "string" ? frame.title : "";
  if (!isNode(frame.tree)) return { title, html: "", css: "" };

  const ctx = {
    syncedTargets: collectReferencedIdTargets(frame.tree),
    styleCache: new Map(),
    usedClasses: new Set(),
    cssRules: [],
  };
  const html = renderNode(frame.tree, null, null, ctx, 0);
  const css = ctx.cssRules.length > 0 ? `${ctx.cssRules.join("\n")}\n` : "";
  return { title, html, css };
}

/**
 * Load a compiled Spur `.wasm` + `.wasm.mjs` module via `loadSpur` + `resolveSpurApp` and
 * prerender each route into a `Map<route, { title, html, css }>`.
 */
export async function prerenderWasmRoutes({ wasmPath, loaderPath = "", routes = ["/"] } = {}) {
  if (typeof wasmPath !== "string" || wasmPath.trim() === "") {
    throw new Error("prerenderWasmRoutes requires wasmPath");
  }
  const absWasm = path.resolve(wasmPath);
  const effectiveLoader = loaderPath
    ? path.resolve(loaderPath)
    : (fs.existsSync(`${absWasm}.mjs`) ? `${absWasm}.mjs` : "");
  if (!effectiveLoader) {
    throw new Error(`prerenderWasmRoutes requires loaderPath (missing ${absWasm}.mjs)`);
  }

  const fetchImpl = async (url) => {
    const buf = await fs.promises.readFile(url);
    return {
      ok: true,
      status: 200,
      async arrayBuffer() {
        return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
      },
    };
  };
  const importImpl = (spec) => import(pathToFileURL(spec).href);

  const raw = await loadSpur({
    wasmUrl: absWasm,
    bridgeUrl: effectiveLoader,
    fetchImpl,
    importImpl,
    base: null,
  });
  const app = resolveSpurApp(raw);

  const routeList = Array.isArray(routes) && routes.length > 0 ? routes : ["/"];
  const results = new Map();
  for (const route of routeList) {
    const routePath = typeof route === "string" && route.length > 0 ? route : "/";
    const frameJson = app.spurAppInit(routePath);
    results.set(routePath, renderFrameToSsr(frameJson));
  }
  return results;
}
