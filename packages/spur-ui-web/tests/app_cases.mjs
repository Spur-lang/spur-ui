// mountSpurApp end-to-end cases (mock Spur app, DOM, router).
import assert from "node:assert/strict";
import { mountSpurApp } from "../app.mjs";
import { resolveSpurApp } from "../app_boot.mjs";
import { mockFetch, mockStorage, settle, win } from "./cmds_mocks.mjs";

export const cases = [];
const test = (name, fn) => cases.push({ name, fn });

function mockApp() {
  const calls = [];
  let depth = 0, maxDepth = 0, count = 0;
  const frame = (text, cmds = []) => JSON.stringify({ v: 1, title: `T${count}`, tree: { k: "col", c: [{ k: "text", text }, { k: "island", id: "i", island: "clock" }] }, cmds });
  const enter = (fn) => { depth += 1; maxDepth = Math.max(maxDepth, depth); try { return fn(); } finally { depth -= 1; } };
  return {
    calls, get maxDepth() { return maxDepth; },
    spurAppInit: (path) => enter(() => { calls.push(["init", path]); return frame(`init ${path}`, [{ k: "kv_get", id: "boot", key: "count" }]); }),
    spurAppEvent: (raw) => enter(() => {
      const ev = JSON.parse(raw);
      calls.push([ev.kind, ev.id, ev.value]);
      count += 1;
      if (ev.kind === "kv" && ev.id === "boot") return frame("booted", [{ k: "kv_set", id: "save", key: "count", value: "1" }, { k: "navigate", path: "/next" }]);
      if (ev.kind === "click") return frame("clicked", [{ k: "http_fetch", id: "h", method: "GET", url: "/api/x" }]);
      if (ev.kind === "http") return "";
      return frame(`${ev.kind}`);
    }),
  };
}

test("mountSpurApp event -> frame -> cmd -> event loop is re-entrancy safe", async () => {
  const spur = mockApp();
  const patches = [], mounted = [], doc = { title: "" };
  let routerOnRoute = null, delegated = null, detached = 0, routerDestroyed = 0;
  const dom = {
    patchTree(root, prev, next, ctx) {
      patches.push(next.c[0].text);
      if (!prev) ctx.onIslandMount({ id: "isl" }, next.c[1]);
      if (next.c[0].text === "clicked") ctx.dispatch({ kind: "input", id: "sync", value: "during-patch" });
    },
    attachDelegatedEvents(root, dispatch) { delegated = dispatch; return () => { detached += 1; }; },
  };
  const createRouter = ({ onRoute }) => {
    routerOnRoute = onRoute;
    return { navigate: (p) => onRoute(p), currentPath: () => "/start", destroy: () => { routerDestroyed += 1; } };
  };
  const storage = mockStorage();
  storage.setItem("spur:count", "41");
  const app = await mountSpurApp({
    root: {}, spur, doc, win: win(), dom, createRouter,
    fetchImpl: mockFetch({ "https://app.example/api/x": { status: 200, body: "data" } }),
    islands: { clock: () => { mounted.push("on"); return () => mounted.push("off"); } },
    cmdOptions: { storage },
  });
  assert.deepEqual(spur.calls[0], ["init", "/start"]);
  await settle(8);
  assert.deepEqual(spur.calls.slice(1, 3), [["kv", "boot", "41"], ["route", "", "/next"]]);
  assert.equal(storage.map.get("spur:count"), "1");
  assert.equal(doc.title.startsWith("T"), true);
  assert.equal(typeof routerOnRoute, "function");
  delegated({ kind: "click", id: "btn", value: "" });
  await settle(8);
  const kinds = spur.calls.map((c) => c[0]);
  assert.deepEqual(kinds.slice(kinds.indexOf("click")), ["click", "input", "http"]);
  assert.deepEqual(spur.calls.at(-1), ["http", "h", "data"]);
  assert.equal(spur.maxDepth, 1, "never re-entered WASM synchronously");
  assert.equal(app.dispatch({ kind: "bogus" }), false, "unknown kinds dropped");
  assert.deepEqual(mounted, ["on"]);
  app.destroy();
  assert.deepEqual(mounted, ["on", "off"]);
  assert.equal(detached, 1);
  assert.equal(routerDestroyed, 1);
  assert.equal(app.dispatch({ kind: "click", id: "x" }), false);
});

