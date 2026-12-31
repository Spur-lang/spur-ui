// Delegated DOM events for the spur-ui-web patcher -> `SpurEvent` objects.
import { isSafeUrl } from "./dom_style.mjs";
import { META, strOrNull } from "./dom_util.mjs";

const CLICKABLE = new Set(["button", "link"]);
const NAV_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "Escape", "Enter", " "]);
const PREVENT_NAV_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "Space"]);
const EDITABLE_PASSTHROUGH_KEYS = new Set(["ArrowLeft", "ArrowRight", "Home", "End", "Space"]);
const NON_TEXT_INPUT_TYPES = new Set(["checkbox", "radio", "button", "submit", "reset"]);
const FOCUSABLE_SELECTOR = 'button, a[href], input, select, textarea, [tabindex="0"]';

/** Nearest owned element (of `kinds`, when given) from `target` up to `container`. */
function findOwned(target, container, kinds = null) {
  for (let n = target; n != null && n !== container; n = n.parentNode) {
    const meta = META.get(n);
    if (meta !== undefined && (kinds === null || kinds.has(meta.k))) return [n, meta];
  }
  return null;
}

/** Nearest element with `attr === val` from `target` up to `container`. */
function findAttr(target, container, attr, val) {
  for (let n = target; n != null && n !== container; n = n.parentNode) {
    if (typeof n.getAttribute === "function" && n.getAttribute(attr) === val) return n;
  }
  return null;
}

function isEditableTarget(el) {
  if (!el || typeof el.tagName !== "string") return false;
  const tag = el.tagName.toUpperCase();
  if (tag === "TEXTAREA") return true;
  if (tag !== "INPUT") return false;
  const type = (el.getAttribute?.("type") || "text").toLowerCase();
  return !NON_TEXT_INPUT_TYPES.has(type);
}

function isFocusable(el) {
  if (!el || typeof el.focus !== "function") return false;
  if (el.disabled === true || el.hasAttribute?.("disabled")) return false;
  if (el.getAttribute?.("tabindex") === "-1") return false;
  return true;
}

function getFocusables(modal) {
  if (typeof modal.querySelectorAll === "function") {
    return Array.from(modal.querySelectorAll(FOCUSABLE_SELECTOR)).filter(isFocusable);
  }
  const out = [];
  const walk = (node) => {
    for (const child of node.childNodes ?? []) {
      const tag = typeof child.tagName === "string" ? child.tagName.toUpperCase() : "";
      const match =
        tag === "BUTTON" || tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" ||
        (tag === "A" && child.hasAttribute?.("href")) ||
        child.getAttribute?.("tabindex") === "0";
      if (match && isFocusable(child)) out.push(child);
      walk(child);
    }
  };
  walk(modal);
  return out;
}

function handleModalTab(e, container) {
  if (e.key !== "Tab") return false;
  const modal = findAttr(e.target, container, "aria-modal", "true");
  if (modal === null) return false;
  const focusables = getFocusables(modal);
  if (focusables.length === 0) {
    e.preventDefault();
    return true;
  }
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = container.ownerDocument?.activeElement ?? e.target;
  const idx = focusables.indexOf(active);
  if (e.shiftKey) {
    if (idx === 0 || idx === -1) {
      e.preventDefault();
      last.focus();
    }
  } else if (idx === focusables.length - 1 || idx === -1) {
    e.preventDefault();
    first.focus();
  }
  return true;
}

function handleNavKeys(e, container, emitId) {
  if (e.isComposing === true || !NAV_KEYS.has(e.key)) return false;
  const navEl = findAttr(e.target, container, "data-spur-nav-keys", "1");
  if (navEl === null) return false;
  const keyName = e.key === " " ? "Space" : e.key;
  if (isEditableTarget(e.target) && EDITABLE_PASSTHROUGH_KEYS.has(keyName)) return false;
  if (PREVENT_NAV_KEYS.has(keyName)) e.preventDefault();
  const id = navEl.getAttribute("data-spur-id") || "";
  if (id === "") return false;
  emitId("key", id, keyName);
  return true;
}

