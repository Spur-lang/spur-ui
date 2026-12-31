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
  return { init, event };
}

/**
 * Detect Spur's WASM heap-block string ABI (`memory` + `spur_allocate` + `spur_release`).
 * Spur WASM blocks lay out: +0 refcount, +4 size class, +8 managed map, +12 byte length, +16 UTF-8 payload.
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

function callWithSpurStrings(fn, abi, target, strArgs) {
  const ptrs = [];
  let resultPtr = 0;
  let threw = false;
  try {
    for (const s of strArgs) ptrs.push(writeSpurString(abi, s));
    const res = fn.apply(target, ptrs);
    if (typeof res === "number") {
      resultPtr = res;
      return readSpurString(abi, res);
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
    ? (state, eventJson) => callWithSpurStrings(fn, abi, target, [state, eventJson])
    : (arg) => callWithSpurStrings(fn, abi, target, [arg]);
  wrapped[SPUR_STRINGS_WRAPPED] = true;
  return wrapped;
}

/**
 * Normalize a Spur export bag so namespaced `<ns>::spurAppInit`/`spurAppEvent` (and `salAppInit`/
 * `salAppEvent` fallback) work transparently, marshaling JS strings <-> Spur WASM heap-block
 * handles whenever the module exposes Spur's WASM heap ABI (`memory`, `spur_allocate`,
 * `spur_release`). `spur3`'s `instantiateSpur` puts wrapped JS functions at top level while
 * `loaded.exports` holds raw unwrapped WASM exports, so inspect top level first and fall back to
 * `raw.exports` only when top level does not contain them.
 */
export function resolveSpurApp(raw) {
  let source = raw;
  let { init, event } = findAppFns(raw);
  if ((!init || !event) && raw?.exports && typeof raw.exports === "object") {
    const inner = findAppFns(raw.exports);
    if (inner.init && inner.event) {
      source = raw.exports;
      init = inner.init;
      event = inner.event;
    }
  }
  if (!init || !event) throw new Error("Spur app must export spurAppInit and spurAppEvent");
  const abi = findHeapAbi(raw) ?? findHeapAbi(source);
  if (abi) {
    if (!init[SPUR_STRINGS_WRAPPED]) init = wrapStringFn(init, abi, source);
    if (!event[SPUR_STRINGS_WRAPPED]) event = wrapStringFn(event, abi, source);
  }
  if (source.spurAppInit === init && source.spurAppEvent === event) return source;
  return Object.assign(Object.create(null), source, { spurAppInit: init, spurAppEvent: event });
}

/**
 * Fetch + instantiate the Spur app through its generated `.wasm.mjs` bridge. Relative `wasmUrl` /
 * `bridgeUrl` resolve against the page, so `./app.wasm.mjs` never becomes `/spur-ui-web/app.wasm.mjs`.
 * Supports `instantiateSpur` (primary) and `instantiateSal` (fallback), preserving top-level
 * wrapped functions over raw `loaded.exports`.
 */
export async function loadSpur({ wasmUrl, bridgeUrl, fetchImpl, importImpl, wasmImports, base }) {
  if (typeof wasmUrl !== "string" || wasmUrl === "") throw new Error("mountSpurApp requires spur or wasmUrl");
  const wasm = resolveAgainst(wasmUrl, base);
  const bridge = resolveAgainst(bridgeUrl ?? `${wasmUrl}.mjs`, base);
  const [mod, resp] = await Promise.all([importImpl(bridge), fetchImpl(wasm, { credentials: "same-origin" })]);
  if (!resp || !resp.ok) throw new Error(`Failed to fetch Spur WASM (${resp?.status ?? 0}): ${wasm}`);
  const instantiate = mod?.instantiateSpur ?? mod?.instantiateSal;
  if (typeof instantiate !== "function") throw new Error(`${bridge} does not export instantiateSpur or instantiateSal`);
  const loaded = await instantiate(new Uint8Array(await resp.arrayBuffer()), wasmImports);
  const top = findAppFns(loaded);
  if (top.init || top.event) return loaded;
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
