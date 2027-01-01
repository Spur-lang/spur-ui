// `mountSpurApp`: drives a Spur WASM app over the spur-ui/v1 JSON or SPBF/SPBP compact binary wire
// contract. Spur exports `spurAppInit(path)` and `spurAppEvent(eventJson)` (or pure-functional
// `spurAppEvent(state, eventJson)`), plus optional `spurAppInitBin` / `spurAppEventBin` returning
// `"SPBF"` binary frames for zero-JSON O(1) DOM patching.

import { asRegistry, baseHref, chunkLoaderFor, loadSpur, locationPath, resolveSpurApp } from "./app_boot.mjs";
import { createEventLoop, parseFrame } from "./app_loop.mjs";
import { createBinaryPatcher, decodeBinaryFrame } from "./binary_patch.mjs";
import { createCommandRunner, runFrameCmds } from "./cmds.mjs";
import { createViewportWatcher } from "./viewport.mjs";

export { normalizeEvent, parseFrame } from "./app_loop.mjs";
export { createViewportWatcher, readViewport } from "./viewport.mjs";

function isEmptyBinary(raw) {
  if (raw === null || raw === undefined || raw === "") return true;
  if (raw instanceof ArrayBuffer) return raw.byteLength === 0;
  if (ArrayBuffer.isView(raw)) return raw.byteLength === 0;
  return false;
}

/**
 * Options: `root` (gets class `spur-root`), `spur` | `sal` | `wasmUrl` (+ `bridgeUrl`, default `<wasmUrl>.mjs`;
 * both relative to the page), `transport` (`"json"` to force JSON when `*Bin` exports exist), `initialPath`,
 * `islands` (registry or handler map), `router` (existing `{ navigate, currentPath?, destroy? }`, else
 * `createSpaRouter`), `chunks` (loader or `{ name: { wasm, bridge } }` map), `manifestUrl`, `cmdOptions`,
 * `win`, `doc`, plus seams `dom`, `createRouter`, `fetchImpl`, `importImpl`, `onPrefetch`, `onError`.
 * A WASM trap stops the app. Returns `{ dispatch, navigate, destroy, islands, chunks, spur, sal, tree,
 * trapped, appState, transport }`.
 */
