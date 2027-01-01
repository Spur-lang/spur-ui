// Boot helpers for `app.mjs`: document-relative URL resolution, Spur bridge loading, chunk
// loader / island registry selection. Zero dependencies, strict ES2022.

import { createChunkLoader, createIslandRegistry } from "./islands.mjs";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();
const SPUR_STRINGS_WRAPPED = Symbol("spurStringsWrapped");

/** The document base (`doc.baseURI`, else `win.location.href`) when it is a valid absolute URL. */
export function baseHref(doc, win) {
  for (const candidate of [doc?.baseURI, win?.location?.href]) {
    if (typeof candidate !== "string" || candidate === "") continue;
    try { return new URL(candidate).href; } catch { /* not absolute: try the next one */ }
  }
  return null;
}

/** Resolve `url` against the document base (not against this module's own URL). */
export function resolveAgainst(url, base) {
  if (base === null) return url;
  try { return new URL(url, base).href; } catch { return url; }
}

/** Find exact `name` or a unique Spur-namespaced `<ns>::<name>` function export. */
function findExport(raw, name) {
  if (!raw || typeof raw !== "object") return null;
  if (typeof raw[name] === "function") return raw[name];
  const suffix = `::${name}`;
  const hits = Object.keys(raw).filter((k) => k.endsWith(suffix) && typeof raw[k] === "function");
  if (hits.length > 1) throw new Error(`Ambiguous Spur app exports for ${name}: ${hits.join(", ")}`);
  return hits.length === 1 ? raw[hits[0]] : null;
}

function findAppFns(bag) {
  const init = findExport(bag, "spurAppInit") ?? findExport(bag, "salAppInit");
  const event = findExport(bag, "spurAppEvent") ?? findExport(bag, "salAppEvent");
  const initBin = findExport(bag, "spurAppInitBin");
  const eventBin = findExport(bag, "spurAppEventBin");
  return { init, event, initBin, eventBin };
}

/**
 * Detect Spur's WASM heap-block ABI (`memory` + `spur_allocate` + `spur_release`).
 * Spur WASM String & Bytes blocks lay out: +0 refcount, +4 size class, +8 managed map, +12 byte length, +16 raw payload.
 */
function findHeapAbi(raw) {
  const mem = raw?.memory ?? raw?.exports?.memory;
  const alloc = raw?.spur_allocate ?? raw?.exports?.spur_allocate;
  const release = raw?.spur_release ?? raw?.exports?.spur_release;
  if (mem?.buffer instanceof ArrayBuffer && typeof alloc === "function" && typeof release === "function") {
    return { mem, alloc, release };
  }
  return null;
}

function writeSpurString(abi, str) {
  const bytes = textEncoder.encode(String(str ?? ""));
  if (bytes.length === 0) return 0;
  const ptr = abi.alloc(bytes.length, 0, bytes.length);
  const addr = ptr >>> 0;
  const buf = abi.mem.buffer;
  if (addr === 0 || addr + 16 + bytes.length > buf.byteLength) {
    throw new Error(`spur-ui-web: spur_allocate returned invalid string block (${addr})`);
  }
  new Uint8Array(buf, addr + 16, bytes.length).set(bytes);
  return ptr;
}

function readSpurString(abi, ptr) {
  if (ptr === 0) return "";
  const addr = ptr >>> 0;
  const buf = abi.mem.buffer;
  if (addr + 16 > buf.byteLength) {
    throw new Error(`spur-ui-web: string handle out of bounds (${addr})`);
  }
  const len = new DataView(buf).getUint32(addr + 12, true);
  if (addr + 16 + len > buf.byteLength) {
    throw new Error(`spur-ui-web: string slice out of bounds (${addr} + ${len})`);
  }
  return textDecoder.decode(new Uint8Array(buf, addr + 16, len));
}

function readSpurBytes(abi, ptr) {
  if (ptr === 0) return new Uint8Array(0);
  const addr = ptr >>> 0;
  const buf = abi.mem.buffer;
  if (addr + 16 > buf.byteLength) {
    throw new Error(`spur-ui-web: bytes handle out of bounds (${addr})`);
  }
  const view = new DataView(buf);
  const managed = view.getUint32(addr + 8, true);
  const len = view.getUint32(addr + 12, true);
  if (len === 0) return new Uint8Array(0);
  if (managed !== 0) {
    if (addr + 20 > buf.byteLength) {
      throw new Error(`spur-ui-web: bytes header out of bounds (${addr})`);
    }
    const dataPtr = view.getUint32(addr + 16, true) >>> 0;
    if (dataPtr === 0 || dataPtr + 16 + len > buf.byteLength) {
      throw new Error(`spur-ui-web: bytes backing buffer out of bounds (${dataPtr} + ${len})`);
    }
    return new Uint8Array(buf, dataPtr + 16, len).slice();
  }
  if (addr + 16 + len > buf.byteLength) {
    throw new Error(`spur-ui-web: bytes slice out of bounds (${addr} + ${len})`);
  }
  return new Uint8Array(buf, addr + 16, len).slice();
}

