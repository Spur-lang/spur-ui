# `packages/spur-ui-web`

Opt-in, zero-dependency ES2022 browser host runtime and pure Spur interop types for running Spur WASM modules over the `spur-ui/v1` SPA/DOM/CSS/Commands/Islands/GPU contract, HTML `<canvas>`, and WebAudio.

## Why `packages/spur-ui-web/` lives outside `stdlib/`

`stdlib/` stays **100% pure Spur** with zero browser DOM, Canvas, or WebAudio FFI so standard library modules remain portable across native, embedded, PLC, server, and WASM targets. Browser integration is an opt-in host adapter that consumes linear memory and pure exported functions from any Spur WASM module.

## Contents

- [`types.spur`](./types.spur): Pure Spur (`namespace spur.ui.web`, zero effects) interop records (`WebInput`, `WebAudioTrigger`) and key bitmask constants/helpers (`keyLeftPressed`, `keyRightPressed`, `keyUpPressed`, `keyDownPressed`, `keyActionPressed`).
- [`spur_web.mjs`](./spur_web.mjs): Zero-dependency ES2022 browser runtime exporting `mountSpurCanvas` (aliased as `mountSalCanvas`), `createSpurAudio` (aliased as `createSalAudio`), and `KEY_*` bitmask constants (with modular internals in `render.mjs`, `input.mjs`, and `audio.mjs`).
- [`apollo.css`](./apollo.css) stylesheet suite: Apollo design tokens (`--spur-*`) and `spur-ui/v1` base layout styles (`apollo.css`, `apollo_theme.css`, `apollo_layout.css`, `apollo_controls.css`, `apollo_utils.css`, `apollo_responsive.css`), semantic form/dialog controls (`apollo_forms.css`), and full-bleed GPU island framing (`apollo_gpu.css`).

## Quick Start (~15 lines)

### 1. Build your Spur module to WebAssembly

```bash
spur check app.spur
spur build --target wasm app.spur -o app.wasm
```

### 2. Mount on `<canvas>` + WebAudio in the browser

```html
<canvas id="screen" width="320" height="240"></canvas>
<script type="module">
  import { mountSpurCanvas, createSpurAudio } from "./packages/spur-ui-web/spur_web.mjs";

  const audio = createSpurAudio({ sampleRate: 44100 });
  const app = await mountSpurCanvas({
    canvas: "#screen",
    wasmUrl: "./app.wasm",
    fixedHz: 60,
    initFn: "init",
    stepFn: "step",
    renderRgbaFn: "renderRgba", // Direct Uint8ClampedArray view of spur.memory
    onUserGesture: () => audio.unlock(),
    onFrame: ({ fps, frameMs, spur, statePtr }) => {
      const dur = spur.pollAudioDurationMs?.(statePtr) ?? 0;
      if (dur > 0) {
        audio.playTrigger(
          { patch: spur.pollAudioPatch(statePtr), freqHz: spur.pollAudioFreqHz(statePtr), gainQ10: 768, durationMs: dur },
          spur.renderAudioSample,
        );
      }
    },
  });
</script>
```

### Palette-Indexed Band Streaming Mode

For memory-constrained or retro palette engines, pass `renderBandFn` + `paletteFn` instead of `renderRgbaFn`:

```js
const app = await mountSpurCanvas({
  canvas: "#screen",
  wasmUrl: "./app.wasm",
  width: 320,
  height: 200,
  bandHeight: 20,
  paletteFormat: "rgb24", // "rgb24" (0xRRGGBB), "rgba32", or "abgr32"
  paletteFn: "paletteColor",
  renderBandFn: "renderBand", // returns byte ptr to width * rows palette indices
  stepFn: "step",
});
```

## API Overview

### `mountSpurCanvas(options)`

