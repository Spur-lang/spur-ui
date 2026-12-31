# Architecture, Wire Protocols & Cross-Platform Hosts

`spur-ui` decouples **application state & UI description** (pure Spur) from **rendering & platform I/O** (Web DOM, WebGPU/WebGL, Metal 3, Vulkan 1.3, or custom native hosts).

---

## 1. `spur-ui/v1` Wire Protocol & WASM Heap String ABI

### Wire Frame & Event JSON (`src/ui/codec.spur`)

`encodeFrame(frame)` emits strict `spur-ui/v1` JSON:

```json
{
  "v": 1,
  "title": "Spur App",
  "state": "...",
  "tree": {
    "k": "col",
    "id": "root",
    "s": { "pad": "lg", "gap": "md" },
    "sx": { "base": { "bg": "var(--spur-surface)" } },
    "a11y": { "role": "region" },
    "ev": 1,
    "c": [ ... ]
  },
  "cmds": [ { "k": "set_theme", "value": "dark" } ]
}
```

- All 27 `NodeKind`s serialize under compact `"k"` tags; optional fields (`key`, `id`, `text`, `href`, `src`, `alt`, `placeholder`, `value`, `inputType`, `checked`, `disabled`, `readOnly`, `level`, `island`, `chunk`, `aria`, `dir`, `open`, `viewBox`, `svgPath`, `shapes`, `s`, `sx`, `a11y`, `ev`, `c`) are omitted when empty/default.
- Inbound `UiEvent` JSON (`{ "kind", "id", "value", "checked", "ok", "status" }`) is decoded fail-closed by `decodeEvent`.

### Spur3 WASM Heap String ABI (`packages/spur-ui-web/app_boot.mjs`)

`resolveSpurApp` discovers `spurAppInit` / `spurAppEvent` (bare or `<ns>::spurApp*`) and detects Spur's WASM linear memory string ABI (`memory`, `spur_allocate`, `spur_release`):

- **Heap block layout:** `+0` refcount (`u32`), `+4` size class (`u32`), `+8` managed map (`u32`), `+12` byte length (`u32` LE), `+16` UTF-8 bytes.
- Every JS → WASM call allocates UTF-8 input blocks, reads the returned string block from WASM memory, and releases both return and argument handles in a `finally` block—**zero memory leaks**, even on exceptions.

---

## 2. Compact Binary Patch ABI (`SPURBP01`)

For high-frequency updates without JSON parse/stringify overhead, diff two `UiTree` arenas in pure Spur (`spur::ui::diff`) and stream a compact binary patch directly from WASM linear memory to `packages/spur-ui-web/binary_patch.mjs`:

```spur
use spur::ui::diff

let batch = diffTrees(prevTree, prevRoot, nextTree, nextRoot)
let payload: Bytes = encodePatchBinary(batch)
-- Round-trip verifiable in pure Spur with decodePatchBinary(payload)
```

```js
import { createBinaryPatcher } from "./spur-ui-web/binary_patch.mjs";

const patcher = createBinaryPatcher(document.querySelector("#app"));
patcher.applyBinaryPatch(wasmBytesView); // zero-copy DataView over WASM memory
```

- **12-byte header:** 4-byte ASCII magic `"SPBP"` (`0x53 0x50 0x42 0x50`), `u16` LE version (`1`), `u16` LE flags (`0`), `u32` LE `opCount`.
- **10 opcodes (`PatchOp`):** `CreateNode` (1), `SetText` (2), `SetValue` (3), `SetFlags` (4), `SetAttr` (5), `SetStyle` (6), `AppendChild` (7), `InsertBefore` (8), `RemoveNode` (9), `SetRoot` (10).
- **O(1) DOM updates:** `createBinaryPatcher` keeps a `Map<nodeId, Element>` and enforces the exact same URL allowlist, class allowlist, and zero-`innerHTML` safety invariants as `dom.mjs`.

---

## 3. SSR Pre-Rendering & Hydration

Render any `UiFrame` to escaped static HTML in pure Spur (`spur::ui::prerender`), with zero JS required at build time:

- `renderNodeHtml(tree, rootId)` — emits an HTML fragment for a subtree.
- `prerenderFrameHtml(frame)` — wraps the fragment in `<div id="app" class="spur-root" data-spur-ssr="1">...</div>`.
- `prerenderDocumentHtml(frame, baseHref, description)` — emits a complete standalone HTML document.

Pass the generated fragment to the CLI:

```bash
node packages/spur-ui-web/cli.mjs build --entry app.spur --prerender-html ./ssr.html --out ./dist
```

When `mountSpurApp` boots in the browser, `clearSsrIfNeeded()` detects `data-spur-ssr="1"`, replaces the pre-rendered children with the live keyed DOM tree on the first frame, removes `data-spur-ssr`, and stamps `data-spur-hydrated="1"`.

