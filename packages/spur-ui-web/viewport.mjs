// Live viewport and media-preference watcher for spur-ui-web (zero deps).
// Reads dimensions, pointer capability, safe-area insets, and accessibility/color preferences,
// emitting deduplicated `SpurEvent` (`kind: "viewport"`) payloads on resize or media changes.

const DEFAULT_WIDTH = 1280;
const DEFAULT_HEIGHT = 800;

const WATCHED_MEDIA_QUERIES = Object.freeze([
  "(pointer: coarse)",
  "(pointer: fine)",
  "(prefers-color-scheme: dark)",
  "(prefers-reduced-motion: reduce)",
  "(prefers-contrast: more)",
]);

function matchesMedia(win, query) {
  if (typeof win?.matchMedia !== "function") return false;
  try {
    return Boolean(win.matchMedia(query)?.matches);
  } catch {
    return false;
  }
}

function readSafeInset(cs, prop) {
  if (!cs || typeof cs.getPropertyValue !== "function") return 0;
  const n = Number.parseFloat(cs.getPropertyValue(prop));
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

/**
 * Snapshot the current viewport and media preferences from `win` (safe in headless/mock envs).
 * Returns `{ w, h, pointer, safeTop, safeBottom, safeLeft, safeRight, dark, reducedMotion, highContrast }`.
 */
export function readViewport(win = globalThis.window) {
  const w = typeof win?.innerWidth === "number" && Number.isFinite(win.innerWidth) && win.innerWidth > 0
    ? Math.round(win.innerWidth)
    : DEFAULT_WIDTH;
  const h = typeof win?.innerHeight === "number" && Number.isFinite(win.innerHeight) && win.innerHeight > 0
    ? Math.round(win.innerHeight)
    : DEFAULT_HEIGHT;

  const coarse = matchesMedia(win, "(pointer: coarse)");
  const fine = matchesMedia(win, "(pointer: fine)");
  const pointer = (coarse && fine) ? "hybrid"
    : coarse ? (matchesMedia(win, "(any-pointer: fine)") ? "hybrid" : "touch")
      : fine ? (matchesMedia(win, "(any-pointer: coarse)") ? "hybrid" : "mouse")
        : "mouse";

  let safeTop = 0;
  let safeBottom = 0;
  let safeLeft = 0;
  let safeRight = 0;
  if (typeof win?.getComputedStyle === "function" && win?.document?.documentElement) {
    try {
      const cs = win.getComputedStyle(win.document.documentElement);
      safeTop = readSafeInset(cs, "--spur-safe-top");
      safeBottom = readSafeInset(cs, "--spur-safe-bottom");
      safeLeft = readSafeInset(cs, "--spur-safe-left");
      safeRight = readSafeInset(cs, "--spur-safe-right");
    } catch { /* ignore in minimal mocks */ }
  }

  return {
    w,
    h,
    pointer,
    safeTop,
    safeBottom,
    safeLeft,
    safeRight,
    dark: matchesMedia(win, "(prefers-color-scheme: dark)"),
    reducedMotion: matchesMedia(win, "(prefers-reduced-motion: reduce)"),
    highContrast: matchesMedia(win, "(prefers-contrast: more)"),
  };
}

/**
 * Watch `resize` on `win` and `change` on `matchMedia` queries, emitting deduplicated
 * `{ kind: "viewport", id: "", value: JSON.stringify(vp), checked: false, ok: true, status: 0 }`
 * events to `onViewport`. Exposes `{ current(), emitNow(), detach() }`.
 */
export function createViewportWatcher({
  win = globalThis.window,
  onViewport,
  debounceMs = 50,
  setTimeoutImpl,
  clearTimeoutImpl,
} = {}) {
  const setTimer = setTimeoutImpl ?? win?.setTimeout?.bind(win) ?? globalThis.setTimeout;
  const clearTimer = clearTimeoutImpl ?? win?.clearTimeout?.bind(win) ?? globalThis.clearTimeout;
  const cleanups = [];
  let detached = false;
  let timer = null;
  let lastJson = null;

  function emitIfChanged() {
    if (detached) return false;
    const vp = readViewport(win);
    const json = JSON.stringify(vp);
    if (json === lastJson) return false;
    lastJson = json;
    onViewport?.({ kind: "viewport", id: "", value: json, checked: false, ok: true, status: 0 });
    return true;
  }

  function scheduleEmit() {
    if (detached) return;
    if (!(debounceMs > 0)) {
      emitIfChanged();
      return;
    }
    if (timer !== null) clearTimer(timer);
    timer = setTimer(() => {
      timer = null;
      emitIfChanged();
    }, debounceMs);
  }

  if (typeof win?.addEventListener === "function") {
    win.addEventListener("resize", scheduleEmit);
    cleanups.push(() => { win.removeEventListener?.("resize", scheduleEmit); });
  }

  if (typeof win?.matchMedia === "function") {
    for (const q of WATCHED_MEDIA_QUERIES) {
      try {
        const mql = win.matchMedia(q);
        if (!mql) continue;
        if (typeof mql.addEventListener === "function") {
          mql.addEventListener("change", scheduleEmit);
          cleanups.push(() => { mql.removeEventListener?.("change", scheduleEmit); });
        } else if (typeof mql.addListener === "function") {
          mql.addListener(scheduleEmit);
          cleanups.push(() => { mql.removeListener?.(scheduleEmit); });
        }
      } catch { /* ignore in minimal mocks */ }
    }
  }

  function emitNow() {
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
    return emitIfChanged();
  }

  function detach() {
    if (detached) return;
    detached = true;
    if (timer !== null) {
      clearTimer(timer);
      timer = null;
    }
    while (cleanups.length > 0) {
      try { cleanups.pop()(); } catch { /* best-effort cleanup */ }
    }
  }

  return {
    current: () => readViewport(win),
    emitNow,
    detach,
  };
}
