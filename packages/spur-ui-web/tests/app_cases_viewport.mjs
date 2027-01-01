// Tests for viewport.mjs (`readViewport`, `createViewportWatcher`), `viewport`/`back` event kinds
// in `app_loop.mjs`, and `mountSpurApp(..., { viewportEvents: true })` live integration.
import assert from "node:assert/strict";
import { mountSpurApp } from "../app.mjs";
import { createEventLoop, normalizeEvent } from "../app_loop.mjs";
import { createViewportWatcher, readViewport } from "../viewport.mjs";
import { fakeTimers } from "./cmds_ux_mocks.mjs";

export const cases = [];
const test = (name, fn) => cases.push({ name, fn });

/** Mock window with mutable dimensions, reactive matchMedia lists, resize listeners, and computed style. */
function viewportWin({
  innerWidth = 1280,
  innerHeight = 800,
  media = {},
  safe = {},
  legacyMql = false,
} = {}) {
  const winListeners = new Map();
  const mqlMap = new Map();
  const state = { media: { ...media } };

  function getMql(query) {
    if (mqlMap.has(query)) return mqlMap.get(query);
    const listeners = new Set();
    const mql = {
      media: query,
      get matches() { return Boolean(state.media[query]); },
      _listeners: listeners,
      ...(legacyMql
        ? {
            addListener: (fn) => listeners.add(fn),
            removeListener: (fn) => listeners.delete(fn),
          }
        : {
            addEventListener: (t, fn) => { if (t === "change") listeners.add(fn); },
            removeEventListener: (t, fn) => { if (t === "change") listeners.delete(fn); },
          }),
      fireChange() { for (const fn of [...listeners]) fn({ matches: mql.matches, media: query }); },
    };
    mqlMap.set(query, mql);
    return mql;
  }

  return {
    location: new URL("https://app.example/home"),
    innerWidth,
    innerHeight,
    document: { documentElement: {} },
    getComputedStyle: () => ({
      getPropertyValue: (prop) => safe[prop] ?? "",
    }),
    matchMedia: (q) => getMql(q),
    addEventListener: (t, fn) => {
      winListeners.set(t, [...(winListeners.get(t) ?? []), fn]);
    },
    removeEventListener: (t, fn) => {
      winListeners.set(t, (winListeners.get(t) ?? []).filter((f) => f !== fn));
    },
    fireResize() {
      for (const fn of [...(winListeners.get("resize") ?? [])]) fn();
    },
    setMedia(query, val) {
      state.media[query] = val;
      getMql(query).fireChange();
    },
    resizeListenerCount: () => (winListeners.get("resize") ?? []).length,
    mediaListenerCount: () => [...mqlMap.values()].reduce((n, m) => n + m._listeners.size, 0),
  };
}

test("readViewport: defaults when window/matchMedia absent, reads dimensions/pointer/prefs/safe-areas", () => {
  assert.deepEqual(readViewport(null), {
    w: 1280,
    h: 800,
    pointer: "mouse",
    safeTop: 0,
    safeBottom: 0,
    safeLeft: 0,
    safeRight: 0,
    dark: false,
    reducedMotion: false,
    highContrast: false,
  });

  const phone = viewportWin({
    innerWidth: 390,
    innerHeight: 844,
    media: {
      "(pointer: coarse)": true,
      "(prefers-color-scheme: dark)": true,
      "(prefers-reduced-motion: reduce)": true,
      "(prefers-contrast: more)": true,
    },
    safe: {
      "--spur-safe-top": "47px",
      "--spur-safe-bottom": "34px",
      "--spur-safe-left": "0px",
      "--spur-safe-right": "0px",
    },
  });
  assert.deepEqual(readViewport(phone), {
    w: 390,
    h: 844,
    pointer: "touch",
    safeTop: 47,
    safeBottom: 34,
    safeLeft: 0,
    safeRight: 0,
    dark: true,
    reducedMotion: true,
    highContrast: true,
  });

  const hybridDirect = viewportWin({
    media: { "(pointer: coarse)": true, "(pointer: fine)": true },
  });
  assert.equal(readViewport(hybridDirect).pointer, "hybrid");

  const hybridAny = viewportWin({
    media: { "(pointer: fine)": true, "(any-pointer: coarse)": true },
  });
  assert.equal(readViewport(hybridAny).pointer, "hybrid");

  const desktop = viewportWin({
    innerWidth: 1440,
    innerHeight: 900,
    media: { "(pointer: fine)": true },
  });
  assert.equal(readViewport(desktop).pointer, "mouse");
});

