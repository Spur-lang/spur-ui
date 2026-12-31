// Self-contained Node tests for the built-in `"spur-gfx"` island bridge (zero npm deps).
// Run: node packages/spur-ui-web/tests/island_gfx_test.mjs
import assert from "node:assert/strict";
import { mount } from "./dom_shim.mjs";
import { createSpurGfxIsland, mountSpurGfx } from "../island_gfx.mjs";
import { BUILTIN_ISLANDS, createIslandRegistry } from "../islands.mjs";

const cases = [];
const test = (name, fn) => cases.push({ name, fn });

test("BUILTIN_ISLANDS registers `spur-gfx` resolving to mountSpurGfx", async () => {
  assert.equal(Object.hasOwn(BUILTIN_ISLANDS, "spur-gfx"), true);
  assert.equal(typeof BUILTIN_ISLANDS["spur-gfx"], "function");
  const resolved = await BUILTIN_ISLANDS["spur-gfx"]();
  assert.equal(resolved, mountSpurGfx);
});

test("canvas creation, DPR sizing from props, and fallback to el.clientWidth/clientHeight", async () => {
  const { root } = mount();
  const handle = await mountSpurGfx(root, { width: 320, height: 180 }, { env: { devicePixelRatio: 2 } });
  const canvas = root.querySelector(".spur-gpu-canvas");
  assert.ok(canvas, "canvas appended with class spur-gpu-canvas");
  assert.equal(handle.canvas, canvas);
  assert.equal(canvas.tagName, "CANVAS");
  assert.equal(canvas.className, "spur-gpu-canvas");
  assert.equal(canvas.width, 640);
  assert.equal(canvas.height, 360);
  assert.equal(canvas.style.getPropertyValue("width"), "320px");
  assert.equal(canvas.style.getPropertyValue("height"), "180px");
  handle.unmount();
  assert.equal(root.childNodes.length, 0);

  // Fallback to el.clientWidth / el.clientHeight when props omit dimensions
  root.clientWidth = 480;
  root.clientHeight = 270;
  const fallback = await mountSpurGfx(root, {}, { env: { devicePixelRatio: 1.5 } });
  assert.equal(fallback.canvas.width, 720);
  assert.equal(fallback.canvas.height, 405);
  assert.equal(fallback.canvas.style.getPropertyValue("width"), "480px");
  assert.equal(fallback.canvas.style.getPropertyValue("height"), "270px");
  fallback.unmount();
});

test("bootSpurWebApp invocation, live update(nextProps) without remount, and idempotent unmount()", async () => {
  const { root } = mount();
  const bootCalls = [];
  const updateCalls = [];
  let destroyCalls = 0;

  const fakeWasm = new Uint8Array([0, 97, 115, 109]);
  const bootSpurWebApp = async (wasm, opts) => {
    bootCalls.push({ wasm, opts });
    return {
      update(nextProps, meta) { updateCalls.push({ nextProps, meta }); },
      destroy() { destroyCalls += 1; },
    };
  };

  const handle = await mountSpurGfx(
    root,
    { wasm: fakeWasm, width: 400, height: 300, scene: "intro" },
    { chunk: { bootSpurWebApp }, env: { devicePixelRatio: 2 } },
  );

  assert.equal(bootCalls.length, 1);
  assert.equal(bootCalls[0].wasm, fakeWasm);
  assert.equal(bootCalls[0].opts.canvas, handle.canvas);
  assert.equal(bootCalls[0].opts.width, 400);
  assert.equal(bootCalls[0].opts.height, 300);
  assert.equal(bootCalls[0].opts.dpr, 2);

  const initialCanvas = handle.canvas;
  assert.equal(initialCanvas.width, 800);
  assert.equal(initialCanvas.height, 600);

  // Update props & dimensions in-place: same canvas, no second bootSpurWebApp call
  handle.update({ width: 500, height: 250, scene: "combat" });
  assert.equal(bootCalls.length, 1, "must not remount or re-boot on update");
  assert.equal(root.firstChild, initialCanvas, "same canvas element kept in DOM");
  assert.equal(handle.canvas, initialCanvas);
  assert.equal(initialCanvas.width, 1000);
  assert.equal(initialCanvas.height, 500);
  assert.equal(initialCanvas.style.getPropertyValue("width"), "500px");
  assert.equal(initialCanvas.style.getPropertyValue("height"), "250px");
  assert.equal(updateCalls.length, 1);
  assert.deepEqual(updateCalls[0].nextProps, { width: 500, height: 250, scene: "combat" });
  assert.equal(updateCalls[0].meta.canvas, initialCanvas);

  // Idempotent unmount: destroy called once, canvas removed, post-unmount updates ignored
  handle.unmount();
  handle.unmount();
  assert.equal(destroyCalls, 1, "double unmount must not call destroy twice");
  assert.equal(root.childNodes.length, 0, "canvas removed from container");
  handle.update({ width: 999, scene: "after-unmount" });
  assert.equal(updateCalls.length, 1, "update after unmount is a no-op");
});