function callWithSpurHeap(fn, abi, target, strArgs, readResult) {
  const ptrs = [];
  let resultPtr = 0;
  let threw = false;
  try {
    for (const s of strArgs) ptrs.push(writeSpurString(abi, s));
    const res = fn.apply(target, ptrs);
    if (typeof res === "number") {
      resultPtr = res;
      return readResult(abi, res);
    }
    return res;
  } catch (err) {
    threw = true;
    throw err;
  } finally {
    if (resultPtr !== 0) {
      try { abi.release(resultPtr); } catch (e) { if (!threw) throw e; }
    }
    for (let i = ptrs.length - 1; i >= 0; i -= 1) {
      if (ptrs[i] !== 0) {
        try { abi.release(ptrs[i]); } catch (e) { if (!threw) throw e; }
      }
    }
  }
}

function wrapStringFn(fn, abi, target) {
  const wrapped = fn.length >= 2
    ? (state, eventJson) => callWithSpurHeap(fn, abi, target, [state, eventJson], readSpurString)
    : (arg) => callWithSpurHeap(fn, abi, target, [arg], readSpurString);
  wrapped[SPUR_STRINGS_WRAPPED] = true;
  return wrapped;
}

function wrapBytesFn(fn, abi, target) {
  const wrapped = fn.length >= 2
    ? (state, eventJson) => callWithSpurHeap(fn, abi, target, [state, eventJson], readSpurBytes)
    : (arg) => callWithSpurHeap(fn, abi, target, [arg], readSpurBytes);
  wrapped[SPUR_STRINGS_WRAPPED] = true;
  return wrapped;
}

/**
 * Normalize a Spur export bag so namespaced `<ns>::spurAppInit`/`spurAppEvent` (plus optional
 * `spurAppInitBin`/`spurAppEventBin` and `salAppInit`/`salAppEvent` fallback) work transparently,
 * marshaling JS strings <-> Spur WASM heap-block handles (and Spur Bytes -> copied Uint8Array)
 * whenever the module exposes Spur's WASM heap ABI (`memory`, `spur_allocate`, `spur_release`).
 * `spur3`'s `instantiateSpur` puts wrapped JS functions at top level while `loaded.exports` holds
 * raw unwrapped WASM exports, so inspect top level first and fall back to `raw.exports` only when
 * top level does not contain them.
 */
export function resolveSpurApp(raw) {
  let source = raw;
  let { init, event, initBin, eventBin } = findAppFns(raw);
  const inner = raw?.exports && typeof raw.exports === "object" ? findAppFns(raw.exports) : null;
  if ((!init || !event) && inner?.init && inner?.event) {
    source = raw.exports;
    init = inner.init;
    event = inner.event;
  }
  let binTarget = raw;
  if ((!initBin || !eventBin) && inner?.initBin && inner?.eventBin) {
    binTarget = raw.exports;
    initBin = inner.initBin;
    eventBin = inner.eventBin;
    if (!init || !event) source = raw.exports;
  }
  const hasJson = Boolean(init && event);
  const hasBin = Boolean(initBin && eventBin);
  if (!hasJson && !hasBin) throw new Error("Spur app must export spurAppInit and spurAppEvent");

  const abi = findHeapAbi(raw) ?? findHeapAbi(source);
  if (abi) {
    if (hasJson) {
      if (!init[SPUR_STRINGS_WRAPPED]) init = wrapStringFn(init, abi, source);
      if (!event[SPUR_STRINGS_WRAPPED]) event = wrapStringFn(event, abi, source);
    }
    if (hasBin) {
      if (!initBin[SPUR_STRINGS_WRAPPED]) initBin = wrapBytesFn(initBin, abi, binTarget);
      if (!eventBin[SPUR_STRINGS_WRAPPED]) eventBin = wrapBytesFn(eventBin, abi, binTarget);
    }
  }

  const unchanged = (!hasJson || (source.spurAppInit === init && source.spurAppEvent === event))
    && (!hasBin || (source.spurAppInitBin === initBin && source.spurAppEventBin === eventBin
      && source.initBin === initBin && source.eventBin === eventBin));
  if (unchanged) return source;

  const extras = {};
  if (hasJson) {
    extras.spurAppInit = init;
    extras.spurAppEvent = event;
  }
  if (hasBin) {
    extras.spurAppInitBin = initBin;
    extras.spurAppEventBin = eventBin;
    extras.initBin = initBin;
    extras.eventBin = eventBin;
  }
  return Object.assign(Object.create(null), source, extras);
}

