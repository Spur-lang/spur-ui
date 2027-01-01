// Deduplicated, allowlisted scoped CSS compiler for `UiNode.sx` (zero `innerHTML`, zero deps).
// Compiles validated base/state/responsive declarations into `.spur-x-<hash>` rules in a per-document
// `<style>` sheet using `CSSStyleSheet.insertRule` with a safe `createTextNode` fallback.

const HEX_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const RGBA_RE = /^rgba\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(0(?:\.\d{1,4})?|1(?:\.0{1,4})?|\.\d{1,4})\s*\)$/;
const VAR_RE = /^var\((--spur-[a-z-]+)\)$/;
const LENGTH_RE = /^(?:auto|fit-content|0|-?\d+(?:\.\d{1,2})?(?:px|rem|%|vw|vh|dvh))$/;
const CLASS_NAME_RE = /^[a-zA-Z_-][a-zA-Z0-9_-]*$/;

const ALLOWED_COLOR_VARS = new Set([
  "--spur-bg", "--spur-fg", "--spur-fg-muted",
  "--spur-surface", "--spur-surface-raised", "--spur-surface-sunken",
  "--spur-border", "--spur-border-strong", "--spur-glass",
  "--spur-primary", "--spur-accent", "--spur-info",
  "--spur-success", "--spur-warn", "--spur-danger",
  "--spur-on-primary", "--spur-focus",
]);

const BORDER_STYLES = new Set(["none", "solid", "dashed", "dotted"]);
const ASPECTS = new Set(["1/1", "4/3", "3/2", "16/9", "21/9"]);
const POSITIONS = new Set(["static", "relative", "absolute", "fixed", "sticky"]);
const OVERFLOWS = new Set(["visible", "hidden", "auto", "scroll", "clip"]);
const TEXT_ALIGNS = new Set(["left", "center", "right", "justify"]);
const CURSORS = new Set(["default", "pointer", "text", "grab", "grabbing", "move", "not-allowed"]);

const DISPLAYS = Object.freeze({
  none: "display:none",
  block: "display:block",
  "flex-row": "display:flex;flex-direction:row",
  "flex-col": "display:flex;flex-direction:column",
  grid: "display:grid",
});

const SHADOWS = Object.freeze({
  none: "none",
  xs: "0 1px 2px rgba(0,0,0,0.18)",
  sm: "0 1px 3px rgba(0,0,0,0.24),0 1px 2px rgba(0,0,0,0.16)",
  md: "0 4px 6px -1px rgba(0,0,0,0.28),0 2px 4px -2px rgba(0,0,0,0.2)",
  lg: "0 10px 15px -3px rgba(0,0,0,0.34),0 4px 6px -4px rgba(0,0,0,0.22)",
  xl: "0 20px 25px -5px rgba(0,0,0,0.42),0 8px 10px -6px rgba(0,0,0,0.26)",
  inner: "inset 0 2px 4px 0 rgba(0,0,0,0.3)",
  glow: "0 0 24px rgba(59,130,246,0.35),0 0 8px rgba(59,130,246,0.2)",
});

const TRANSITIONS = Object.freeze({
  none: "none",
  fast: "all 120ms cubic-bezier(0.2,0.7,0.2,1)",
  normal: "all 200ms cubic-bezier(0.2,0.7,0.2,1)",
  slow: "all 360ms cubic-bezier(0.2,0.7,0.2,1)",
  spring: "all 320ms cubic-bezier(0.34,1.56,0.64,1)",
});

const ANIMATIONS = Object.freeze({
  "fade-in": "spur-fade-in 360ms var(--spur-ease) both",
  "slide-up": "spur-slide-up 420ms var(--spur-ease) both",
  "slide-down": "spur-slide-down 420ms var(--spur-ease) both",
  "scale-in": "spur-scale-in 320ms var(--spur-ease) both",
  float: "spur-float 3000ms var(--spur-ease) infinite",
  pulse: "spur-pulse 2000ms var(--spur-ease) infinite",
});

const BREAKPOINTS = Object.freeze([
  ["sm", 640],
  ["md", 768],
  ["lg", 1024],
  ["xl", 1280],
]);

const MAX_CUSTOM_RULES = 32;