test("createSpurGfxIsland supports options.bootApp + onProps + dispose", async () => {
  const { root } = mount();
  const seenProps = [];
  let disposeCount = 0;
  let bootCount = 0;

  const customMount = createSpurGfxIsland({
    wasm: "./engine.wasm",
    dpr: 2,
    bootApp: async (wasm, opts) => {
      bootCount += 1;
      assert.equal(wasm, "./engine.wasm");
      assert.equal(opts.canvas.className, "spur-gpu-canvas");
      return {
        onProps(next) { seenProps.push(next); },
        dispose() { disposeCount += 1; },
      };
    },
  });

  const handle = await customMount(root, { width: 200, height: 100, speed: 1 });
  assert.equal(bootCount, 1);
  assert.equal(handle.canvas.width, 400);
  assert.equal(handle.canvas.height, 200);
  handle.update({ speed: 3 });
  assert.deepEqual(seenProps, [{ speed: 3 }]);
  assert.equal(handle.canvas.width, 400, "unchanged dimensions stay intact");
  handle.unmount();
  handle.unmount();
  assert.equal(disposeCount, 1);
  assert.equal(root.childNodes.length, 0);
});

test("createIslandRegistry mounts built-in `spur-gfx` via module chunk (`mount` / `default`) and forwards updates", async () => {
  const { root } = mount();
  const events = [];
  const fakeModule = {
    mount(el, props, ctx) {
      events.push(["mount", el === root, props.mode, ctx.canvas.tagName]);
      return {
        update(next) { events.push(["update", next.mode]); },
        destroy() { events.push(["destroy"]); },
      };
    },
  };
  const chunkLoader = {
    loadModuleChunk: async (spec) => {
      events.push(["load", spec]);
      return fakeModule;
    },
  };

  const reg = createIslandRegistry({}, { chunkLoader, env: { devicePixelRatio: 1 } });
  const ok = await reg.mount(root, {
    island: "spur-gfx",
    chunk: "./scene.mjs",
    value: JSON.stringify({ width: 300, height: 200, mode: "wireframe" }),
  });
  assert.equal(ok, true);
  assert.equal(root.children.length, 1);
  assert.equal(root.firstChild.width, 300);
  assert.equal(root.firstChild.height, 200);

  const canvasBefore = root.firstChild;
  reg.update(root, {
    island: "spur-gfx",
    chunk: "./scene.mjs",
    value: JSON.stringify({ width: 360, height: 240, mode: "shaded" }),
  });
  assert.equal(root.firstChild, canvasBefore, "registry update keeps same canvas");
  assert.equal(root.firstChild.width, 360);
  assert.equal(root.firstChild.height, 240);

  reg.unmount(root);
  reg.unmount(root);
  assert.equal(root.children.length, 0);
  assert.deepEqual(events, [
    ["load", "./scene.mjs"],
    ["mount", true, "wireframe", "CANVAS"],
    ["update", "shaded"],
    ["destroy"],
  ]);

  // Also verify chunk.default entrypoint resolution + cleanup on boot error
  const defaultCalls = [];
  const defHandle = await mountSpurGfx(
    root,
    { width: 120, height: 80 },
    {
      chunk: {
        default: (_el, _props, ctx) => {
          defaultCalls.push(ctx.canvas);
          return () => defaultCalls.push("cleaned");
        },
      },
    },
  );
  assert.equal(defaultCalls.length, 1);
  assert.equal(defaultCalls[0], defHandle.canvas);
  defHandle.unmount();
  assert.equal(defaultCalls[1], "cleaned");
  assert.equal(root.children.length, 0);
});

let failed = 0;
for (const { name, fn } of cases) {
  try {
    await fn();
    console.log(`ok - ${name}`);
  } catch (err) {
    failed += 1;
    console.log(`not ok - ${name}\n  ${err?.stack ?? err}`);
  }
}
console.log(`\n${cases.length - failed}/${cases.length} passed`);
if (failed) process.exitCode = 1;