function findAllDismissible(container) {
  if (typeof container.querySelectorAll === "function") {
    return Array.from(container.querySelectorAll('[data-spur-dismiss-outside="1"]'));
  }
  const out = [];
  const walk = (node) => {
    for (const child of node.childNodes ?? []) {
      if (typeof child.getAttribute === "function" && child.getAttribute("data-spur-dismiss-outside") === "1") {
        out.push(child);
      }
      walk(child);
    }
  };
  walk(container);
  return out;
}

function isInside(el, target) {
  if (target == null) return false;
  if (el === target) return true;
  if (typeof el.contains === "function") return el.contains(target);
  for (let n = target; n != null; n = n.parentNode) {
    if (n === el) return true;
  }
  return false;
}

function evMaskOf(el) {
  if (!el || typeof el.getAttribute !== "function") return 0;
  const raw = el.getAttribute("data-spur-ev");
  if (raw === null || raw === "") return 0;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function findEvTarget(target, container, bit) {
  for (let n = target; n != null && n !== container; n = n.parentNode) {
    if ((evMaskOf(n) & bit) !== 0) {
      const id = n.getAttribute("data-spur-id") || "";
      if (id !== "") return [n, id];
    }
  }
  return null;
}

function pointerCoords(el, e) {
  const cx = typeof e.clientX === "number" && Number.isFinite(e.clientX) ? e.clientX : 0;
  const cy = typeof e.clientY === "number" && Number.isFinite(e.clientY) ? e.clientY : 0;
  const rect = typeof el.getBoundingClientRect === "function" ? el.getBoundingClientRect() : null;
  const left = rect && typeof rect.left === "number" && Number.isFinite(rect.left) ? rect.left : 0;
  const top = rect && typeof rect.top === "number" && Number.isFinite(rect.top) ? rect.top : 0;
  return [Math.round(cx - left), Math.round(cy - top)];
}

/**
 * One delegated listener per event type on `container`. Emits `SpurEvent`s
 * `{ kind, id, value, checked, ok: true, status: 0 }` for nodes with an `id`:
 * `click` (button, link), `input` (input, textarea, select change), `toggle` (checkbox
 * change), `submit` (form submit or Enter in an input), `key` (`data-spur-nav-keys="1"`
 * widget navigation), `close` (dialog Esc `cancel`, which is `preventDefault`ed so Spur owns
 * `open`, a `close` while Spur still says `open: true`, or click outside a
 * `data-spur-dismiss-outside="1"` element). Also traps `Tab` focus inside `aria-modal="true"`.
 * `opts.onPrefetch(href)` fires once per safe link href on `pointerenter`/`focusin`.
 * Returns a detach function.
 */
export function attachDelegatedEvents(container, dispatchEvent, opts = {}) {
  const emitId = (kind, id, value = "", checked = false) => {
    if (id === null || id === "") return;
    dispatchEvent({ kind, id, value, checked, ok: true, status: 0 });
  };
  const emit = (kind, meta, value = "", checked = false) => {
    emitId(kind, strOrNull(meta.node.id), value, checked);
  };
  const onEvent = (e) => {
    if (e.type === "keydown") {
      if (handleModalTab(e, container)) return;
      if (handleNavKeys(e, container, emitId)) return;
    }
    const hit = findOwned(e.target, container, e.type === "click" ? CLICKABLE : null); // icon in a button
    if (hit === null) return;
    const [el, meta] = hit;
    if (e.type === "click") {
      if (meta.k === "button" && meta.node.disabled !== true) emit("click", meta);
      else if (meta.k === "link") emit("click", meta, el.getAttribute("href") ?? "");
    } else if (e.type === "input" && (meta.k === "input" || meta.k === "textarea")) {
      emit("input", meta, String(el.value ?? ""));
    } else if (e.type === "change" && meta.k === "select") {
      emit("input", meta, String(el.value ?? ""));
    } else if (e.type === "change" && meta.k === "toggle") {
      emit("toggle", meta, "", el.firstChild.checked === true);
    } else if (e.type === "keydown" && meta.k === "input" && e.key === "Enter" && e.isComposing !== true) {
      emit("submit", meta, String(el.value ?? ""));
    } else if (e.type === "submit") {
      e.preventDefault();
      emit("submit", meta);
    }
  };
  // `cancel` / `close` do not bubble: capture them on the container, only from the dialog itself.
  const onDialog = (e) => {
    const meta = META.get(e.target);
    if (meta?.k !== "dialog") return;
    if (e.type === "cancel") e.preventDefault();
    else if (meta.node.open !== true) return; // Spur closed it: nothing to report
    if (meta.closeSent === true) return; // one `close` per rendered frame (cancel + close)
    meta.closeSent = true;
    queueMicrotask(() => { meta.closeSent = false; }); // re-arm if Spur answers without re-rendering
    emit("close", meta);
  };
  const onDocClick = (e) => {
    const dismissibles = findAllDismissible(container);
    for (const el of dismissibles) {
      if (isInside(el, e.target)) continue;
      const id = el.getAttribute("data-spur-id") || "";
      if (id !== "") emitId("close", id);
    }
  };
  let detached = false;
  const scrollRafs = new Map();
  const pointerMoveRafs = new Map();
  const pointerMoveLatest = new Map();
  const hovered = new Set();

  const emitScroll = (el, id) => {
    const top = Math.round(el.scrollTop || 0);
    const height = Math.round(el.scrollHeight || 0);
    const client = Math.round(el.clientHeight || 0);
    emitId("scroll", id, `${top},${height},${client}`);
  };
  const onScroll = (e) => {
    const el = e.target;
    if (el == null || el === container || (evMaskOf(el) & 1) === 0) return;
    const id = el.getAttribute("data-spur-id") || "";
    if (id === "") return;
    const raf = globalThis.requestAnimationFrame;
    if (typeof raf !== "function") {
      emitScroll(el, id);
      return;
    }
    if (scrollRafs.has(el)) return;
    const rafId = raf(() => {
      scrollRafs.delete(el);
      if (detached) return;
      const curId = el.getAttribute("data-spur-id") || "";
      if (curId !== "" && (evMaskOf(el) & 1) !== 0) emitScroll(el, curId);
    });
    scrollRafs.set(el, rafId);
  };
  const onHoverEvent = (e) => {
    const entering = e.type === "mouseover";
    for (let n = e.target; n != null && n !== container; n = n.parentNode) {
      if ((evMaskOf(n) & 2) === 0) continue;
      const id = n.getAttribute("data-spur-id") || "";
      if (id === "") continue;
      if (isInside(n, e.relatedTarget)) continue;
      if (entering) {
        if (hovered.has(n)) continue;
        hovered.add(n);
        emitId("hover", id, "", true);
      } else {
        if (!hovered.has(n)) continue;
        hovered.delete(n);
        emitId("hover", id, "", false);
      }
    }
  };
  const onFocusEvent = (e) => {
    const focused = e.type === "focusin";
    for (let n = e.target; n != null && n !== container; n = n.parentNode) {
      if ((evMaskOf(n) & 4) === 0) continue;
      const id = n.getAttribute("data-spur-id") || "";
      if (id === "") continue;
      if (isInside(n, e.relatedTarget)) continue;
      emitId("focus", id, "", focused);
      break;
    }
  };
  const cancelPointerMove = (el) => {
    if (!pointerMoveRafs.has(el)) return;
    const rafId = pointerMoveRafs.get(el);
    pointerMoveRafs.delete(el);
    pointerMoveLatest.delete(el);
    const cancelRaf = globalThis.cancelAnimationFrame;
    if (typeof cancelRaf === "function") cancelRaf(rafId);
  };
  const onPointerEvent = (e) => {
    const hit = findEvTarget(e.target, container, 8);
    if (hit === null) return;
    const [el, id] = hit;
    const phase = e.type === "pointerdown" ? "down" : e.type === "pointermove" ? "move" : "up";
    const [x, y] = pointerCoords(el, e);
    if (phase === "move") {
      const raf = globalThis.requestAnimationFrame;
      if (typeof raf !== "function") {
        emitId("pointer", id, `move,${x},${y}`);
        return;
      }
      pointerMoveLatest.set(el, { id, x, y });
      if (pointerMoveRafs.has(el)) return;
      const rafId = raf(() => {
        pointerMoveRafs.delete(el);
        const latest = pointerMoveLatest.get(el);
        pointerMoveLatest.delete(el);
        if (detached || !latest) return;
        emitId("pointer", latest.id, `move,${latest.x},${latest.y}`);
      });
      pointerMoveRafs.set(el, rafId);
      return;
    }
    if (phase === "up") cancelPointerMove(el);
    emitId("pointer", id, `${phase},${x},${y}`);
  };
  const seen = new Set();
  const onPrefetchHover = (e) => {
    const hit = findOwned(e.target, container);
    if (hit === null || hit[1].k !== "link") return;
    const href = hit[0].getAttribute("href");
    if (!isSafeUrl(href) || seen.has(href)) return;
    seen.add(href);
    opts.onPrefetch(href);
  };
  const types = ["click", "input", "change", "keydown", "submit"];
  for (const t of types) container.addEventListener(t, onEvent);
  for (const t of ["cancel", "close"]) container.addEventListener(t, onDialog, true);
  container.addEventListener("scroll", onScroll, true);
  for (const t of ["mouseover", "mouseout"]) container.addEventListener(t, onHoverEvent);
  for (const t of ["focusin", "focusout"]) container.addEventListener(t, onFocusEvent);
  for (const t of ["pointerdown", "pointermove", "pointerup"]) container.addEventListener(t, onPointerEvent);
  const doc = container.ownerDocument;
  if (doc && typeof doc.addEventListener === "function") {
    doc.addEventListener("click", onDocClick, true);
  }
  const prefetch = typeof opts.onPrefetch === "function";
  if (prefetch) {
    container.addEventListener("pointerenter", onPrefetchHover, true);
    container.addEventListener("focusin", onPrefetchHover);
  }
  return () => {
    detached = true;
    const cancelRaf = globalThis.cancelAnimationFrame;
    for (const rafId of scrollRafs.values()) {
      if (typeof cancelRaf === "function") cancelRaf(rafId);
    }
    scrollRafs.clear();
    for (const rafId of pointerMoveRafs.values()) {
      if (typeof cancelRaf === "function") cancelRaf(rafId);
    }
    pointerMoveRafs.clear();
    pointerMoveLatest.clear();
    hovered.clear();
    for (const t of types) container.removeEventListener(t, onEvent);
    for (const t of ["cancel", "close"]) container.removeEventListener(t, onDialog, true);
    container.removeEventListener("scroll", onScroll, true);
    for (const t of ["mouseover", "mouseout"]) container.removeEventListener(t, onHoverEvent);
    for (const t of ["focusin", "focusout"]) container.removeEventListener(t, onFocusEvent);
    for (const t of ["pointerdown", "pointermove", "pointerup"]) container.removeEventListener(t, onPointerEvent);
    if (doc && typeof doc.removeEventListener === "function") {
      doc.removeEventListener("click", onDocClick, true);
    }
    if (prefetch) {
      container.removeEventListener("pointerenter", onPrefetchHover, true);
      container.removeEventListener("focusin", onPrefetchHover);
    }
  };
}
