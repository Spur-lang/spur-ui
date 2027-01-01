// mountSpurApp end-to-end cases (mock Spur app, DOM, router).
import assert from "node:assert/strict";
import { mountSpurApp } from "../app.mjs";
import { resolveSpurApp } from "../app_boot.mjs";
import { KIND_BY_ID, OP } from "../binary_patch.mjs";
import { fire, mount } from "./dom_shim.mjs";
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

const binEnc = new TextEncoder();
const KIND_ID = Object.fromEntries(KIND_BY_ID.map((k, i) => [k, i]));

function encodeTestPatch(ops) {
  const chunks = [];
  const pushU8 = (v) => chunks.push(Uint8Array.of(v & 0xff));
  const pushU16 = (v) => chunks.push(Uint8Array.of(v & 0xff, (v >>> 8) & 0xff));
  const pushU32 = (v) => chunks.push(Uint8Array.of(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff));
  const pushStr = (s) => {
    const b = binEnc.encode(s ?? "");
    pushU32(b.byteLength);
    if (b.byteLength > 0) chunks.push(b);
  };
  chunks.push(Uint8Array.of(0x53, 0x50, 0x42, 0x50));
  pushU16(1);
  pushU16(0);
  pushU32(ops.length);
  for (const op of ops) {
    pushU8(op.op);
    if (op.op === OP.CREATE_NODE) {
      pushU32(op.nodeId);
      pushU8(op.kindId);
      for (const s of [op.key, op.id, op.text, op.href, op.src, op.alt, op.placeholder, op.value]) pushStr(s);
      pushU8(op.flags ?? 0);
      pushU8(op.level ?? 0);
      pushStr(op.aria);
      pushStr(op.styleJson);
    } else if (op.op === OP.SET_TEXT) {
      pushU32(op.nodeId);
      pushStr(op.text);
    } else if (op.op === OP.SET_SX) {
      pushU32(op.nodeId);
      pushStr(op.sxJson);
    } else if (op.op === OP.APPEND_CHILD) {
      pushU32(op.parentId);
      pushU32(op.childId);
    } else if (op.op === OP.SET_ROOT) {
      pushU32(op.rootId);
    }
  }
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.byteLength; }
  return out;
}

function encodeTestFrame({ title = "", hasState = false, state = "", cmds = [], ops = [] }) {
  const patch = encodeTestPatch(ops);
  const chunks = [];
  const pushU16 = (v) => chunks.push(Uint8Array.of(v & 0xff, (v >>> 8) & 0xff));
  const pushU32 = (v) => chunks.push(Uint8Array.of(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff));
  const pushStr = (s) => {
    const b = binEnc.encode(s ?? "");
    pushU32(b.byteLength);
    if (b.byteLength > 0) chunks.push(b);
  };
  chunks.push(Uint8Array.of(0x53, 0x50, 0x42, 0x46));
  pushU16(1);
  pushU16(hasState ? 1 : 0);
  pushStr(title);
  pushStr(hasState ? state : "");
  pushStr(JSON.stringify(cmds));
  pushU32(patch.byteLength);
  chunks.push(patch);
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.byteLength; }
  return out;
}

