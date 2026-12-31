// Opt-in zero-dependency ES2022 browser host runtime for Spur WASM modules.
// Kept outside stdlib/ so stdlib stays 100% pure Spur with zero browser FFI.

import { bindSpurInput } from "./input.mjs";
import { createBandRenderer, createRgbaRenderer } from "./render.mjs";

export { KEY_ACTION, KEY_DOWN, KEY_LEFT, KEY_RIGHT, KEY_UP } from "./input.mjs";
export { createSalAudio, createSpurAudio } from "./audio.mjs";

async function loadSpurWasm({ wasmUrl, wasmBytes, wasmImports = {}, instance, exports }) {
  if (exports) return exports;
  if (instance) return instance.exports;
  if (wasmBytes) {
    const res = await WebAssembly.instantiate(wasmBytes, wasmImports);
    return (res.instance ?? res).exports;
  }
  if (!wasmUrl) throw new Error("mountSpurCanvas requires wasmUrl, wasmBytes, instance, or exports");
  const resp = await fetch(wasmUrl);
  if (!resp.ok) throw new Error(`Failed to fetch Spur WASM (${resp.status}): ${wasmUrl}`);
  if (typeof WebAssembly.instantiateStreaming === "function") {
    try { return (await WebAssembly.instantiateStreaming(resp.clone(), wasmImports)).instance.exports; }
    catch { /* Fallback when server omits application/wasm MIME type. */ }
  }
  return (await WebAssembly.instantiate(await resp.arrayBuffer(), wasmImports)).instance.exports;
}

function buildStepInvoker(spur, stepFn) {
  if (!stepFn) return null;
  if (typeof stepFn === "function") return (statePtr, input, dtMs) => stepFn(spur, statePtr, input, dtMs);
  const fn = spur[stepFn];
  if (typeof fn !== "function") throw new Error(`Spur export not found for stepFn: ${stepFn}`);
  return (statePtr, i, dtMs) =>
    statePtr === undefined
      ? fn(i.pointerX, i.pointerY, i.pointerDown, i.keysMask, i.action, dtMs)
      : fn(statePtr, i.pointerX, i.pointerY, i.pointerDown, i.keysMask, i.action, dtMs);
}

export async function mountSpurCanvas(options = {}) {
  const canvas = typeof options.canvas === "string" ? document.querySelector(options.canvas) : options.canvas;
  if (!canvas || typeof canvas.getContext !== "function") {
    throw new Error("mountSpurCanvas requires a valid <canvas> element or selector");
  }
  const width = options.width ?? canvas.width;
  const height = options.height ?? canvas.height;
  if (!(Number.isInteger(width) && width > 0 && Number.isInteger(height) && height > 0)) {
    throw new Error("mountSpurCanvas requires positive integer width and height");
  }
  const fixedHz = options.fixedHz ?? 60;
  if (!(Number.isFinite(fixedHz) && fixedHz > 0)) throw new Error("mountSpurCanvas requires finite positive fixedHz");
  canvas.width = width;
  canvas.height = height;
  if (options.touchAction !== false && canvas.style) canvas.style.touchAction = "none";

  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw new Error("Unable to acquire 2D canvas context");

  const spur = await loadSpurWasm(options);
  let statePtr;
  if (typeof options.initFn === "function") statePtr = options.initFn(spur, { width, height });
  else if (typeof options.initFn === "string") {
    if (typeof spur[options.initFn] !== "function") throw new Error(`Missing Spur initFn: ${options.initFn}`);
    statePtr = spur[options.initFn](width, height);
  }

  const renderFrame = options.renderRgbaFn
    ? createRgbaRenderer({ ...options, ctx, width, height, spur })
    : options.renderBandFn
      ? createBandRenderer({ ...options, ctx, width, height, spur })
      : null;
  if (!renderFrame) throw new Error("mountSpurCanvas requires renderRgbaFn or renderBandFn + paletteFn");

  const invokeStep = buildStepInvoker(spur, options.stepFn);
  const { input, detach } = bindSpurInput({
    canvas, width, height,
    preventKeyScroll: options.preventKeyScroll ?? true,
    onUserGesture: options.onUserGesture,
  });

  const fixedStepMs = 1000 / fixedHz;
  const maxDtMs = options.maxDtMs ?? 100;
  const maxSubSteps = options.maxSubSteps ?? 4;
  let accumulator = 0, lastNow = performance.now(), fps = fixedHz, frame = 0, stopped = false, rafId = 0;

  const tick = (now) => {
    if (stopped) return;
    const rawDt = Math.max(0, now - lastNow);
    lastNow = now;
    if (rawDt > 0) fps = fps * 0.9 + (1000 / rawDt) * 0.1;

    const workStart = performance.now();
    if (invokeStep) {
      accumulator += Math.min(rawDt, maxDtMs);
      for (let steps = 0; accumulator >= fixedStepMs && steps < maxSubSteps; steps += 1) {
        invokeStep(statePtr, input, fixedStepMs);
        input.action = 0;
        accumulator -= fixedStepMs;
        if (steps + 1 === maxSubSteps && accumulator > fixedStepMs) accumulator = 0;
      }
    }
    renderFrame(statePtr);
    const frameMs = performance.now() - workStart;
    frame += 1;
    options.onFrame?.({ fps, frameMs, spur, sal: spur, statePtr, input, frame });
    if (!invokeStep) input.action = 0;
    if (!stopped) rafId = requestAnimationFrame(tick);
  };

  rafId = requestAnimationFrame(tick);
  return {
    stop: () => { if (!stopped) { stopped = true; cancelAnimationFrame(rafId); detach(); } },
    spur, sal: spur, statePtr, canvas, ctx,
    getInput: () => ({ ...input }),
    triggerAction: (code = 1) => { input.action |= code; },
  };
}

export { mountSpurCanvas as mountSalCanvas };