test("mountSpurApp loads Spur via generated .wasm.mjs bridge and rejects bad frames", async () => {
  const imported = [], errors = [];
  const bridge = { instantiateSpur: async (bytes) => ({ exports: { spurAppInit: () => '{"v":2,"tree":{}}', spurAppEvent: () => "not json", len: bytes.length } }) };
  const app = await mountSpurApp({
    root: {}, wasmUrl: "/app.wasm", win: win(), doc: { title: "" },
    importImpl: async (h) => { imported.push(h); return bridge; },
    fetchImpl: async () => ({ ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(4) }),
    dom: { patchTree: () => { throw new Error("must not patch"); }, attachDelegatedEvents: () => () => {} },
    router: { navigate: () => {} },
    onError: (e) => errors.push(e.message),
  });
  assert.deepEqual(imported, ["https://app.example/app.wasm.mjs"], "resolved against the page");
  assert.equal(app.spur.len, 4);
  app.dispatch({ kind: "click", id: "b" });
  assert.equal(errors.length, 2);
  assert.match(errors[0], /v === 1/);
  await assert.rejects(mountSpurApp({ root: {}, spur: {}, dom: {}, router: { navigate() {} } }), /spurAppInit/);
  app.destroy();
});

test("mountSpurApp prefers top-level instantiateSpur wrappers over raw .exports", async () => {
  const seen = [];
  const rawThrows = () => { throw new Error("raw unwrapped WASM export must not be called"); };
  const bridge = {
    instantiateSpur: async () => Object.assign(Object.create(null), {
      "demo::app::spurAppInit": (path) => {
        seen.push(["wrapped-init", path]);
        return JSON.stringify({ v: 1, title: "Spur3", tree: { k: "box" }, cmds: [] });
      },
      "demo::app::spurAppEvent": (state, evJson) => {
        seen.push(["wrapped-event", state, JSON.parse(evJson).id]);
        return "";
      },
      memory: { buffer: new ArrayBuffer(64) },
      exports: {
        "demo::app::spurAppInit": rawThrows,
        "demo::app::spurAppEvent": rawThrows,
      },
    }),
  };
  const app = await mountSpurApp({
    root: {}, wasmUrl: "/app.wasm", win: win(), doc: { title: "" },
    importImpl: async () => bridge,
    fetchImpl: async () => ({ ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(4) }),
    dom: { patchTree() {}, attachDelegatedEvents: () => () => {} },
    router: { navigate() {}, currentPath: () => "/spur3" },
  });
  app.dispatch({ kind: "click", id: "ok" });
  assert.deepEqual(seen, [["wrapped-init", "/spur3"], ["wrapped-event", "", "ok"]]);
  app.destroy();
});

test("mountSpurApp resolves namespaced <ns>::spurAppInit/Event and salAppInit/Event fallback", async () => {
  const seen = [];
  const nsSpur = Object.assign(Object.create(null), {
    "demo::spa::spurAppInit": (p) => { seen.push(["spur", p]); return JSON.stringify({ v: 1, title: "NS", tree: { k: "box" }, cmds: [] }); },
    "demo::spa::spurAppEvent": () => "",
  });
  const app = await mountSpurApp({
    root: {}, spur: nsSpur, win: win(), doc: { title: "" },
    dom: { patchTree() {}, attachDelegatedEvents: () => () => {} }, router: { navigate() {}, currentPath: () => "/ns" },
  });
  assert.deepEqual(seen, [["spur", "/ns"]]);
  app.destroy();

  const legacySal = Object.assign(Object.create(null), {
    "demo::spa::salAppInit": (p) => { seen.push(["sal", p]); return JSON.stringify({ v: 1, title: "SAL", tree: { k: "box" }, cmds: [] }); },
    "demo::spa::salAppEvent": () => "",
  });
  const appSal = await mountSpurApp({
    root: {}, sal: legacySal, win: win(), doc: { title: "" },
    dom: { patchTree() {}, attachDelegatedEvents: () => () => {} }, router: { navigate() {}, currentPath: () => "/legacy" },
  });
  assert.deepEqual(seen, [["spur", "/ns"], ["sal", "/legacy"]]);
  appSal.destroy();

  const dup = { "a::spurAppInit": () => "", "b::spurAppInit": () => "", "a::spurAppEvent": () => "" };
  await assert.rejects(mountSpurApp({ root: {}, spur: dup, dom: {}, router: { navigate() {} } }), /Ambiguous/);
});