const SIMPLE_MEDIA_QUERIES = Object.freeze({
  touch: "@media (pointer:coarse)",
  mouse: "@media (pointer:fine)",
  portrait: "@media (orientation:portrait)",
  landscape: "@media (orientation:landscape)",
  dark: "@media (prefers-color-scheme:dark)",
  light: "@media (prefers-color-scheme:light)",
  reduced_motion: "@media (prefers-reduced-motion:reduce)",
  high_contrast: "@media (prefers-contrast:more)",
});

const STATES = Object.freeze([
  ["hover", ":hover"],
  ["focus", ":focus-visible"],
  ["active", ":active"],
]);

const LENGTH_PROPS = Object.freeze([
  ["w", ["width"]],
  ["h", ["height"]],
  ["minW", ["min-width"]],
  ["maxW", ["max-width"]],
  ["minH", ["min-height"]],
  ["maxH", ["max-height"]],
  ["padX", ["padding-left", "padding-right"]],
  ["padY", ["padding-top", "padding-bottom"]],
  ["padT", ["padding-top"]],
  ["padR", ["padding-right"]],
  ["padB", ["padding-bottom"]],
  ["padL", ["padding-left"]],
  ["m", ["margin"]],
  ["mX", ["margin-left", "margin-right"]],
  ["mY", ["margin-top", "margin-bottom"]],
  ["mT", ["margin-top"]],
  ["mR", ["margin-right"]],
  ["mB", ["margin-bottom"]],
  ["mL", ["margin-left"]],
  ["top", ["top"]],
  ["right", ["right"]],
  ["bottom", ["bottom"]],
  ["left", ["left"]],
]);

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isIntIn = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
const isSafeLength = (v) => typeof v === "string" && v.length <= 32 && LENGTH_RE.test(v);

/** Strict color allowlist: hex (#RGB/#RGBA/#RRGGBB/#RRGGBBAA), bounded rgba(), or allowlisted var(--spur-*). */
export function isSafeColor(v) {
  return normalizeColor(v) !== null;
}

function normalizeColor(v) {
  if (typeof v !== "string" || v.length === 0 || v.length > 64) return null;
  if (HEX_RE.test(v)) return v;
  const m = RGBA_RE.exec(v);
  if (m) {
    const r = Number(m[1]), g = Number(m[2]), b = Number(m[3]), a = Number(m[4]);
    if (r >= 0 && r <= 255 && g >= 0 && g <= 255 && b >= 0 && b <= 255 && a >= 0 && a <= 1) {
      return `rgba(${r},${g},${b},${m[4]})`;
    }
    return null;
  }
  const vm = VAR_RE.exec(v);
  if (vm && ALLOWED_COLOR_VARS.has(vm[1])) return `var(${vm[1]})`;
  return null;
}

function compileMediaQueryPrefix(q) {
  if (!isObj(q) || typeof q.k !== "string") return null;
  const k = q.k;
  if (k === "min_w") return isIntIn(q.px, 1, 10000) ? `@media (min-width:${q.px}px)` : null;
  if (k === "max_w") return isIntIn(q.px, 1, 10000) ? `@media (max-width:${q.px}px)` : null;
  if (k === "between_w") {
    return isIntIn(q.min, 1, 10000) && isIntIn(q.max, 1, 10000) && q.min <= q.max
      ? `@media (min-width:${q.min}px) and (max-width:${q.max}px)`
      : null;
  }
  if (k === "cq_min") return isIntIn(q.px, 1, 10000) ? `@container (min-width:${q.px}px)` : null;
  if (k === "cq_max") return isIntIn(q.px, 1, 10000) ? `@container (max-width:${q.px}px)` : null;
  if (Object.hasOwn(SIMPLE_MEDIA_QUERIES, k)) return SIMPLE_MEDIA_QUERIES[k];
  return null;
}