export async function mountSpurApp(options = {}) {
  const win = options.win ?? globalThis.window;
  const doc = options.doc ?? globalThis.document;
  const root = typeof options.root === "string" ? doc?.querySelector(options.root) : options.root;
  if (!root) throw new Error("mountSpurApp requires a root element or selector");
  if (typeof root.classList?.add === "function") root.classList.add("spur-root");
  const base = baseHref(doc, win);
  const onError = options.onError ?? ((err) => globalThis.console?.error?.("[spur-ui-web]", err));
  const fetchImpl = options.fetchImpl ?? win?.fetch?.bind(win) ?? globalThis.fetch;
  const importImpl = options.importImpl ?? ((href) => import(href));
  const rawSpur = options.spur ?? options.sal ?? await loadSpur({ ...options, fetchImpl, importImpl, base });
  const spur = resolveSpurApp(rawSpur);
  const dom = options.dom ?? await import("./dom.mjs");
  const chunks = chunkLoaderFor(options, fetchImpl, importImpl, base);
  const islands = asRegistry(options.islands, chunks, onError);
  const useBinary = options.transport !== "json"
    && typeof (spur.spurAppInitBin ?? spur.initBin) === "function"
    && typeof (spur.spurAppEventBin ?? spur.eventBin) === "function";
  const binaryPatcher = useBinary ? createBinaryPatcher(root, { doc }) : null;
  let prevTree = null, hasMounted = false, ssrSheetCleaned = false, destroyed = false, router = null;

  const ctx = {
    dispatch: (ev) => loop.dispatch(ev),
    onIslandMount: (el, n) => { islands.mount(el, { island: n.island, chunk: n.chunk, id: n.id, value: n.value }); },
    onIslandUpdate: (el, n) => { islands.update?.(el, n); },
    onIslandUnmount: (el) => { islands.unmount(el); },
  };
  const runner = createCommandRunner({
    win, doc, root, fetchImpl, chunkLoader: chunks,
    router: { navigate: (path, opts) => navigate(path, opts) },
    dispatch: (ev) => loop.dispatch(ev), isLive: () => !destroyed,
    ...options.cmdOptions,
  });

  function clearSsrIfNeeded() {
    if (hasMounted) return;
    const isSsr = typeof root.getAttribute === "function" && root.getAttribute("data-spur-ssr") === "1";
    const children = root.childNodes ? Array.from(root.childNodes) : [];
    const owned = typeof dom.nodeOf === "function" ? dom.nodeOf : () => undefined;
    const hasUnowned = children.some((c) => owned(c) === undefined);
    if (!isSsr && !hasUnowned) return;
    if (typeof root.removeChild === "function") {
      for (const child of children) {
        if (isSsr || owned(child) === undefined) root.removeChild(child);
      }
    }
    if (isSsr && typeof root.removeAttribute === "function") root.removeAttribute("data-spur-ssr");
    if (typeof root.setAttribute === "function") root.setAttribute("data-spur-hydrated", "1");
  }

  /** Zero-flicker handoff: remove SSR `<style data-spur-ssr-sheet="1">` ONLY after the live sheet is populated. */
  function removeSsrSheets() {
    if (ssrSheetCleaned) return;
    ssrSheetCleaned = true;
    const head = doc?.head;
    if (!head) return;
    if (typeof head.querySelectorAll === "function") {
      for (const el of Array.from(head.querySelectorAll('style[data-spur-ssr-sheet="1"]'))) {
        el.parentNode?.removeChild?.(el);
      }
    } else if (head.childNodes) {
      for (const el of Array.from(head.childNodes)) {
        if (el?.tagName === "STYLE" && el.getAttribute?.("data-spur-ssr-sheet") === "1") {
          head.removeChild?.(el);
        }
      }
    }
  }

  function applyJsonFrame(raw) {
    if (destroyed) return;
    const frame = parseFrame(raw);
    if (!frame) return;
    if (typeof frame.state === "string") loop.setState(frame.state);
    if (typeof frame.title === "string" && frame.title !== "" && doc) doc.title = frame.title.slice(0, 512);
    clearSsrIfNeeded();
    dom.patchTree(root, prevTree, frame.tree, ctx);
    prevTree = frame.tree;
    hasMounted = true;
    removeSsrSheets();
    runFrameCmds(frame.cmds ?? [], { runner, dispatch: (ev) => loop.dispatch(ev), isLive: () => !destroyed, onError });
  }

  function applyBinaryFrame(raw) {
    if (destroyed || isEmptyBinary(raw)) return;
    const frame = decodeBinaryFrame(raw);
    if (frame.hasState) loop.setState(frame.state);
    if (typeof frame.title === "string" && frame.title !== "" && doc) doc.title = frame.title.slice(0, 512);
    clearSsrIfNeeded();
    binaryPatcher.applyBinaryPatch(frame.patchBytes);
    hasMounted = true;
    removeSsrSheets();
    runFrameCmds(frame.cmds ?? [], { runner, dispatch: (ev) => loop.dispatch(ev), isLive: () => !destroyed, onError });
  }

  const loop = createEventLoop({
    spur,
    binary: useBinary,
    applyFrame: useBinary ? applyBinaryFrame : applyJsonFrame,
    onError,
    setTimeoutImpl: win?.setTimeout?.bind(win),
  });

  if (options.router && typeof options.router.navigate === "function") router = options.router;
  else {
    const createRouter = options.createRouter ?? (await import("./router.mjs")).createSpaRouter;
    router = createRouter({ win, doc, onRoute: (path) => loop.dispatch({ kind: "route", id: "", value: path }), onPrefetch: options.onPrefetch });
  }
  const ownsRouter = router !== options.router;
  const detachEvents = dom.attachDelegatedEvents(root, loop.dispatch);
  const viewportWatcher = options.viewportEvents === true
    ? createViewportWatcher({
        win,
        onViewport: (ev) => loop.dispatch(ev),
        debounceMs: options.viewportDebounceMs ?? 50,
        setTimeoutImpl: options.cmdOptions?.setTimeoutImpl ?? win?.setTimeout?.bind(win),
        clearTimeoutImpl: options.cmdOptions?.clearTimeoutImpl ?? win?.clearTimeout?.bind(win),
      })
    : null;

  function navigate(path, opts = {}) {
    if (!destroyed) router.navigate(path, { replace: opts.replace === true });
  }

  loop.init(options.initialPath ?? router.currentPath?.() ?? locationPath(win));
  if (viewportWatcher !== null) viewportWatcher.emitNow();

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    loop.stop();
    viewportWatcher?.detach();
    runner.dispose();
    if (typeof detachEvents === "function") detachEvents();
    if (ownsRouter) router.destroy?.();
    islands.unmountAll?.();
  }

  return {
    dispatch: loop.dispatch, navigate, destroy, islands, chunks, spur, sal: spur,
    viewportWatcher, emitViewport: () => viewportWatcher?.emitNow() ?? false,
    transport: useBinary ? "binary" : "json",
    get tree() { return prevTree; }, get trapped() { return loop.trapped; }, get appState() { return loop.appState; },
  };
}

export { mountSpurApp as mountSalApp };