---

## 4. Web Host, GPU Islands & 2D Canvas (`packages/spur-ui-web/`)

- **Zero-`innerHTML` Keyed DOM Patcher (`dom.mjs`, `dom_build.mjs`, `dom_events.mjs`):** patches by `key` or index, attaches a single delegated listener per event type on `#app`, traps `Tab` inside `aria-modal="true"`, and handles `navKeys` and `dismissOutside`.
- **Deduplicated Scoped CSS (`dom_custom_style.mjs`):** compiles `node.sx` into hashed `.spur-x-<hash>` rules in a single managed `<style data-spur-custom-styles="1">` sheet via `CSSStyleSheet.insertRule` (with `createTextNode` fallback).
- **Bounded Event Loop (`app_loop.mjs`):** re-entrancy-safe FIFO queue; a WASM trap halts cleanly (`app.trapped === true`).
- **Built-in GPU & Graphics Islands (`islands_builtin.mjs`):**
  - **`"spur-gpu"` (`gpu.mjs`):** WebGPU-first (`./shaders/<name>.wgsl`) with automatic WebGL2/WebGL1 fallback, live telemetry, and in-place prop updates without tearing down the GPU context. Mount from Spur via `island(edit tree, "spur-gpu", configJson, style)`.
  - **`"spur-gfx"` (`island_gfx.mjs`):** bridges `spur-gfx`'s `bootSpurWebApp(wasm, { canvas, ... })` (or custom `mount`/`default` chunks) with DPR-aware canvas sizing and lifecycle cleanup.
- **2D Canvas & WebAudio Host (`spur_web.mjs`, `render.mjs`, `input.mjs`, `audio.mjs`):** `mountSpurCanvas` for standalone 2D canvas + WebAudio apps outside the DOM patcher.

---

## 5. Cross-Platform Layout Engine & Mobile Shells

### Pure-Spur Layout, Hit-Testing & Draw List (`src/ui/engine/`)

Native hosts (Desktop, iOS, Android) do not need a browser or DOM. `spur::ui::engine` computes layout, hit-testing, and resolved draw commands directly from the same `UiTree` + `Viewport` + `UiTheme`:

```spur
use spur::ui::engine
use spur::ui::viewport
use spur::ui::theme

let vp = viewportNew(390, 844, PointerKind::Touch)
let layout = computeLayout(tree, rootId, vp)           -- evaluates sm/md/lg/xl + all 13 MediaQuery variants
let hit = hitTestInteractive(tree, layout, tapX, tapY) -- z-index + clip-rect aware, walks to interactive ancestor
let drawOps = buildDrawList(tree, layout, themeNeutralDark())
```

`buildDrawList` emits z-sorted, clip-managed `DrawOp` primitives: `PushClip`, `PopClip`, `FillRect`, `FillGradientRect`, `StrokeRect`, `DrawText`, and `DrawSvgPath`.

### iOS & Android Packaging (`packages/spur-mobile/`)

- **Deterministic Pure-Spur Bundlers (`manifest.spur`, `bundler.spur`):** `MobileAppConfig` validation, XML/C/Swift/Kotlin escaping, MSL 3.1 & SPIR-V magic (`0x07230203`) checks, and `buildIosBundle` / `buildAndroidBundle`.
- **Native Shells & Shared 48-Byte `SpurGpuFrameInput` C ABI:**
  - **iOS (`packages/spur-mobile/ios/`):** `SpurBridge.h`, `SpurMetalView.swift` (`MTKView` / Metal 3 / ProMotion 60–120fps), `spur_ios_bridge.c`, `build_ios.sh` (`arm64-apple-ios` & simulator `.xcframework` / `.app`).
  - **Android (`packages/spur-mobile/android/`):** `spur_android_bridge.h`, `spur_android_main.c` (`ANativeActivity` + Vulkan 1.3 `VK_KHR_android_surface`), `CMakeLists.txt`, `build_android.sh` (`arm64-v8a` & `x86_64` APK/AAB).

### Blueprint for Building a Native Desktop / Mobile Host

1. Call `spurAppInit(initialPath)` → decode `UiFrame` (or read `UiTree` directly in-process).
2. Feed OS window size, safe-area insets, pointer kind, and dark-mode/reduced-motion flags into `Viewport`.
3. Run `computeLayout(tree, root, vp)` and `buildDrawList(tree, layout, activeTheme)` → submit `DrawOp`s to Metal, Vulkan, Skia, or `spur-gfx`.
4. Route pointer taps through `hitTestInteractive(tree, layout, x, y)` and system Back/resize/async replies into `spurAppEvent(state, eventJson)`.
5. Execute emitted `AppCmd`s via native OS APIs (Keychain/SharedPreferences, URLSession/OkHttp, file pickers, timers) and dispatch replies back to step 4.