| Option | Description |
| --- | --- |
| `canvas` | `<canvas>` element or CSS selector string |
| `wasmUrl` / `wasmBytes` / `instance` / `exports` | WASM module source |
| `wasmImports` | Optional custom WebAssembly imports object merged during instantiation |
| `width`, `height` | Logical framebuffer size (positive integers; defaults to canvas attributes) |
| `fixedHz`, `maxDtMs`, `maxSubSteps` | Fixed-timestep RAF accumulator settings (default `60`, `100`, `4`) |
| `initFn`, `stepFn` | Export name or JS callback `(spur, ...)` |
| `renderRgbaFn` (+ optional `rgbaPtr`) | Direct RGBA framebuffer mode via `Uint8ClampedArray` over `spur.memory` |
| `renderBandFn`, `paletteFn`, `bandHeight`, `paletteSize`, `paletteFormat`, `dynamicPalette` | Palette-indexed band streaming mode |
| `touchAction`, `preventKeyScroll` | Input ergonomics: CSS `touch-action` override on the canvas and whether arrow/space keys suppress page scrolling |
| `onFrame` | Optional `({ fps, frameMs, spur, statePtr, input, frame }) => void` |
| `onUserGesture` | Optional callback invoked on pointer/touch/key gestures (ideal for `audio.unlock()`) |

Returns `{ stop, spur, sal, statePtr, canvas, ctx, getInput, triggerAction }`. Global `window` pointer, multi-touch (`touch.identifier`), and keyboard listeners are automatically cleaned up by `stop()`.

### `createSpurAudio({ sampleRate = 44100, renderSampleFn, spur, pcmFormat = "i16", maxGain = 0.85, autoUnlock = true })`

- Configures `navigator.audioSession.type = "playback"` and primes a 1-sample silent buffer for reliable iOS Safari unlock.
- `autoUnlock = true` registers passive `pointerdown`, `touchstart`, and `keydown` listeners on `window` to unlock on the first user gesture (pass `autoUnlock: false` to unlock manually).
- `playTrigger({ patch, freqHz, gainQ10, durationMs }, customRenderFn?)`: synthesizes mono PCM samples directly from any Spur DSP function `fn(sampleIdx, sampleRate, patch, freqHz, gainQ10)` and plays them (sanitizing non-finite values and clamping to `[-1, 1]`).
- `playBuffer(bytePtr, sampleCount, { pcmFormat, memory })`: plays a validated, clamped pre-rendered PCM buffer directly from WASM linear memory.
- `unlock()`, `setMuted(bool)`, `isUnlocked()`, `getContext()`, `close()`.

## SPA runtime (`spur-ui/v1`): commands, lazy chunks & `mountSpurApp`