test("mountSpurApp runs live SPBF/SPBP binary patch transport with WASM heap Bytes ABI and zero leaks", async () => {
  const dec = new TextDecoder();
  const memory = { buffer: new ArrayBuffer(65536) };
  let nextAddr = 1024;
  const live = new Set();

  function spur_allocate(size, managed, length) {
    const ptr = nextAddr;
    nextAddr += (16 + size + 15) & ~15;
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
  function readStr(ptr) {
    if (ptr === 0) return "";
    const len = new DataView(memory.buffer).getUint32(ptr + 12, true);
    return dec.decode(new Uint8Array(memory.buffer, ptr + 16, len));
  }
  function allocBytes(bytes) {
    if (bytes.byteLength === 0) return 0;
    const ptr = spur_allocate(bytes.byteLength, 0, bytes.byteLength);
    new Uint8Array(memory.buffer, ptr + 16, bytes.byteLength).set(bytes);
    return ptr;
  }

  const seen = [];
  const rawWasm = {
    memory,
    spur_allocate,
    spur_release,
    "demo::bin::spurAppInitBin": (pathPtr) => {
      const path = readStr(pathPtr);
      seen.push(["initBin", path]);
      return allocBytes(encodeTestFrame({
        title: "Bin Init",
        hasState: true,
        state: "0",
        ops: [
          { op: OP.CREATE_NODE, nodeId: 0, kindId: KIND_ID.col },
          { op: OP.CREATE_NODE, nodeId: 1, kindId: KIND_ID.text, text: `Path ${path}` },
          { op: OP.SET_SX, nodeId: 1, sxJson: '{"base":{"fg":"#10b981"}}' },
          { op: OP.CREATE_NODE, nodeId: 2, kindId: KIND_ID.button, id: "inc", text: "Count 0" },
          { op: OP.APPEND_CHILD, parentId: 0, childId: 1 },
          { op: OP.APPEND_CHILD, parentId: 0, childId: 2 },
          { op: OP.SET_ROOT, rootId: 0 },
        ],
      }));
    },
    "demo::bin::spurAppEventBin": (statePtr, evPtr) => {
      const st = readStr(statePtr);
      const ev = JSON.parse(readStr(evPtr));
      seen.push(["eventBin", st, ev.kind, ev.id]);
      if (ev.kind === "click" && ev.id === "inc") {
        const next = String(Number(st) + 1);
        return allocBytes(encodeTestFrame({
          title: `Bin Count ${next}`,
          hasState: true,
          state: next,
          cmds: [{ k: "kv_set", id: "save", key: "n", value: next }],
          ops: [{ op: OP.SET_TEXT, nodeId: 2, text: `Count ${next}` }],
        }));
      }
      return 0;
    },
  };

  const { doc, root } = mount();
  const storage = mockStorage();
  const app = await mountSpurApp({
    root,
    spur: rawWasm,
    doc,
    win: win(),
    router: { navigate() {}, currentPath: () => "/bin" },
    cmdOptions: { storage },
  });

  assert.equal(app.transport, "binary");
  assert.equal(doc.title, "Bin Init");
  assert.equal(app.appState, "0");
  assert.equal(live.size, 0, "all WASM heap handles released after initBin");
  const col = root.firstChild;
  assert.equal(col.childNodes[0].textContent, "Path /bin");
  assert.ok(col.childNodes[0].className.includes("spur-x-"));
  const btn = col.childNodes[1];
  assert.equal(btn.textContent, "Count 0");

  // Trigger real delegated click event -> O(1) SetText patch + kv_set cmd + state threading
  fire(btn, "click");
  await settle(4);
  assert.equal(col.childNodes[1], btn, "element identity preserved across binary patch");
  assert.equal(btn.textContent, "Count 1");
  assert.equal(doc.title, "Bin Count 1");
  assert.equal(app.appState, "1");
  assert.equal(storage.map.get("spur:n"), "1", "cmds from SPBF binary frame executed");
  assert.equal(live.size, 0, "all WASM heap handles released after eventBin");
  assert.deepEqual(seen.slice(0, 2), [["initBin", "/bin"], ["eventBin", "0", "click", "inc"]]);
  app.destroy();

  // Explicit transport: "json" forces JSON mode even when *Bin exports exist
  const dualApp = {
    spurAppInit: () => JSON.stringify({ v: 1, title: "JSON Forced", tree: { k: "text", text: "json-ok" }, cmds: [] }),
    spurAppEvent: () => "",
    spurAppInitBin: () => { throw new Error("must not call initBin when transport === json"); },
    spurAppEventBin: () => { throw new Error("must not call eventBin when transport === json"); },
  };
  const { doc: jDoc, root: jRoot } = mount();
  const forced = await mountSpurApp({
    root: jRoot,
    spur: dualApp,
    transport: "json",
    doc: jDoc,
    win: win(),
    router: { navigate() {}, currentPath: () => "/" },
  });
  assert.equal(forced.transport, "json");
  assert.equal(jDoc.title, "JSON Forced");
  assert.equal(jRoot.firstChild.textContent, "json-ok");
  forced.destroy();
});

test("zero-flicker hydration removes <style data-spur-ssr-sheet=\"1\"> after live sheet renders", async () => {
  // 1) JSON mode handoff
  {
    const { doc, root } = mount();
    const ssrStyle = doc.createElement("style");
    ssrStyle.setAttribute("data-spur-ssr-sheet", "1");
    ssrStyle.appendChild(doc.createTextNode(".spur-x-ssr{color:#fff}"));
    doc.head.appendChild(ssrStyle);
    const ssrPageStyles = doc.createElement("style");
    ssrPageStyles.setAttribute("data-spur-ssr-styles", "1");
    doc.head.appendChild(ssrPageStyles);
    root.setAttribute("data-spur-ssr", "1");
    const placeholder = doc.createElement("p");
    placeholder.textContent = "SSR";
    root.appendChild(placeholder);

    const spur = {
      spurAppInit: () => JSON.stringify({
        v: 1,
        title: "Hydrated JSON",
        tree: { k: "box", sx: { base: { bg: "#112233" } }, c: [{ k: "text", text: "Live" }] },
        cmds: [],
      }),
      spurAppEvent: () => "",
    };

    const app = await mountSpurApp({
      root,
      spur,
      doc,
      win: win(),
      router: { navigate() {}, currentPath: () => "/" },
    });

    assert.equal(root.hasAttribute("data-spur-ssr"), false);
    assert.equal(root.getAttribute("data-spur-hydrated"), "1");
    assert.equal(doc.head.querySelector('style[data-spur-ssr-sheet="1"]'), null, "SSR sheet removed after live patchTree");
    const liveSheet = doc.head.querySelector('style[data-spur-custom-styles="1"]');
    assert.ok(liveSheet, "live custom style sheet populated before SSR sheet removal");
    assert.match(liveSheet.textContent, /background-color:#112233/);
    assert.ok(
      doc.head.childNodes.indexOf(liveSheet) < doc.head.childNodes.indexOf(ssrPageStyles),
      "live custom style sheet stays before data-spur-ssr-styles after JSON hydration",
    );
    app.destroy();
  }

  // 2) Binary mode handoff
  {
    const { doc, root } = mount();
    const ssrStyle = doc.createElement("style");
    ssrStyle.setAttribute("data-spur-ssr-sheet", "1");
    ssrStyle.appendChild(doc.createTextNode(".spur-x-ssr{color:#fff}"));
    doc.head.appendChild(ssrStyle);
    const ssrPageStyles = doc.createElement("style");
    ssrPageStyles.setAttribute("data-spur-ssr-styles", "1");
    doc.head.appendChild(ssrPageStyles);
    root.setAttribute("data-spur-ssr", "1");
    root.appendChild(doc.createElement("div"));

    const spur = {
      spurAppInitBin: () => encodeTestFrame({
        title: "Hydrated Bin",
        ops: [
          { op: OP.CREATE_NODE, nodeId: 0, kindId: KIND_ID.box },
          { op: OP.SET_SX, nodeId: 0, sxJson: '{"base":{"bg":"#334455"}}' },
          { op: OP.SET_ROOT, rootId: 0 },
        ],
      }),
      spurAppEventBin: () => new Uint8Array(0),
    };

    const app = await mountSpurApp({
      root,
      spur,
      doc,
      win: win(),
      router: { navigate() {}, currentPath: () => "/" },
    });

    assert.equal(app.transport, "binary");
    assert.equal(root.hasAttribute("data-spur-ssr"), false);
    assert.equal(root.getAttribute("data-spur-hydrated"), "1");
    assert.equal(doc.head.querySelector('style[data-spur-ssr-sheet="1"]'), null, "SSR sheet removed after live applyBinaryPatch");
    const liveSheet = doc.head.querySelector('style[data-spur-custom-styles="1"]');
    assert.ok(liveSheet, "live custom style sheet populated in binary mode");
    assert.match(liveSheet.textContent, /background-color:#334455/);
    assert.ok(
      doc.head.childNodes.indexOf(liveSheet) < doc.head.childNodes.indexOf(ssrPageStyles),
      "live custom style sheet stays before data-spur-ssr-styles after binary hydration",
    );
    app.destroy();
  }
});

test("loadSpur streams WASM via WebAssembly.instantiateStreaming with clean arrayBuffer fallback", async () => {
  // 1) Streaming fast path: compiles directly from cloned Response without arrayBuffer() or bridge import
  let arrayBufCalls = 0, importCalls = 0, cancelCalls = 0, streamCalls = 0;
  const mockStreamWasm = {
    instantiateStreaming: async (respPromise, imports) => {
      streamCalls += 1;
      assert.equal(typeof imports?.env?.print_text, "function");
      assert.equal(typeof imports?.env?.print_int, "function");
      await respPromise;
      return {
        instance: {
          exports: {
            "demo::stream::spurAppInit": () => JSON.stringify({ v: 1, title: "Streamed", tree: { k: "text", text: "ok" }, cmds: [] }),
            "demo::stream::spurAppEvent": () => "",
          },
        },
      };
    },
    instantiate: async () => { throw new Error("should not call instantiate when streaming succeeds"); },
  };
  const makeStreamResp = () => {
    const resp = {
      ok: true,
      status: 200,
      body: { cancel: async () => { cancelCalls += 1; } },
      arrayBuffer: async () => { arrayBufCalls += 1; return new ArrayBuffer(4); },
    };
    resp.clone = () => resp;
    return resp;
  };
  const doc1 = { title: "" };
  const app1 = await mountSpurApp({
    root: {},
    wasmUrl: "/app.abc12345.wasm",
    bridgeUrl: "/app.abc12345.wasm.mjs",
    win: win(),
    doc: doc1,
    fetchImpl: async () => makeStreamResp(),
    importImpl: async () => { importCalls += 1; return {}; },
    instantiateImpl: mockStreamWasm,
    dom: { patchTree() {}, attachDelegatedEvents: () => () => {} },
    router: { navigate() {}, currentPath: () => "/" },
  });
  assert.equal(streamCalls, 1, "instantiateStreaming invoked");
  assert.equal(arrayBufCalls, 0, "arrayBuffer skipped when streaming succeeds");
  assert.equal(importCalls, 0, "bridge import skipped when streaming succeeds");
  assert.equal(cancelCalls, 1, "unused response body tee cancelled");
  assert.equal(doc1.title, "Streamed");
  app1.destroy();

  // 2) Wrong MIME / LinkError fallback to arrayBuffer() + bridge instantiateSpur
  let fbStreamCalls = 0, fbArrayBufCalls = 0, fbBridgeCalls = 0;
  const failingStreamWasm = {
    instantiateStreaming: async () => { fbStreamCalls += 1; throw new TypeError("Incorrect response MIME type"); },
    instantiate: async () => { throw new Error("bridge should instantiate when bridgeUrl is present"); },
  };
  const makeFbResp = () => {
    const resp = {
      ok: true,
      status: 200,
      arrayBuffer: async () => { fbArrayBufCalls += 1; return new Uint8Array([0, 97, 115, 109]).buffer; },
    };
    resp.clone = () => resp;
    return resp;
  };
  const doc2 = { title: "" };
  const app2 = await mountSpurApp({
    root: {},
    wasmUrl: "/app.abc12345.wasm",
    win: win(),
    doc: doc2,
    fetchImpl: async () => makeFbResp(),
    importImpl: async () => ({
      instantiateSpur: async (bytes) => {
        fbBridgeCalls += 1;
        assert.equal(bytes.length, 4);
        return {
          spurAppInit: () => JSON.stringify({ v: 1, title: "FallbackBridge", tree: { k: "box" }, cmds: [] }),
          spurAppEvent: () => "",
        };
      },
    }),
    instantiateImpl: failingStreamWasm,
    dom: { patchTree() {}, attachDelegatedEvents: () => () => {} },
    router: { navigate() {}, currentPath: () => "/" },
  });
  assert.equal(fbStreamCalls, 1);
  assert.equal(fbArrayBufCalls, 1);
  assert.equal(fbBridgeCalls, 1);
  assert.equal(doc2.title, "FallbackBridge");
  app2.destroy();

  // 3) Bridgelss fallback (`bridgeUrl: null`) falls back to arrayBuffer() + WebAssembly.instantiate
  let rawInstCalls = 0;
  const doc3 = { title: "" };
  const app3 = await mountSpurApp({
    root: {},
    wasmUrl: "/app.abc12345.wasm",
    bridgeUrl: null,
    win: win(),
    doc: doc3,
    fetchImpl: async () => makeFbResp(),
    instantiateImpl: {
      instantiateStreaming: async () => { throw new TypeError("no streaming"); },
      instantiate: async (buf, imports) => {
        rawInstCalls += 1;
        assert.equal(buf.byteLength, 4);
        assert.equal(typeof imports?.env?.print_text, "function");
        return {
          instance: {
            exports: {
              spurAppInit: () => JSON.stringify({ v: 1, title: "FallbackRaw", tree: { k: "box" }, cmds: [] }),
              spurAppEvent: () => "",
            },
          },
        };
      },
    },
    dom: { patchTree() {}, attachDelegatedEvents: () => () => {} },
    router: { navigate() {}, currentPath: () => "/" },
  });
  assert.equal(rawInstCalls, 1);
  assert.equal(doc3.title, "FallbackRaw");
  app3.destroy();
});