test("createViewportWatcher: deduplication, debounced resize/media changes, and detach() cleanup", () => {
  const w = viewportWin({ innerWidth: 1024, innerHeight: 768, media: { "(pointer: fine)": true } });
  const timers = fakeTimers();
  const events = [];
  const watcher = createViewportWatcher({
    win: w,
    onViewport: (ev) => events.push(ev),
    debounceMs: 50,
    ...timers,
  });

  assert.equal(w.resizeListenerCount(), 1);
  assert.equal(w.mediaListenerCount(), 5);
  assert.equal(watcher.current().w, 1024);

  // emitNow emits once, then deduplicates identical snapshot
  assert.equal(watcher.emitNow(), true);
  assert.equal(watcher.emitNow(), false);
  assert.equal(events.length, 1);
  assert.deepEqual(events[0], {
    kind: "viewport",
    id: "",
    value: JSON.stringify(watcher.current()),
    checked: false,
    ok: true,
    status: 0,
  });

  // Unchanged resize is deduplicated after debounce
  w.fireResize();
  assert.equal(timers.live.size, 1);
  timers.fireAll();
  assert.equal(events.length, 1, "identical resize snapshot is deduplicated");

  // Multiple rapid resizes coalesce into one emission with latest size
  w.innerWidth = 700;
  w.fireResize();
  w.innerWidth = 480;
  w.innerHeight = 800;
  w.fireResize();
  assert.equal(timers.live.size, 1, "debounce replaces pending timer");
  timers.fireAll();
  assert.equal(events.length, 2);
  assert.equal(JSON.parse(events[1].value).w, 480);
  assert.equal(JSON.parse(events[1].value).h, 800);

  // matchMedia change emits updated preferences
  w.setMedia("(prefers-color-scheme: dark)", true);
  timers.fireAll();
  assert.equal(events.length, 3);
  assert.equal(JSON.parse(events[2].value).dark, true);

  // Pending timer cancelled and all listeners removed on detach()
  w.innerWidth = 1600;
  w.fireResize();
  assert.equal(timers.live.size, 1);
  watcher.detach();
  assert.equal(timers.live.size, 0, "pending debounce timer cleared on detach");
  assert.equal(w.resizeListenerCount(), 0, "resize listener removed");
  assert.equal(w.mediaListenerCount(), 0, "all matchMedia listeners removed");
  assert.equal(watcher.emitNow(), false, "emitNow is a no-op after detach");
  w.innerWidth = 1920;
  w.fireResize();
  w.setMedia("(prefers-reduced-motion: reduce)", true);
  timers.fireAll();
  assert.equal(events.length, 3, "no events emitted after detach");

  // Legacy Safari MediaQueryList.addListener / removeListener path also cleans up
  const legacyWin = viewportWin({ legacyMql: true });
  const legacyEvents = [];
  const legacyWatcher = createViewportWatcher({
    win: legacyWin,
    onViewport: (ev) => legacyEvents.push(ev),
    debounceMs: 0,
  });
  assert.equal(legacyWin.mediaListenerCount(), 5);
  legacyWin.setMedia("(prefers-contrast: more)", true);
  assert.equal(legacyEvents.length, 1);
  assert.equal(JSON.parse(legacyEvents[0].value).highContrast, true);
  legacyWatcher.detach();
  assert.equal(legacyWin.mediaListenerCount(), 0);
});

test("app_loop: accepts viewport and back event kinds", () => {
  const vpEv = normalizeEvent({ kind: "viewport", id: "", value: '{"w":390,"h":844}' });
  assert.deepEqual(vpEv, {
    kind: "viewport",
    id: "",
    value: '{"w":390,"h":844}',
    checked: false,
    ok: true,
    status: 0,
  });

  const backEv = normalizeEvent({ kind: "back" });
  assert.deepEqual(backEv, {
    kind: "back",
    id: "",
    value: "",
    checked: false,
    ok: true,
    status: 0,
  });

  const seen = [];
  const spur = {
    spurAppInit: () => "",
    spurAppEvent: (raw) => { seen.push(JSON.parse(raw)); return ""; },
  };
  const loop = createEventLoop({ spur, applyFrame() {}, onError: (e) => { throw e; } });
  loop.init("/");
  assert.equal(loop.dispatch({ kind: "viewport", value: '{"w":800}' }), true);
  assert.equal(loop.dispatch({ kind: "back", id: "hw" }), true);
  assert.deepEqual(seen.map((e) => [e.kind, e.id, e.value]), [
    ["viewport", "", '{"w":800}'],
    ["back", "hw", ""],
  ]);
});

