// `spur-gfx` built-in island bridge for spur-ui-web (WebGPU / WebGL2 runtime). Zero deps, ES2022.
// Supports both `spur-gfx/packages/spur-web`'s `bootSpurWebApp(wasm, { canvas, ... })` and custom
// mount entrypoints (`chunk.mount` / `chunk.default`), preserving the canvas/GPU context on updates.

const CTX_KEYS = new Set(["island", "chunk", "id", "value", "module", "exports", "loader", "env", "doc", "bootApp"]);

function parseJsonObject(raw) {
  if (typeof raw !== "string" || !raw.trim().startsWith("{")) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function readProps(src, el, isCtx = false) {
  const fromAttr = parseJsonObject(el?.getAttribute?.("data-spur-props")) ??
    parseJsonObject(el?.getAttribute?.("data-sal-props"));
  if (typeof src === "string") return { ...(fromAttr ?? {}), ...(parseJsonObject(src) ?? {}) };
  if (!src || typeof src !== "object" || Array.isArray(src)) return { ...(fromAttr ?? {}) };

  const fromChunk = parseJsonObject(src.chunk);
  const fromValue = parseJsonObject(src.value);
  if (fromChunk || fromValue) return { ...(fromAttr ?? {}), ...(fromChunk ?? {}), ...(fromValue ?? {}) };

  // Plain props object (direct call `mountSpurGfx(el, props, ctx)` or `handle.update(nextProps)`).
  const out = { ...(fromAttr ?? {}) };
  for (const [k, v] of Object.entries(src)) {
    if (isCtx && CTX_KEYS.has(k)) continue;
    if (v !== undefined) out[k] = v;
  }
  return out;
}

function pickDim(propVal, elVal, fallback) {
  const p = Number(propVal);
  if (Number.isFinite(p) && p > 0) return p;
  const e = Number(elVal);
  if (Number.isFinite(e) && e > 0) return e;
  return fallback;
}

function resolveDpr(props, options, env) {
  const raw = Number(props.dpr ?? options.dpr ?? env.devicePixelRatio ?? 1);
  if (!Number.isFinite(raw) || raw <= 0) return 1;
  const maxDpr = Number(options.maxDpr);
  return Number.isFinite(maxDpr) && maxDpr > 0 ? Math.min(maxDpr, raw) : raw;
}

function applyCanvasSize(canvas, el, props, options, env) {
  const dpr = resolveDpr(props, options, env);
  const cssWidth = pickDim(props.width, el?.clientWidth, env.innerWidth || 300);
  const cssHeight = pickDim(props.height, el?.clientHeight, env.innerHeight || 150);
  const pixelWidth = Math.max(1, Math.round(cssWidth * dpr));
  const pixelHeight = Math.max(1, Math.round(cssHeight * dpr));
  if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
  if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
  canvas.style?.setProperty?.("width", `${cssWidth}px`);
  canvas.style?.setProperty?.("height", `${cssHeight}px`);
  return { cssWidth, cssHeight, pixelWidth, pixelHeight, dpr };
}

function removeNode(node) {
  if (!node) return;
  if (typeof node.remove === "function") node.remove();
  else if (node.parentNode && typeof node.parentNode.removeChild === "function") node.parentNode.removeChild(node);
}

function resolveEntrypoint(options, ctx) {
  if (typeof options.bootApp === "function") return { kind: "boot", fn: options.bootApp };
  if (typeof options.mount === "function") return { kind: "mount", fn: options.mount };
  if (typeof ctx?.bootApp === "function") return { kind: "boot", fn: ctx.bootApp };

  const chunkObj = ctx?.chunk && typeof ctx.chunk === "object" ? ctx.chunk : null;
  const modObj = ctx?.module && typeof ctx.module === "object" ? ctx.module : null;

  for (const mod of [chunkObj, modObj]) {
    if (!mod) continue;
    if (typeof mod.bootSpurWebApp === "function") return { kind: "boot", fn: mod.bootSpurWebApp };
    if (typeof mod.runSpurApp === "function") return { kind: "boot", fn: mod.runSpurApp };
    if (typeof mod.mount === "function") return { kind: "mount", fn: mod.mount };
    if (typeof mod.default === "function") return { kind: "mount", fn: mod.default };
  }
  return null;
}

/**
 * Factory for a configurable `"spur-gfx"` island mounter.
 * `options`: `{ bootApp?, mount?, wasm?, bootOptions?, env?, doc?, dpr?, maxDpr?, autoRun? }`.
 */
export function createSpurGfxIsland(options = {}) {
  return async function mountSpurGfxIsland(el, propsOrCtx = {}, maybeCtx = undefined) {
    const hasExplicitCtx = maybeCtx !== undefined;
    const ctx = (hasExplicitCtx ? maybeCtx : propsOrCtx) ?? {};
    const env = {
      devicePixelRatio: globalThis.devicePixelRatio ?? 1,
      innerWidth: globalThis.innerWidth ?? 300,
      innerHeight: globalThis.innerHeight ?? 150,
      ...(options.env ?? {}),
      ...(ctx.env ?? {}),
    };
    const doc = el?.ownerDocument ?? options.doc ?? ctx.doc ?? globalThis.document;
    let currentProps = readProps(propsOrCtx, el, !hasExplicitCtx);

    const canvas = doc.createElement("canvas");
    canvas.setAttribute?.("class", "spur-gpu-canvas");
    canvas.className = "spur-gpu-canvas";
    let size = applyCanvasSize(canvas, el, currentProps, options, env);
    el.appendChild(canvas);
    el.classList?.add?.("spur-gpu-stage");

    const entry = resolveEntrypoint(options, ctx);
    let instance = null;
    try {
      if (entry?.kind === "boot") {
        const wasm = currentProps.wasm ?? currentProps.wasmUrl ?? options.wasm ?? ctx.wasm ?? ctx.exports ?? null;
        instance = await entry.fn(wasm, {
          ...(options.bootOptions ?? {}),
          ...currentProps,
          canvas,
          el,
          width: size.cssWidth,
          height: size.cssHeight,
          pixelWidth: size.pixelWidth,
          pixelHeight: size.pixelHeight,
          dpr: size.dpr,
          props: currentProps,
          ctx,
        });
        if (options.autoRun === true && typeof instance?.run === "function") await instance.run();
      } else if (entry?.kind === "mount") {
        instance = await entry.fn(el, currentProps, {
          ...ctx,
          canvas,
          width: size.cssWidth,
          height: size.cssHeight,
          pixelWidth: size.pixelWidth,
          pixelHeight: size.pixelHeight,
          dpr: size.dpr,
        });
      }
    } catch (err) {
      removeNode(canvas);
      el.classList?.remove?.("spur-gpu-stage");
      throw err;
    }

    let unmounted = false;

    return {
      canvas,
      get instance() { return instance; },
      get props() { return currentProps; },
      update(nextPropsOrNode) {
        if (unmounted) return;
        const nextParsed = readProps(nextPropsOrNode, el, false);
        const prevW = currentProps.width;
        const prevH = currentProps.height;
        const prevDpr = currentProps.dpr;
        currentProps = { ...currentProps, ...nextParsed };
        const sizeChanged =
          (nextParsed.width !== undefined && nextParsed.width !== prevW) ||
          (nextParsed.height !== undefined && nextParsed.height !== prevH) ||
          (nextParsed.dpr !== undefined && nextParsed.dpr !== prevDpr);
        if (sizeChanged) {
          size = applyCanvasSize(canvas, el, currentProps, options, env);
        }
        const meta = { canvas, width: size.cssWidth, height: size.cssHeight, dpr: size.dpr };
        if (typeof instance?.update === "function") return instance.update(nextParsed, meta);
        if (typeof instance?.onProps === "function") return instance.onProps(nextParsed, meta);
      },
      unmount() {
        if (unmounted) return;
        unmounted = true;
        try {
          if (typeof instance === "function") instance();
          else if (typeof instance?.destroy === "function") instance.destroy();
          else if (typeof instance?.dispose === "function") instance.dispose();
          else if (typeof instance?.unmount === "function") instance.unmount();
          else if (typeof instance?.stop === "function") instance.stop();
        } finally {
          instance = null;
          removeNode(canvas);
          el.classList?.remove?.("spur-gpu-stage");
        }
      },
    };
  };
}

/** Default `"spur-gfx"` island mounter. Accepts `(el, props, ctx)` or registry `(el, ctx)`. */
export const mountSpurGfx = createSpurGfxIsland();