/** Build the standard Spur WASM import object (`env.print_text`, `env.print_int`, plus caller `wasmImports`). */
function createSpurHostImports(getExports, wasmImports) {
  const hasObj = wasmImports !== null && typeof wasmImports === "object";
  const hasNestedEnv = hasObj && Object.hasOwn(wasmImports, "env");
  const envExtras = hasObj ? (hasNestedEnv ? (wasmImports.env ?? {}) : wasmImports) : {};
  const env = {
    print_text: (start, size) => {
      const mem = getExports()?.memory;
      if (mem?.buffer) console.log(textDecoder.decode(new Uint8Array(mem.buffer, start, size)));
    },
    print_int: (value) => console.log(String(value)),
    ...envExtras,
  };
  return hasNestedEnv ? { ...wasmImports, env } : { env };
}

/**
 * Attempt streaming compilation + instantiation (`WebAssembly.instantiateStreaming`) while the
 * response body downloads, returning raw exports when Spur app entrypoints are present or `null`
 * to fall back to `arrayBuffer()` + bridge / `WebAssembly.instantiate`.
 */
async function tryInstantiateStreaming(resp, wasmImports, instantiateImpl) {
  if (typeof instantiateImpl?.instantiateStreaming !== "function" || typeof resp?.clone !== "function") {
    return null;
  }
  let raw = null;
  const importObject = createSpurHostImports(() => raw, wasmImports);
  try {
    const res = await instantiateImpl.instantiateStreaming(resp.clone(), importObject);
    const exports = res?.instance?.exports ?? res?.exports ?? null;
    if (!exports) return null;
    raw = exports;
    const top = findAppFns(exports);
    if (!top.init && !top.event && !top.initBin && !top.eventBin) return null;
    try { resp.body?.cancel?.()?.catch?.(() => {}); } catch { /* ignore body cancel errors */ }
    return exports;
  } catch {
    return null;
  }
}

/**
 * Fetch + instantiate the Spur app. Prefers `WebAssembly.instantiateStreaming` so `app.<h>.wasm`
 * compiles while downloading, with automatic fallback to `resp.arrayBuffer()` + the generated
 * `.wasm.mjs` bridge (`instantiateSpur` / `instantiateSal`) or `WebAssembly.instantiate` when
 * streaming is unavailable, the MIME type is not `application/wasm`, or the module requires extra
 * bridge host imports. Relative `wasmUrl` / `bridgeUrl` resolve against the page.
 */
export async function loadSpur({
  wasmUrl,
  bridgeUrl,
  fetchImpl,
  importImpl,
  wasmImports,
  base,
  instantiateImpl = globalThis.WebAssembly,
  streaming = true,
}) {
  if (typeof wasmUrl !== "string" || wasmUrl === "") throw new Error("mountSpurApp requires spur or wasmUrl");
  const wasm = resolveAgainst(wasmUrl, base);
  const hasBridge = bridgeUrl !== null && bridgeUrl !== false && bridgeUrl !== "";
  const resp = await fetchImpl(wasm, { credentials: "same-origin" });
  if (!resp || !resp.ok) throw new Error(`Failed to fetch Spur WASM (${resp?.status ?? 0}): ${wasm}`);

  if (streaming !== false) {
    const streamed = await tryInstantiateStreaming(resp, wasmImports, instantiateImpl);
    if (streamed !== null) return streamed;
  }

  if (!hasBridge) {
    let raw = null;
    const importObject = createSpurHostImports(() => raw, wasmImports);
    const res = await instantiateImpl.instantiate(await resp.arrayBuffer(), importObject);
    const exports = res?.instance?.exports ?? res?.exports ?? res;
    raw = exports;
    return exports;
  }

  const bridge = resolveAgainst(bridgeUrl ?? `${wasmUrl}.mjs`, base);
  const [mod, buf] = await Promise.all([importImpl(bridge), resp.arrayBuffer()]);
  const instantiate = mod?.instantiateSpur ?? mod?.instantiateSal;
  if (typeof instantiate !== "function") throw new Error(`${bridge} does not export instantiateSpur or instantiateSal`);
  const loaded = await instantiate(new Uint8Array(buf), wasmImports);
  const top = findAppFns(loaded);
  if (top.init || top.event || top.initBin || top.eventBin) return loaded;
  return loaded?.exports ?? loaded;
}

/** `options.chunks` is a loader (has `loadWasmChunk`) or a `{ name: { wasm, bridge } }` map. */
export function chunkLoaderFor(options, fetchImpl, importImpl, base) {
  const given = options.chunks;
  if (given && typeof given.loadWasmChunk === "function") return given;
  return createChunkLoader({
    fetchImpl, importImpl, baseHref: base ?? undefined,
    chunks: given && typeof given === "object" ? given : null, manifestUrl: options.manifestUrl,
  });
}

export function asRegistry(islands, chunks, onError) {
  if (islands && typeof islands.mount === "function" && typeof islands.register === "function") return islands;
  return createIslandRegistry(islands ?? {}, { chunkLoader: chunks, onError });
}

export function locationPath(win) {
  try { return `${win.location.pathname}${win.location.search}`; } catch { return "/"; }
}

export { loadSpur as loadSal, resolveSpurApp as resolveSalApp };