function compilePatchDecls(b) {
  if (!isObj(b)) return "";
  const d = [];

  // Colors & gradient
  const bg = normalizeColor(b.bg);
  if (bg !== null) d.push(`background-color:${bg}`);
  const fg = normalizeColor(b.fg);
  if (fg !== null) d.push(`color:${fg}`);
  const bc = normalizeColor(b.borderColor);
  if (bc !== null) d.push(`border-color:${bc}`);
  if (isObj(b.gradient)) {
    const g = b.gradient;
    const kind = g.kind;
    if (kind === "radial") {
      const from = normalizeColor(g.from);
      const to = normalizeColor(g.to);
      if (from !== null && to !== null) {
        d.push(`background-image:radial-gradient(circle,${from},${to})`);
      }
    } else if (kind === "linear3") {
      if (isIntIn(g.angle, -360, 360)) {
        const from = normalizeColor(g.from);
        const via = normalizeColor(g.via);
        const to = normalizeColor(g.to);
        if (from !== null && via !== null && to !== null) {
          d.push(`background-image:linear-gradient(${g.angle}deg,${from},${via},${to})`);
        }
      }
    } else if (kind === undefined || kind === "linear") {
      if (isIntIn(g.angle, -360, 360)) {
        const from = normalizeColor(g.from);
        const to = normalizeColor(g.to);
        if (from !== null && to !== null) {
          d.push(`background-image:linear-gradient(${g.angle}deg,${from},${to})`);
        }
      }
    }
  }
  if (b.textGradient === true) {
    d.push("background-clip:text");
    d.push("-webkit-background-clip:text");
    d.push("color:transparent");
  }

  // Border, shadow, effects, radius
  if (isIntIn(b.borderW, 0, 16)) d.push(`border-width:${b.borderW}px`);
  if (typeof b.borderStyle === "string" && BORDER_STYLES.has(b.borderStyle)) d.push(`border-style:${b.borderStyle}`);
  if (typeof b.shadow === "string" && Object.hasOwn(SHADOWS, b.shadow)) d.push(`box-shadow:${SHADOWS[b.shadow]}`);
  if (isIntIn(b.opacity, 0, 100)) d.push(`opacity:${b.opacity / 100}`);
  if (isIntIn(b.blur, 0, 40)) d.push(`filter:blur(${b.blur}px)`);
  if (isIntIn(b.backdropBlur, 0, 40)) {
    d.push(`-webkit-backdrop-filter:blur(${b.backdropBlur}px)`);
    d.push(`backdrop-filter:blur(${b.backdropBlur}px)`);
  }
  if (isIntIn(b.radiusPx, 0, 999)) d.push(`border-radius:${b.radiusPx}px`);

  // Lengths (size, padding, margin, inset)
  for (const [key, cssProps] of LENGTH_PROPS) {
    const val = b[key];
    if (!isSafeLength(val)) continue;
    for (const prop of cssProps) d.push(`${prop}:${val}`);
  }

  // Layout, grid & positioning
  if (typeof b.aspect === "string" && ASPECTS.has(b.aspect)) d.push(`aspect-ratio:${b.aspect}`);
  if (isIntIn(b.gapPx, 0, 256)) d.push(`gap:${b.gapPx}px`);
  if (typeof b.display === "string" && Object.hasOwn(DISPLAYS, b.display)) d.push(DISPLAYS[b.display]);
  if (isIntIn(b.cols, 1, 12)) d.push(`grid-template-columns:repeat(${b.cols},minmax(0,1fr))`);
  if (isIntIn(b.colSpan, 1, 12)) d.push(`grid-column:span ${b.colSpan} / span ${b.colSpan}`);
  if (isIntIn(b.rowSpan, 1, 12)) d.push(`grid-row:span ${b.rowSpan} / span ${b.rowSpan}`);
  if (typeof b.pos === "string" && POSITIONS.has(b.pos)) d.push(`position:${b.pos}`);
  if (isIntIn(b.z, -10, 9999)) d.push(`z-index:${b.z}`);
  if (typeof b.overflow === "string" && OVERFLOWS.has(b.overflow)) d.push(`overflow:${b.overflow}`);
  if (b.shrink === 0 || b.shrink === 1) d.push(`flex-shrink:${b.shrink}`);
  if (b.container === true) d.push("container-type:inline-size");

  // Typography
  if (typeof b.textAlign === "string" && TEXT_ALIGNS.has(b.textAlign)) d.push(`text-align:${b.textAlign}`);
  if (isIntIn(b.fontPx, 8, 144)) d.push(`font-size:${b.fontPx}px`);
  if (isIntIn(b.lineH, 80, 300)) d.push(`line-height:${b.lineH / 100}`);
  if (isIntIn(b.track, -20, 50)) d.push(`letter-spacing:${b.track / 100}em`);
  if (isIntIn(b.lineClamp, 1, 12)) {
    d.push("display:-webkit-box");
    d.push("-webkit-box-orient:vertical");
    d.push(`-webkit-line-clamp:${b.lineClamp}`);
    d.push("overflow:hidden");
  }
  if (b.italic === true) d.push("font-style:italic");
  if (b.underline === true) d.push("text-decoration:underline");
  if (b.uppercase === true) d.push("text-transform:uppercase");
  if (b.truncate === true) {
    d.push("overflow:hidden");
    d.push("text-overflow:ellipsis");
    d.push("white-space:nowrap");
  }

  // Interaction, transition & combined transform
  if (typeof b.cursor === "string" && CURSORS.has(b.cursor)) d.push(`cursor:${b.cursor}`);
  if (typeof b.transition === "string" && Object.hasOwn(TRANSITIONS, b.transition)) {
    d.push(`transition:${TRANSITIONS[b.transition]}`);
  }
  if (typeof b.anim === "string" && Object.hasOwn(ANIMATIONS, b.anim)) {
    d.push(`animation:${ANIMATIONS[b.anim]}`);
  }
  if (isIntIn(b.animDelay, 0, 5000)) {
    d.push(`animation-delay:${b.animDelay}ms`);
  }
  const tf = [];
  if (isIntIn(b.tx, -2000, 2000)) tf.push(`translateX(${b.tx}px)`);
  if (isIntIn(b.ty, -2000, 2000)) tf.push(`translateY(${b.ty}px)`);
  if (isIntIn(b.rot, -360, 360)) tf.push(`rotate(${b.rot}deg)`);
  if (isIntIn(b.scale, 50, 200)) tf.push(`scale(${b.scale / 100})`);
  if (tf.length > 0) d.push(`transform:${tf.join(" ")}`);

  return d.join(";");
}