test("resolveSpurApp marshals JS strings <-> Spur WASM heap blocks with zero leaks", async () => {
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const memory = { buffer: new ArrayBuffer(65536) };
  let nextAddr = 1024;
  const live = new Set();

  function spur_allocate(size, managed, length) {
    const ptr = nextAddr;
    const stride = (16 + size + 15) & ~15;
    nextAddr += stride;
    const view = new DataView(memory.buffer);
    view.setInt32(ptr, 1, true);
    view.setUint32(ptr + 4, 0, true);
    view.setUint32(ptr + 8, managed, true);
    view.setUint32(ptr + 12, length, true);
    live.add(ptr);
    return ptr;
  }
  function spur_release(ptr) {
    if (ptr === 0) return;
    const view = new DataView(memory.buffer);
    const rc = view.getInt32(ptr, true);
    if (rc <= 0) return;
    view.setInt32(ptr, rc - 1, true);
    if (rc === 1) live.delete(ptr);
  }
  function readBlock(ptr) {
    if (ptr === 0) return "";
    const len = new DataView(memory.buffer).getUint32(ptr + 12, true);
    return dec.decode(new Uint8Array(memory.buffer, ptr + 16, len));
  }
  function allocBlock(str) {
    const b = enc.encode(str);
    if (b.length === 0) return 0;
    const ptr = spur_allocate(b.length, 0, b.length);
    new Uint8Array(memory.buffer, ptr + 16, b.length).set(b);
    return ptr;
  }

  const seen = [];
  const rawExports = {
    memory,
    spur_allocate,
    spur_release,
    "demo::counter::spurAppInit": (pathPtr) => {
      assert.equal(typeof pathPtr, "number");
      const p = readBlock(pathPtr);
      seen.push(["init", p]);
      return allocBlock(JSON.stringify({ v: 1, title: "Spur — Café", state: "0", tree: { k: "text", text: p }, cmds: [] }));
    },
    "demo::counter::spurAppEvent": (statePtr, evPtr) => {
      assert.equal(typeof statePtr, "number");
      assert.equal(typeof evPtr, "number");
      const st = readBlock(statePtr);
      const ev = JSON.parse(readBlock(evPtr));
      seen.push(["event", st, ev.id]);
      if (ev.id === "noop") return 0;
      if (ev.id === "boom") throw new Error("simulated failure");
      const next = String(Number(st) + 1);
      return allocBlock(JSON.stringify({ v: 1, title: "Spur — Café", state: next, tree: { k: "text", text: next }, cmds: [] }));
    },
  };
  const loaded = Object.assign(Object.create(null), {
    "demo::counter::spurAppInit": (p0) => rawExports["demo::counter::spurAppInit"](p0),
    "demo::counter::spurAppEvent": (p0, p1) => rawExports["demo::counter::spurAppEvent"](p0, p1),
    memory,
    exports: rawExports,
  });

  const errors = [];
  const doc = { title: "" };
  const app = await mountSpurApp({
    root: {}, spur: loaded, win: win(), doc,
    dom: { patchTree() {}, attachDelegatedEvents: () => () => {} },
    router: { navigate() {}, currentPath: () => "/café" },
    onError: (e) => errors.push(e.message),
  });
  assert.equal(doc.title, "Spur — Café");
  assert.equal(app.appState, "0");
  assert.equal(live.size, 0, "init args and result released");

  app.dispatch({ kind: "click", id: "inc" });
  assert.equal(app.appState, "1");
  assert.equal(live.size, 0, "event args and result released");

  app.dispatch({ kind: "click", id: "noop" });
  assert.equal(app.appState, "1");
  assert.equal(live.size, 0, "null handle (0) returns empty string cleanly");

  app.dispatch({ kind: "click", id: "boom" });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /simulated failure/);
  assert.equal(live.size, 0, "event args still released on error");

  assert.deepEqual(seen, [["init", "/café"], ["event", "0", "inc"], ["event", "1", "noop"], ["event", "1", "boom"]]);

  // Calling resolveSpurApp twice must not double-wrap.
  const twice = resolveSpurApp(app.spur);
  assert.equal(twice.spurAppEvent.length, 2);
  const frameStr = twice.spurAppInit("");
  assert.ok(JSON.parse(frameStr).v === 1);
  assert.equal(live.size, 0);
  app.destroy();
});
