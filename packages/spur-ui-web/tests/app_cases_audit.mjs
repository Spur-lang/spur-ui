// Blind-audit regressions for mountSpurApp: page-relative URLs, `.spur-root`, destroy/overflow/trap.
import assert from "node:assert/strict";
import { mountSpurApp } from "../app.mjs";
import { mockStorage, settle, win } from "./cmds_mocks.mjs";

export const cases = [];
const test = (name, fn) => cases.push({ name, fn });

const seams = { dom: { patchTree() {}, attachDelegatedEvents: () => () => {} }, router: { navigate() {} } };
const rootEl = () => { const classes = new Set(); return { classes, classList: { add: (c) => classes.add(c) } }; };
const frame = (cmds = []) => JSON.stringify({ v: 1, tree: { k: "col" }, cmds });

test("wasmUrl / bridgeUrl resolve against document.baseURI; root gets .spur-root", async () => {
  const imported = [], fetched = [];
  const bridge = { instantiateSpur: async () => ({ spurAppInit: () => frame(), spurAppEvent: () => "" }) };
  const opts = (extra) => ({
    ...seams, ...extra, win: win("https://example.test/deep/page"),
    importImpl: async (h) => { imported.push(h); return bridge; },
    fetchImpl: async (u) => { fetched.push(u); return { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(1) }; },
  });
  const root = rootEl();
  const app = await mountSpurApp(opts({ root, wasmUrl: "./app.wasm", doc: { title: "", baseURI: "https://example.test/" } }));
  assert.deepEqual(imported, ["https://example.test/app.wasm.mjs"], "not relative to spur-ui-web/app.mjs");
  assert.deepEqual(fetched, ["https://example.test/app.wasm"]);
  assert.equal(root.classes.has("spur-root"), true);
  app.destroy();
  const app2 = await mountSpurApp(opts({ root: rootEl(), wasmUrl: "app.wasm", bridgeUrl: "./b/app.wasm.mjs", doc: { title: "" } }));
  assert.deepEqual(imported.slice(1), ["https://example.test/deep/b/app.wasm.mjs"], "falls back to location.href");
  assert.equal(fetched[1], "https://example.test/deep/app.wasm");
  app2.destroy();
  const app3 = await mountSpurApp({ ...seams, root: {}, spur: { spurAppInit: () => frame(), spurAppEvent: () => "" }, doc: { title: "" }, win: win() });
  app3.destroy(); // a root without classList is fine
});

function scripted(onEvent) {
  const events = [];
  return { events, spurAppInit: () => frame(), spurAppEvent: (raw) => { const ev = JSON.parse(raw); events.push(ev); return onEvent(ev); } };
}

test("no command side effects or replies after destroy()", async () => {
  const storage = mockStorage();
  const spur = scripted((ev) => (ev.kind === "click" ? frame([{ k: "kv_set", id: "s", key: "x", value: "1" }]) : ""));
  const app = await mountSpurApp({ ...seams, root: {}, spur, doc: { title: "" }, win: win(), cmdOptions: { storage } });
  app.dispatch({ kind: "click", id: "save" });
  app.destroy();
  await settle(6);
  assert.equal(storage.map.size, 0, "queued kv_set must not run after destroy");
  assert.deepEqual(spur.events.map((e) => e.kind), ["click"]);
});

test("commands past MAX_CMDS_PER_FRAME reply ok: false, status 429 instead of hanging", async () => {
  const cmds = Array.from({ length: 70 }, (_, i) => ({ k: "kv_get", id: `g${i}`, key: "k" }));
  cmds.push({ k: "navigate", path: "/x" }, { k: "kv_get", key: "no-id" });
  const spur = scripted((ev) => (ev.kind === "click" ? frame(cmds) : ""));
  const storage = mockStorage();
  storage.setItem("spur:k", "v");
  const app = await mountSpurApp({ ...seams, root: {}, spur, doc: { title: "" }, win: win(), cmdOptions: { storage } });
  app.dispatch({ kind: "click", id: "go" });
  await settle(10);
  const replies = spur.events.filter((e) => e.kind === "kv");
  assert.equal(replies.length, 70, "every id'd command gets exactly one reply");
  assert.deepEqual(replies.filter((e) => e.status === 429).map((e) => e.id), ["g64", "g65", "g66", "g67", "g68", "g69"]);
  assert.ok(replies.filter((e) => e.status === 429).every((e) => e.ok === false));
  assert.equal(replies.filter((e) => e.ok).length, 64);
  app.destroy();
});

test("a WebAssembly.RuntimeError trap stops the app for good", async () => {
  const errors = [];
  let calls = 0;
  const spur = scripted(() => { calls += 1; throw new WebAssembly.RuntimeError("unreachable"); });
  const app = await mountSpurApp({ ...seams, root: {}, spur, doc: { title: "" }, win: win(), onError: (e) => errors.push(e) });
  assert.equal(app.trapped, false);
  app.dispatch({ kind: "click", id: "a" });
  assert.equal(app.trapped, true);
  assert.equal(app.dispatch({ kind: "click", id: "b" }), false);
  await settle(3);
  assert.equal(calls, 1, "corrupted WASM is never re-entered");
  assert.equal(errors.length, 1);
  assert.ok(errors[0] instanceof WebAssembly.RuntimeError);
  const plain = scripted(() => { throw new Error("app bug"); });
  const ok = await mountSpurApp({ ...seams, root: {}, spur: plain, doc: { title: "" }, win: win(), onError: () => {} });
  ok.dispatch({ kind: "click", id: "a" });
  assert.equal(ok.trapped, false, "ordinary JS errors do not trap");
  assert.equal(ok.dispatch({ kind: "click", id: "b" }), true);
  ok.destroy();
  app.destroy();
});