function compileSlots(sx) {
  if (!isObj(sx)) return null;
  const baseObj = isObj(sx.base) ? { ...sx, ...sx.base } : sx;
  const customRules = [];
  if (Array.isArray(sx.rules)) {
    const scanLimit = Math.min(sx.rules.length, MAX_CUSTOM_RULES * 4);
    for (let i = 0; i < scanLimit && customRules.length < MAX_CUSTOM_RULES; i += 1) {
      const entry = sx.rules[i];
      if (!isObj(entry)) continue;
      const prefix = compileMediaQueryPrefix(entry.q);
      if (prefix === null) continue;
      const decls = compilePatchDecls(entry.p);
      if (!decls) continue;
      customRules.push([prefix, decls]);
    }
  }
  const slots = {
    base: compilePatchDecls(baseObj),
    hover: compilePatchDecls(sx.hover),
    focus: compilePatchDecls(sx.focus),
    active: compilePatchDecls(sx.active),
    sm: compilePatchDecls(sx.sm),
    md: compilePatchDecls(sx.md),
    lg: compilePatchDecls(sx.lg),
    xl: compilePatchDecls(sx.xl),
    rules: customRules,
  };
  if (
    !slots.base && !slots.hover && !slots.focus && !slots.active &&
    !slots.sm && !slots.md && !slots.lg && !slots.xl &&
    customRules.length === 0
  ) {
    return null;
  }
  return slots;
}

function rulesFromSlots(className, slots) {
  const rules = [];
  if (slots.base) rules.push(`.${className}{${slots.base}}`);
  for (const [key, pseudo] of STATES) {
    if (slots[key]) rules.push(`.${className}${pseudo}{${slots[key]}}`);
  }
  for (const [key, minW] of BREAKPOINTS) {
    if (slots[key]) rules.push(`@media (min-width:${minW}px){.${className}{${slots[key]}}}`);
  }
  for (const [prefix, decls] of slots.rules) {
    rules.push(`${prefix}{.${className}{${decls}}}`);
  }
  return rules;
}

/** Pure compiler: turn a validated `sx` payload into deterministic CSS rules for `.${className}`. */
export function compileCustomStyleRules(className, sx) {
  if (typeof className !== "string" || !CLASS_NAME_RE.test(className)) return [];
  const slots = compileSlots(sx);
  return slots === null ? [] : rulesFromSlots(className, slots);
}

