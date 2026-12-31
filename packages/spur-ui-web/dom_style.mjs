// spur-ui/v1 style tokens, kinds and URL safety for the spur-ui-web DOM patcher.
// Every class comes from an allowlist; every URL passes `isSafeUrl`.

// Mirrors `src/ui/types.spur::acceptsChildren` (button / link hold children, e.g. icon + label).
export const CONTAINERS = new Set(["row", "col", "stack", "scroll", "grid", "box", "text", "button", "link", "code", "select", "dialog"]);

const BASE_CLASS = Object.freeze({
  row: "spur-row", col: "spur-col", stack: "spur-stack", scroll: "spur-scroll",
  grid: "spur-grid", box: "spur-box", text: "spur-text", heading: "spur-heading",
  button: "spur-btn", input: "spur-input", toggle: "spur-toggle", link: "spur-link",
  code: "spur-code", badge: "spur-badge", image: "spur-img", island: "spur-island",
  spacer: "spur-spacer", textarea: "spur-textarea", select: "spur-select", option: "spur-option",
  dialog: "spur-dialog", divider: "spur-divider", svg: "spur-svg",
  span: "spur-span", strong: "spur-strong", em: "spur-em", inline_code: "spur-inline-code",
});

/** Every `UiNode.k` value understood by the patcher. */
export const UI_KINDS = Object.freeze(Object.keys(BASE_CLASS));

// Spacing scale -> `spur-pad-N` / `spur-gap-N` (0..6). `xxl` / `2xl` kept for older emitters.
const SCALE = Object.freeze({ none: 0, xs: 1, sm: 2, md: 3, lg: 4, xl: 5, xxl: 6, "2xl": 6 });
const WEIGHT_NUM = Object.freeze({ 400: "normal", 500: "medium", 600: "semibold", 700: "bold" });

// Superset of every token string `src/ui/style.spur` emits (golden-tested against it).
const ENUM_TOKENS = Object.freeze({
  tone: ["default", "muted", "accent", "teal", "ochre", "success", "warning", "danger"],
  surface: ["none", "card", "elevated", "glass", "code", "pill"],
  radius: ["none", "sm", "md", "lg", "full"],
  align: ["start", "center", "end", "stretch", "baseline"],
  justify: ["start", "center", "end", "between", "around", "evenly"],
  size: ["xs", "sm", "md", "lg", "xl", "2xl", "3xl"],
  weight: ["normal", "medium", "semibold", "bold"],
  maxW: ["none", "sm", "md", "lg", "xl", "full"],
});

const TOKEN_ORDER = Object.freeze([
  "tone", "surface", "pad", "gap", "radius", "align", "justify",
  "size", "weight", "cols", "grow", "wrap", "mono", "maxW",
]);

const UNSAFE_URL_CHARS = /[\u0000-\u0020\u007f-\u009f\u2028\u2029\\]/;

/**
 * True only for relative paths (`/x`, `./x`, `../x`, `#x`, `?x`) and absolute
 * `http:`/`https:` URLs. Rejects `javascript:`, `data:`, `vbscript:`, any other
 * scheme, protocol-relative `//host`, backslashes, whitespace and control chars.
 */
export function isSafeUrl(url) {
  if (typeof url !== "string" || url.length === 0 || url.length > 4096) return false;
  if (UNSAFE_URL_CHARS.test(url) || url.startsWith("//")) return false;
  const c = url[0];
  if (c === "/" || c === "#" || c === "?") return true;
  if (url.startsWith("./") || url.startsWith("../")) return true;
  return /^https?:\/\/[^/?#@]/i.test(url); // non-empty host (parity with spur-ui `isSafeHref`)
}

/** Unknown or missing kinds render as a plain `box`. */
export function normalizeKind(k) {
  return typeof k === "string" && Object.hasOwn(BASE_CLASS, k) ? k : "box";
}

export function headingLevel(node) {
  const n = Number(node?.level);
  if (!Number.isFinite(n)) return 2;
  return Math.min(4, Math.max(1, Math.trunc(n)));
}

function scaleToken(v) {
  if (Number.isInteger(v) && v >= 0 && v <= 6) return v;
  return typeof v === "string" && Object.hasOwn(SCALE, v) ? SCALE[v] : null;
}

function tokenClass(name, v) {
  switch (name) {
    case "pad":
    case "gap": {
      const n = scaleToken(v);
      return n === null ? null : `spur-${name}-${n}`;
    }
    case "cols":
      return Number.isInteger(v) && v >= 1 && v <= 12 ? `spur-cols-${v}` : null;
    case "grow":
    case "wrap":
    case "mono":
      return v === true ? `spur-${name}` : null;
    case "weight":
      if ((typeof v === "number" || typeof v === "string") && Object.hasOwn(WEIGHT_NUM, v)) return `spur-weight-${WEIGHT_NUM[v]}`;
      break;
    default:
      break;
  }
  const allowed = ENUM_TOKENS[name];
  if (!allowed || typeof v !== "string" || !allowed.includes(v)) return null;
  return `spur-${name === "maxW" ? "maxw" : name}-${v}`;
}

/** Deterministic, allowlisted `spur-*` class string for a UiNode. */
export function computeClassName(node) {
  const k = normalizeKind(node?.k);
  const out = [BASE_CLASS[k]];
  if (k === "heading") out.push(`spur-h${headingLevel(node)}`);
  const s = node?.s;
  if (s !== null && typeof s === "object") {
    for (const name of TOKEN_ORDER) {
      if (!Object.hasOwn(s, name)) continue;
      const cls = tokenClass(name, s[name]);
      if (cls !== null) out.push(cls);
    }
  }
  return out.join(" ");
}