- [`app.mjs`](./app.mjs): `mountSpurApp({ root, spur | sal | wasmUrl, bridgeUrl, initialPath, islands, router, chunks, manifestUrl, cmdOptions, win, doc })` (aliased as `mountSalApp`) adds `spur-root` to `root`, instantiates the generated `<app>.wasm.mjs` bridge (`instantiateSpur`, falling back to `instantiateSal`; relative `wasmUrl` / `bridgeUrl` resolve against `document.baseURI`) unless `spur`/`sal` is passed, inspects top-level wrapped functions first (falling back to `.exports` only when absent), calls `spurAppInit(path)` (or `salAppInit`), patches the DOM with `patchTree` (`./dom.mjs`), binds delegated events + the SPA router (`./router.mjs`), runs each frame's `AppCmd`s, and feeds replies back through `spurAppEvent(JSON.stringify(ev))`. Pure-functional apps export a 2-arg `spurAppEvent(state, eventJson)` instead: the runtime keeps the last string `frame.state` (initially `""`) and passes it back with every event (1-arg apps are detected via `spurAppEvent.length` and keep working). Returns `{ dispatch, navigate, destroy, islands, chunks, spur, sal, tree, trapped, appState }`; a `WebAssembly.RuntimeError` trap stops the app (`trapped === true`).
- [`cmds.mjs`](./cmds.mjs): `createCommandRunner({ root, win, doc, storage, idb, fetchImpl, router, chunkLoader, clipboard, allowExternalFetch = false, allowedOrigins = [], kvPrefix = "spur:", dbName = "spur_app_db", maxResponseBytes, timeoutMs, dispatch, isLive, WebSocketImpl, EventSourceImpl, setTimeoutImpl, clearTimeoutImpl, filePicker, blobDownloader })` returns `{ run(cmd) -> Promise<SpurEvent | null>, dispose() }`; timers, shortcuts and sockets push later events through `dispatch` while `isLive()`.
- [`islands.mjs`](./islands.mjs) (loader in [`chunks.mjs`](./chunks.mjs), re-exported): `createChunkLoader({ fetchImpl, instantiateImpl, importImpl, chunks, manifestUrl })` (`loadWasmChunk`, `loadModuleChunk`, `loadChunk`, `prefetchChunk`, `evictChunk`) and `createIslandRegistry(handlers, { chunkLoader })` (`register`, `mount`, `update`, `unmount`, `unmountAll`).
- Internals stay in small focused modules: [`app_loop.mjs`](./app_loop.mjs) (event queue, `parseFrame`, `normalizeEvent`), [`app_boot.mjs`](./app_boot.mjs), [`cmds_util.mjs`](./cmds_util.mjs), [`cmds_store.mjs`](./cmds_store.mjs) (kv + cookies), [`cmds_idb.mjs`](./cmds_idb.mjs), [`cmds_http.mjs`](./cmds_http.mjs), [`cmds_ux.mjs`](./cmds_ux.mjs), [`cmds_shortcuts.mjs`](./cmds_shortcuts.mjs), [`cmds_realtime.mjs`](./cmds_realtime.mjs), [`cmds_files.mjs`](./cmds_files.mjs) (`pick_file` + `download_blob`), plus the [`apollo.css`](./apollo.css) / [`apollo_forms.css`](./apollo_forms.css) / [`apollo_gpu.css`](./apollo_gpu.css) stylesheet suite.

```js
import { mountSpurApp } from "./packages/spur-ui-web/app.mjs";
const app = await mountSpurApp({ root: "#app", wasmUrl: "./app.wasm", islands: { play: (el, { exports }) => startGame(el, exports) } });
```

### Event loop guarantees

All host events (delegated DOM events, `route`, async command replies) go through one FIFO queue drained by a single pump, so WASM is never re-entered while `spurAppInit` / `spurAppEvent` is on the stack; storms beyond 256 events per pump yield to the browser, and while 512 events are queued new ones are dropped (`dispatch` returns `false`, `onError` fires once per burst) so a runaway socket cannot exhaust memory. Unknown event kinds are dropped (the Spur decoder fails closed on them), frames must be `v === 1`, an empty-string frame means "no change", and at most 64 commands run per frame (overflow commands that expect a reply get `ok: false, status: 429`). Nothing runs after `destroy()`.

### `AppCmd` -> `SpurEvent` replies

