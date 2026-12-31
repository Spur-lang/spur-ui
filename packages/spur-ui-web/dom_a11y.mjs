// Validated WAI-ARIA, widget keyboard-navigation, and click-outside attributes for spur-ui-web.
import { setAttr, strOrNull } from "./dom_util.mjs";

/** Allowlisted WAI-ARIA roles supported on `UiNode.a11y.role`. */
export const ALLOWED_ARIA_ROLES = new Set([
  "combobox", "listbox", "option", "menu", "menuitem", "tablist", "tab", "tabpanel",
  "switch", "alert", "status", "dialog", "tooltip", "region", "search", "navigation",
  "progressbar", "group", "table", "grid", "row", "columnheader", "gridcell",
]);

const ALLOWED_LIVE = new Set(["polite", "assertive"]);
const ALLOWED_HASPOPUP = new Set(["listbox", "menu", "dialog", "true"]);
const ALLOWED_SORT = new Set(["none", "ascending", "descending"]);
const SAFE_ID_RE = /^[A-Za-z0-9_:-]{1,128}$/;
const MAX_ID_LIST_LEN = 256;

const MANAGED_ATTRS = Object.freeze([
  "role",
  "aria-expanded", "aria-selected", "aria-pressed", "aria-checked",
  "aria-invalid", "aria-required", "aria-modal", "aria-busy",
  "aria-live", "aria-haspopup", "aria-sort",
  "aria-controls", "aria-activedescendant", "aria-describedby", "aria-labelledby",
  "tabindex",
  "data-spur-nav-keys", "data-spur-dismiss-outside",
]);

const HAS_A11Y = new WeakSet();
const A11Y_ID_SET = new WeakSet();
const REF_ID_SET = new WeakSet();
const REF_ATTRS = Object.freeze(["aria-controls", "aria-activedescendant", "aria-describedby", "aria-labelledby"]);

const isNonEmptyA11y = (v) =>
  v !== null && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length > 0;

const own = (obj, key) => (Object.hasOwn(obj, key) ? obj[key] : undefined);
const triState = (v) => (typeof v === "boolean" ? (v ? "true" : "false") : null);
const boolFlag = (v) => (v === true ? "true" : null);
const safeId = (v) => (typeof v === "string" && SAFE_ID_RE.test(v) ? v : null);
const safeTabIndex = (v) => (v === 0 ? "0" : v === -1 ? "-1" : null);

function safeIdList(v) {
  if (typeof v !== "string" || v.length === 0 || v.length > MAX_ID_LIST_LEN) return null;
  const tokens = v.split(" ").filter((t) => t.length > 0);
  if (tokens.length === 0) return null;
  for (const tok of tokens) {
    if (!SAFE_ID_RE.test(tok)) return null;
  }
  return tokens.join(" ");
}

/**
 * Strictly validate and apply `node.a11y` attributes onto `el`, removing any stale
 * previously-applied ARIA/nav attributes (and synced DOM `id`) when updated or cleared.
 */
export function applyA11y(el, node) {
  const a = node?.a11y;
  if (!isNonEmptyA11y(a)) {
    if (!HAS_A11Y.has(el)) return;
    for (const attr of MANAGED_ATTRS) setAttr(el, attr, null);
    if (A11Y_ID_SET.has(el)) {
      setAttr(el, "id", null);
      A11Y_ID_SET.delete(el);
    }
    HAS_A11Y.delete(el);
    return;
  }

  HAS_A11Y.add(el);

  const role = own(a, "role");
  setAttr(el, "role", typeof role === "string" && ALLOWED_ARIA_ROLES.has(role) ? role : null);

  setAttr(el, "aria-expanded", triState(own(a, "expanded")));
  setAttr(el, "aria-selected", triState(own(a, "selected")));
  setAttr(el, "aria-pressed", triState(own(a, "pressed")));
  setAttr(el, "aria-checked", triState(own(a, "checked")));

  setAttr(el, "aria-invalid", boolFlag(own(a, "invalid")));
  setAttr(el, "aria-required", boolFlag(own(a, "required")));
  setAttr(el, "aria-modal", boolFlag(own(a, "modal")));
  setAttr(el, "aria-busy", boolFlag(own(a, "busy")));

  const live = own(a, "live");
  setAttr(el, "aria-live", typeof live === "string" && ALLOWED_LIVE.has(live) ? live : null);
  const hasPopup = own(a, "hasPopup");
  setAttr(el, "aria-haspopup", typeof hasPopup === "string" && ALLOWED_HASPOPUP.has(hasPopup) ? hasPopup : null);
  const sort = own(a, "sort");
  setAttr(el, "aria-sort", typeof sort === "string" && ALLOWED_SORT.has(sort) ? sort : null);

  setAttr(el, "aria-controls", safeId(own(a, "controls")));
  setAttr(el, "aria-activedescendant", safeId(own(a, "activeDescendant")));
  setAttr(el, "aria-describedby", safeIdList(own(a, "describedBy")));
  setAttr(el, "aria-labelledby", safeIdList(own(a, "labelledBy")));

  setAttr(el, "tabindex", safeTabIndex(own(a, "tabIndex")));
  setAttr(el, "data-spur-nav-keys", own(a, "navKeys") === true ? "1" : null);
  setAttr(el, "data-spur-dismiss-outside", own(a, "dismissOutside") === true ? "1" : null);

  // Sync real DOM `id` so screen readers resolve aria-controls / describedby / labelledby / activedescendant.
  const rawId = strOrNull(node?.id);
  const domId = rawId !== null && SAFE_ID_RE.test(rawId) ? rawId : null;
  if (domId !== null) {
    setAttr(el, "id", domId);
    A11Y_ID_SET.add(el);
    REF_ID_SET.delete(el);
  } else if (A11Y_ID_SET.has(el)) {
    setAttr(el, "id", null);
    A11Y_ID_SET.delete(el);
  }
}

/**
 * Sync real DOM `id` onto any Spur-owned element whose `data-spur-id` is referenced by an
 * `aria-controls`, `aria-activedescendant`, `aria-describedby`, or `aria-labelledby` attribute
 * in `rootEl`, even when the target element itself has no `a11y` block (e.g. helper text).
 */
export function syncReferencedA11yIds(rootEl) {
  if (!rootEl) return;
  const refs = new Set();
  const bySpurId = new Map();
  const tracked = [];
  const walk = (node) => {
    if (!node || typeof node.getAttribute !== "function") return;
    const spurId = node.getAttribute("data-spur-id");
    if (spurId !== null && SAFE_ID_RE.test(spurId) && !bySpurId.has(spurId)) {
      bySpurId.set(spurId, node);
    }
    if (REF_ID_SET.has(node)) tracked.push(node);
    if (HAS_A11Y.has(node)) {
      for (const attr of REF_ATTRS) {
        const raw = node.getAttribute(attr);
        if (!raw) continue;
        for (const tok of raw.split(" ")) {
          if (tok) refs.add(tok);
        }
      }
    }
    for (const child of node.childNodes ?? []) walk(child);
  };
  walk(rootEl);

  for (const el of tracked) {
    const spurId = el.getAttribute("data-spur-id");
    if (HAS_A11Y.has(el)) {
      REF_ID_SET.delete(el);
    } else if (spurId === null || !refs.has(spurId)) {
      setAttr(el, "id", null);
      REF_ID_SET.delete(el);
    }
  }
  for (const id of refs) {
    const target = bySpurId.get(id);
    if (target && !HAS_A11Y.has(target)) {
      setAttr(target, "id", id);
      REF_ID_SET.add(target);
    }
  }
}