test("mountSpurApp with viewportEvents: true delivers boot + live resize/media viewport JSON and cleans up", async () => {
  const w = viewportWin({
    innerWidth: 390,
    innerHeight: 844,
    media: { "(pointer: coarse)": true, "(prefers-color-scheme: dark)": true },
  });
  const timers = fakeTimers();
  const seen = [];
  const spur = {
    spurAppInit: (path) => {
      seen.push(["init", path]);
      return JSON.stringify({ v: 1, tree: { k: "col" }, cmds: [] });
    },
    spurAppEvent: (raw) => {
      const ev = JSON.parse(raw);
      seen.push([ev.kind, ev.id, ev.value]);
      return "";
    },
  };

  const app = await mountSpurApp({
    root: {},
    spur,
    win: w,
    doc: { title: "" },
    dom: { patchTree() {}, attachDelegatedEvents: () => () => {} },
    router: { navigate() {}, currentPath: () => "/mobile" },
    viewportEvents: true,
    viewportDebounceMs: 25,
    cmdOptions: { ...timers },
  });

  assert.equal(seen.length, 2, "init + boot viewport event");
  assert.deepEqual(seen[0], ["init", "/mobile"]);
  assert.equal(seen[1][0], "viewport");
  const bootVp = JSON.parse(seen[1][2]);
  assert.equal(bootVp.w, 390);
  assert.equal(bootVp.h, 844);
  assert.equal(bootVp.pointer, "touch");
  assert.equal(bootVp.dark, true);

  // Live resize updates viewport JSON
  w.innerWidth = 1024;
  w.innerHeight = 768;
  w.fireResize();
  timers.fireAll();
  assert.equal(seen.length, 3);
  assert.equal(seen[2][0], "viewport");
  assert.equal(JSON.parse(seen[2][2]).w, 1024);

  // Back event also dispatches cleanly through mounted app
  assert.equal(app.dispatch({ kind: "back", id: "", value: "" }), true);
  assert.deepEqual(seen[3], ["back", "", ""]);

  // destroy() detaches viewport watcher and leaves no live listeners/timers
  w.innerWidth = 1440;
  w.fireResize();
  app.destroy();
  assert.equal(w.resizeListenerCount(), 0);
  assert.equal(w.mediaListenerCount(), 0);
  assert.equal(timers.live.size, 0);
  assert.equal(seen.length, 4, "no late viewport event after destroy()");
});

test("mountSpurApp without viewportEvents: true attaches zero resize/media listeners and dispatches zero viewport events", async () => {
  for (const opts of [{}, { viewportEvents: false }]) {
    const w = viewportWin({
      innerWidth: 390,
      innerHeight: 844,
      media: { "(pointer: coarse)": true },
    });
    const timers = fakeTimers();
    const seen = [];
    const spur = {
      spurAppInit: (path) => {
        seen.push(["init", path]);
        return JSON.stringify({ v: 1, tree: { k: "col" }, cmds: [] });
      },
      spurAppEvent: (raw) => {
        const ev = JSON.parse(raw);
        seen.push([ev.kind, ev.id, ev.value]);
        return "";
      },
    };

    const app = await mountSpurApp({
      root: {},
      spur,
      win: w,
      doc: { title: "" },
      dom: { patchTree() {}, attachDelegatedEvents: () => () => {} },
      router: { navigate() {}, currentPath: () => "/scroll-safe" },
      cmdOptions: { ...timers },
      ...opts,
    });

    assert.equal(app.viewportWatcher, null, "no viewport watcher instantiated by default");
    assert.equal(w.resizeListenerCount(), 0, "no window resize listener attached");
    assert.equal(w.mediaListenerCount(), 0, "no matchMedia listeners attached");
    assert.equal(seen.length, 1, "only init runs at boot");
    assert.deepEqual(seen[0], ["init", "/scroll-safe"]);

    // Mobile URL-bar scroll resize bursts and media toggles dispatch zero viewport events
    w.innerHeight = 760;
    w.fireResize();
    w.innerHeight = 844;
    w.fireResize();
    w.setMedia("(prefers-color-scheme: dark)", true);
    timers.fireAll();
    assert.equal(seen.length, 1, "resize/media changes dispatch zero viewport events");
    assert.equal(app.emitViewport(), false, "emitViewport is a safe no-op when watcher is disabled");

    // destroy() cleans up safely without a viewport watcher
    app.destroy();
    assert.equal(w.resizeListenerCount(), 0);
    assert.equal(w.mediaListenerCount(), 0);
  }
});
