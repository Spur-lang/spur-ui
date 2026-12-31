// Browser UX commands for `cmds.mjs`: `set_theme`, `set_theme_tokens`, `set_timeout` /
// `cancel_timer`, `focus`, `scroll_to`, `set_meta`. Element lookups never interpolate app strings
// into CSS selectors, and theme tokens pass strict allowlists.

import { isSafeColor } from "./dom_custom_style.mjs";
import { reply, safeGet, str, validKey } from "./cmds_util.mjs";

const THEMES = new Set(["dark", "light", "system"]);
const COLOR_SCHEMES = new Set(["dark", "light"]);
const PRESETS = new Set(["default", "neutral", "apollo"]);
const META_NAMES = new Set(["description", "theme-color", "og:title", "og:description", "og:image", "robots"]);
const CONTROL_ALL = /[\u0000-\u001f\u007f]/g;
const SAFE_FONT_RE = /^[a-zA-Z0-9 ,'"_.-]+$/;
const MAX_FONT_LEN = 256;
const FONT_URL_PREFIXES = ["https://fonts.googleapis.com/", "https://fonts.bunny.net/"];
const MAX_FONT_URL_LEN = 512;
const UNSAFE_FONT_URL_CHARS = /[\u0000-\u0020\u007f-\uffff\\"'<>`]/;
const SAFE_REL_FONT_PATH_RE = /^[a-zA-Z0-9/._-]+$/;
export const MAX_TIMERS = 64;
export const MAX_TIMER_MS = 3_600_000;
const MAX_META_LEN = 512;
const KINDS = new Set(["set_theme", "set_theme_tokens", "set_timeout", "cancel_timer", "focus", "scroll_to", "set_meta"]);

const COLOR_TOKEN_MAP = Object.freeze({
  bg: "--spur-bg",
  fg: "--spur-fg",
  fgMuted: "--spur-fg-muted",
  surface: "--spur-surface",
  surfaceRaised: "--spur-surface-raised",
  surfaceSunken: "--spur-surface-sunken",
  border: "--spur-border",
  borderStrong: "--spur-border-strong",
  glass: "--spur-glass",
  primary: "--spur-primary",
  accent: "--spur-accent",
  info: "--spur-info",
  success: "--spur-success",
  warn: "--spur-warn",
  warning: "--spur-warn",
  danger: "--spur-danger",
  onPrimary: "--spur-on-primary",
  focus: "--spur-focus",
});

const FONT_TOKEN_MAP = Object.freeze({
  font: "--spur-font",
  fontSans: "--spur-font",
  mono: "--spur-mono",
  fontMono: "--spur-mono",
});

const RADIUS_SCALES = Object.freeze({
  sharp: Object.freeze({ "--spur-radius-sm": "0px", "--spur-radius-md": "2px", "--spur-radius-lg": "4px" }),
  default: Object.freeze({ "--spur-radius-sm": "4px", "--spur-radius-md": "8px", "--spur-radius-lg": "14px" }),
  rounded: Object.freeze({ "--spur-radius-sm": "8px", "--spur-radius-md": "12px", "--spur-radius-lg": "20px" }),
  pill: Object.freeze({ "--spur-radius-sm": "12px", "--spur-radius-md": "20px", "--spur-radius-lg": "999px" }),
});

const DENSITY_SCALES = Object.freeze({
  compact: Object.freeze({
    "--spur-space-1": "0.1875rem", "--spur-space-2": "0.375rem", "--spur-space-3": "0.5625rem",
    "--spur-space-4": "0.75rem", "--spur-space-5": "1.125rem", "--spur-space-6": "1.875rem",
  }),
  default: Object.freeze({
    "--spur-space-1": "0.25rem", "--spur-space-2": "0.5rem", "--spur-space-3": "0.75rem",
    "--spur-space-4": "1rem", "--spur-space-5": "1.5rem", "--spur-space-6": "2.5rem",
  }),
  comfortable: Object.freeze({
    "--spur-space-1": "0.375rem", "--spur-space-2": "0.75rem", "--spur-space-3": "1rem",
    "--spur-space-4": "1.375rem", "--spur-space-5": "2rem", "--spur-space-6": "3.25rem",
  }),
});

function isSafeFontFamily(v) {
  if (typeof v !== "string" || v.length === 0 || v.length > MAX_FONT_LEN) return false;
  if (v.trim().length === 0 || !SAFE_FONT_RE.test(v)) return false;
  const dq = (v.match(/"/g) ?? []).length;
  const sq = (v.match(/'/g) ?? []).length;
  return dq % 2 === 0 && sq % 2 === 0;
}

function isSafeFontUrl(v) {
  if (typeof v !== "string" || v.length === 0 || v.length > MAX_FONT_URL_LEN) return false;
  if (UNSAFE_FONT_URL_CHARS.test(v)) return false;
  for (const prefix of FONT_URL_PREFIXES) {
    if (v.startsWith(prefix)) {
      if (v.length <= prefix.length) return false;
      const qIdx = v.indexOf("?");
      const pathPart = qIdx === -1 ? v.slice(prefix.length) : v.slice(prefix.length, qIdx);
      if (pathPart.length === 0 || pathPart.includes("..")) return false;
      if (v.includes("../") || v.includes("/..")) return false;
      return true;
    }
  }
  const isRelDot = v.startsWith("./");
  const isRelRoot = v.startsWith("/") && !v.startsWith("//");
  if (isRelDot || isRelRoot) {
    const minLen = isRelDot ? 7 : 6;
    if (v.length < minLen || !v.endsWith(".css") || v.includes("..")) return false;
    return SAFE_REL_FONT_PATH_RE.test(v);
  }
  return false;
}

function ensureFontStylesheet(doc, url) {
  if (!isSafeFontUrl(url)) return;
  const head = safeGet(() => doc?.head);
  if (!head) return;
  const existing = findElement(head, "link", (e) => e.getAttribute("data-spur-font") === "1" && e.getAttribute("href") === url);
  if (existing) return;
  const link = safeGet(() => doc.createElement("link"));
  if (!link) return;
  safeGet(() => link.setAttribute("rel", "stylesheet"));
  safeGet(() => link.setAttribute("data-spur-font", "1"));
  safeGet(() => link.setAttribute("href", url));
  safeGet(() => head.appendChild(link));
}

/** First element under `scope` (a constant selector, then exact attribute compare) matching `test`. */
export function findElement(scope, selector, test) {
  const list = safeGet(() => scope?.querySelectorAll?.(selector));
  if (!list) return null;
  for (const el of list) if (safeGet(() => test(el))) return el;
  return null;
}

function themeTargets(doc, root) {
  const docEl = safeGet(() => doc?.documentElement);
  const out = [];
  if (docEl) out.push(docEl);
  if (root && root !== docEl) out.push(root);
  return out;
}

function applyTheme({ win, doc, root }, value) {
  if (!THEMES.has(value)) return;
  const sysLight = () => safeGet(() => win?.matchMedia?.("(prefers-color-scheme: light)")?.matches) === true;
  const theme = value === "system" ? (sysLight() ? "light" : "dark") : value;
  for (const el of themeTargets(doc, root)) {
    safeGet(() => el?.setAttribute?.("data-spur-theme", theme));
    if (safeGet(() => el?.style?.getPropertyValue?.("color-scheme"))) {
      safeGet(() => el?.style?.setProperty?.("color-scheme", theme));
    }
  }
}

function applyThemeTokens({ doc, root }, raw) {
  let data = null;
  if (typeof raw === "string") {
    try { data = JSON.parse(raw); } catch { return; }
  } else if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) {
    data = raw;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return;

  const targets = themeTargets(doc, root);
  const setProp = (name, value) => {
    for (const el of targets) safeGet(() => el?.style?.setProperty?.(name, value));
  };

  for (const [key, cssVar] of Object.entries(COLOR_TOKEN_MAP)) {
    if (!Object.hasOwn(data, key)) continue;
    if (isSafeColor(data[key])) setProp(cssVar, data[key]);
  }

  for (const [key, cssVar] of Object.entries(FONT_TOKEN_MAP)) {
    if (!Object.hasOwn(data, key)) continue;
    if (isSafeFontFamily(data[key])) setProp(cssVar, data[key]);
  }

  if (typeof data.fontUrl === "string" && data.fontUrl.length > 0) {
    ensureFontStylesheet(doc, data.fontUrl);
  }

  if (typeof data.colorScheme === "string" && COLOR_SCHEMES.has(data.colorScheme)) {
    setProp("color-scheme", data.colorScheme);
    for (const el of targets) safeGet(() => el?.setAttribute?.("data-spur-theme", data.colorScheme));
  }

  if (typeof data.preset === "string" && PRESETS.has(data.preset)) {
    for (const el of targets) {
      if (data.preset === "apollo") safeGet(() => el?.setAttribute?.("data-spur-preset", "apollo"));
      else safeGet(() => el?.removeAttribute?.("data-spur-preset"));
    }
  }

  if (typeof data.radiusScale === "string" && Object.hasOwn(RADIUS_SCALES, data.radiusScale)) {
    for (const [cssVar, val] of Object.entries(RADIUS_SCALES[data.radiusScale])) setProp(cssVar, val);
  }

  if (typeof data.density === "string" && Object.hasOwn(DENSITY_SCALES, data.density)) {
    for (const [cssVar, val] of Object.entries(DENSITY_SCALES[data.density])) setProp(cssVar, val);
  }
}

function scrollTo({ win, doc, root }, target, value) {
  const behavior = value === "smooth" ? "smooth" : "auto";
  if (target === "top") { safeGet(() => win?.scrollTo?.({ top: 0, left: 0, behavior })); return; }
  const want = target.startsWith("#") ? target.slice(1) : target.startsWith("id:") ? target.slice(3) : "";
  if (want === "") return;
  const el = findElement(root ?? doc, "[id],[data-spur-id]", (e) => e.getAttribute("id") === want || e.getAttribute("data-spur-id") === want);
  safeGet(() => el?.scrollIntoView?.({ behavior }));
}

function setMeta(doc, key, value) {
  if (!META_NAMES.has(key)) return;
  const head = safeGet(() => doc?.head);
  if (!head) return;
  const content = value.replace(CONTROL_ALL, "").slice(0, MAX_META_LEN);
  const attr = key.startsWith("og:") ? "property" : "name";
  let el = findElement(head, "meta", (e) => e.getAttribute(attr) === key);
  if (!el) {
    el = safeGet(() => doc.createElement("meta"));
    if (!el) return;
    el.setAttribute(attr, key);
    safeGet(() => head.appendChild(el));
  }
  safeGet(() => el.setAttribute("content", content));
}

/** `opts`: `{ win, doc, root, emit, alive, setTimeoutImpl, clearTimeoutImpl }`. */
export function createUx(opts) {
  const { win, doc, root, emit, alive } = opts;
  const setT = opts.setTimeoutImpl ?? safeGet(() => win?.setTimeout?.bind(win)) ?? globalThis.setTimeout;
  const clearT = opts.clearTimeoutImpl ?? safeGet(() => win?.clearTimeout?.bind(win)) ?? globalThis.clearTimeout;
  const timers = new Map();
  const env = { win, doc, root };

  function cancel(id) {
    if (!timers.has(id)) return;
    safeGet(() => clearT(timers.get(id)));
    timers.delete(id);
  }

  function setTimer(cmd) {
    const id = cmd.id;
    if (!validKey(id)) return null;
    cancel(id);
    if (timers.size >= MAX_TIMERS) return reply("timer", id, "", false, 429);
    const raw = Number(cmd.ms);
    const ms = raw === Infinity ? MAX_TIMER_MS : Number.isFinite(raw) ? Math.min(Math.max(Math.floor(raw), 0), MAX_TIMER_MS) : 0;
    const handle = setT(() => {
      if (timers.get(id) !== handle) return;
      timers.delete(id);
      if (alive()) emit(reply("timer", id, "", true, 0));
    }, ms);
    timers.set(id, handle);
    return null;
  }

  function setThemeTokens(value) {
    applyThemeTokens(env, value);
  }

  function run(cmd) {
    switch (cmd.k) {
      case "set_theme": applyTheme(env, cmd.value); return null;
      case "set_theme_tokens": setThemeTokens(cmd.value); return null;
      case "set_timeout": return setTimer(cmd);
      case "cancel_timer": if (typeof cmd.id === "string") cancel(cmd.id); return null;
      case "focus": {
        if (!validKey(cmd.id)) return null;
        const el = findElement(root ?? doc, "[data-spur-id]", (e) => e.getAttribute("data-spur-id") === cmd.id);
        safeGet(() => el?.focus?.());
        return null;
      }
      case "scroll_to": if (typeof cmd.target === "string") scrollTo(env, cmd.target, cmd.value); return null;
      case "set_meta": if (typeof cmd.key === "string") setMeta(doc, cmd.key, str(cmd.value)); return null;
      default: return null;
    }
  }

  function dispose() {
    for (const id of [...timers.keys()]) cancel(id);
  }

  return { kinds: KINDS, run, dispose, setThemeTokens, get timerCount() { return timers.size; } };
}