/** Fast deterministic 64-bit FNV-1a pair encoded in compact base36. */
function hashCanonical(str) {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < str.length; i += 1) {
    const c = str.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return ((h1 >>> 0).toString(36) + (h2 >>> 0).toString(36)).slice(0, 12);
}

const DOC_CACHE = new WeakMap();

function getDocState(doc) {
  let state = DOC_CACHE.get(doc);
  if (state !== undefined) return state;
  state = { styleEl: null, cache: new Map(), inserted: new Set() };
  DOC_CACHE.set(doc, state);
  return state;
}

function ensureStyleEl(doc, state) {
  if (state.styleEl !== null) return state.styleEl;
  if (!doc || typeof doc.createElement !== "function") return null;
  const styleEl = doc.createElement("style");
  styleEl.setAttribute("data-spur-custom-styles", "1");
  const head = doc.head ?? null;
  if (head && typeof head.querySelector === "function") {
    const anchor = head.querySelector('style[data-spur-ssr-sheet="1"]')
      ?? head.querySelector('style[data-spur-ssr-styles="1"]');
    const parent = anchor?.parentNode ?? head;
    if (anchor && typeof parent.insertBefore === "function") {
      parent.insertBefore(styleEl, anchor);
      state.styleEl = styleEl;
      return styleEl;
    }
  }
  const host = head ?? doc.documentElement ?? doc.body ?? null;
  if (host && typeof host.appendChild === "function") host.appendChild(styleEl);
  state.styleEl = styleEl;
  return styleEl;
}

function insertRuleSafe(doc, styleEl, rule) {
  const sheet = styleEl?.sheet;
  if (sheet && typeof sheet.insertRule === "function") {
    try {
      sheet.insertRule(rule, sheet.cssRules ? sheet.cssRules.length : 0);
      return;
    } catch { /* fall through to safe text node insertion */ }
  }
  if (styleEl && doc && typeof doc.createTextNode === "function" && typeof styleEl.appendChild === "function") {
    styleEl.appendChild(doc.createTextNode(`${rule}\n`));
  }
}

/**
 * Compile and inject deduplicated rules for `sx` into `doc`'s managed `<style>` sheet.
 * Returns the `.spur-x-<hash>` class name, or `""` when `sx` produces no valid declarations.
 */
export function ensureCustomStyleClass(doc, sx) {
  const slots = compileSlots(sx);
  if (slots === null) return "";
  const baseKey = `${slots.base}|${slots.hover}|${slots.focus}|${slots.active}|${slots.sm}|${slots.md}|${slots.lg}|${slots.xl}`;
  const rulesKey = slots.rules.length > 0
    ? `|${slots.rules.map(([prefix, decls]) => `${prefix}=${decls}`).join("\x1f")}`
    : "";
  const canonicalKey = `${baseKey}${rulesKey}`;
  if (!doc || typeof doc !== "object") return `spur-x-${hashCanonical(canonicalKey)}`;

  const state = getDocState(doc);
  const existing = state.cache.get(canonicalKey);
  if (existing !== undefined) return existing;

  let className = `spur-x-${hashCanonical(canonicalKey)}`;
  let suffix = 1;
  while (state.inserted.has(className)) {
    className = `spur-x-${hashCanonical(canonicalKey)}-${suffix++}`;
  }
  state.cache.set(canonicalKey, className);
  state.inserted.add(className);

  const styleEl = ensureStyleEl(doc, state);
  const rules = rulesFromSlots(className, slots);
  for (const rule of rules) insertRuleSafe(doc, styleEl, rule);
  return className;
}

/** Ensure custom style rules exist in `doc` and attach the class to `el` if provided. */
export function applyCustomStyle(doc, el, sx) {
  const className = ensureCustomStyleClass(doc, sx);
  if (className && el) {
    if (el.tagName === "SVG" || el.namespaceURI === "http://www.w3.org/2000/svg") {
      const cur = el.getAttribute?.("class") ?? "";
      if (!cur.split(" ").includes(className)) {
        el.setAttribute?.("class", cur ? `${cur} ${className}` : className);
      }
    } else if (typeof el.className === "string") {
      if (!el.className.split(" ").includes(className)) {
        el.className = el.className ? `${el.className} ${className}` : className;
      }
    }
  }
  return className;
}