| Command | Reply `kind` | Behaviour |
| --- | --- | --- |
| `kv_get` / `kv_set` / `kv_del` | `kv` | `localStorage` keys prefixed with `kvPrefix` (`"spur:"`); missing key, quota or private-mode `SecurityError` -> `ok: false` |
| `db_get` / `db_put` / `db_del` / `db_list` | `db` | Lazy IndexedDB open (`"spur_app_db"`), stores created on demand (serialized version bumps), names `[A-Za-z0-9_-]{1,64}`; `db_list` value is a JSON array of keys; no IndexedDB -> `ok: false` |
| `http_fetch` | `http` | `GET`/`POST`/`PUT`/`DELETE` only; same-origin by default (`allowExternalFetch` / `allowedOrigins` widen it); `javascript:`/`file:`/`data:`, credentials-in-URL are rejected; redirects are never followed (`ok: false`) unless `allowExternalFetch`, and then off-origin final URLs are still rejected; `status` is the HTTP status; responses over `maxResponseBytes` (4 MiB) or `timeoutMs` (15 s) -> `ok: false` |
| `cookie_get` / `cookie_set` | `cookie` | RFC 6265 token names only, URL-encoded values, always `Path=/; SameSite=Lax` (+ `Secure` on `https:`), `maxAge`: omitted or negative = session cookie, `0` deletes, `N > 0` capped at 400 days; a write the browser silently drops replies `ok: false` |
| `clipboard_copy` | `clipboard` | `navigator.clipboard.writeText` |
| `pick_file` | `file` | Opens `<input type="file">` (respecting `accept`), reads UTF-8 text bounded by `MAX_FILE_BYTES` (4 MiB), fails closed if unsupported/cancelled/oversized; supports mock `filePicker` option |
| `download_blob` | `file` | Sanitizes `filename` (rejects `/`, `\`, `..`, control chars, empty), creates `Blob` + `URL.createObjectURL` + temporary `<a download>` click + `URL.revokeObjectURL`; supports mock `blobDownloader` option |
| `navigate`, `title`, `prefetch_chunk` | none | Router `navigate` (internal `/` paths only), `document.title`, `chunkLoader.prefetchChunk` |
| `set_theme` | none | `value` `dark` / `light` / `system` (`prefers-color-scheme`) -> `data-spur-theme` on `<html>` and `root` |
| `set_timeout` / `cancel_timer` | `timer` | `ms` clamped to `0..=3600000`, same `id` replaces, max 64 pending (`ok: false, status: 429`); cleared by `destroy()` |
| `focus` / `scroll_to` | none | Exact `data-spur-id` (or `id` for `#x`) attribute compare, never a CSS selector; `scroll_to` `target` is `top`, `#id` or `id:<data-spur-id>`, `value` `auto` / `smooth` |
| `set_meta` | none | `key` in `description`, `theme-color`, `robots`, `og:title`, `og:description`, `og:image`; content control chars stripped, capped at 512 |
| `shortcut_add` / `shortcut_del` | `key` | `value` combo such as `escape`, `mod+k`, `mod+/`, `shift+?` (normalized: lowercase, sorted `alt`/`ctrl`/`meta`/`mod`/`shift`; `mod` = Cmd or Ctrl), max 64; one lazy `keydown` listener; plain keys are ignored while typing in inputs / `contentEditable` (`escape` and chords still fire); reply `value` is the combo |
| `ws_connect` / `ws_send` / `ws_close` | `ws` | Same-origin by default, no `ws:` from `https:`, 1 MiB cap, max 8 open |
| `sse_connect` / `sse_close` | `sse` | Same-origin by default, no `http:` from `https:`, 1 MiB cap, max 8 open |

Every reply has the exact shape `{ kind, id, value, checked: false, ok, status }` (`status` is `0` except for `http`, `ws`, `sse` and overflow `429`s).

### Built-in `spur-gpu` island (WebGPU first, WebGL fallback)

A pure-Spur app emits `island(tree, "spur-gpu", configJson, style)` (also aliased as `"sal-gpu"`); the registry resolves `spur-gpu` to [`gpu.mjs`](./gpu.mjs) `mountSpurGpu` (a registered handler of the same name wins) and treats a JSON `chunk` as config, not a URL. When `navigator.gpu` yields an adapter, device and `webgpu` context, `./shaders/<shader>.wgsl` is used ([`gpu_wgsl.mjs`](./gpu_wgsl.mjs)); otherwise, or when the WGSL fails, a fresh canvas gets `webgl2` / `webgl` and `./shaders/<shader>.glsl` ([`gpu_webgl.mjs`](./gpu_webgl.mjs), supporting `spur_tex` / `sal_tex` and `#pragma spur-fragment` / `#pragma sal-fragment`). Telemetry is written every 500 ms to `data-spur-gpu-stats`, to a `[data-spur-id="gpu-tele"]` node and as a `spur-gpu-stats` event. [`apollo_gpu.css`](./apollo_gpu.css) makes the island a full-bleed safe-area stage and floats the HUD and glass pill over it.

### Tests

```bash
cd packages/spur-ui-web
node tests/cmds_test.mjs
node tests/dom_test.mjs
node tests/gpu_test.mjs
```
