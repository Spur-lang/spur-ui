# Spur UI (`Spur-lang/spur-ui`)

[![License: MIT](https://img.shields.io/badge/license-MIT-green)](./LICENSE)

Cross-platform **declarative UI framework**, **zero-dependency Web SPA/SSR runtime & dev server (`spur-ui-web`)**, **`SPURBP01` binary patch & pure-Spur layout/hit-test/draw-list engine**, **URL/stack routing**, and **deterministic iOS (MetalKit / Metal 3) & Android (NDK / Vulkan 1.3) bundlers (`spur-mobile`)** for **[Spur](https://spur-lang.org)**, built to pair with [`Spur-lang/spur-gfx`](https://github.com/Spur-lang/spur-gfx).

Core UI trees, styles, headless controls, wire codecs, binary diff/patching, SSR prerendering, routing, layout/hit-test/draw-list engine, search, testing, and web/mobile bundlers are **100% pure Spur** (`effects [alloc]`, zero `unsafe`, zero browser FFI in `src/ui/`).

## Documentation

- [Getting Started](docs/GETTING_STARTED.md) — First app walkthrough, `Page` lifecycle, events, testing, and local CLI dev server.
- [Styling & Theming](docs/STYLING_AND_THEMING.md) — `UiStyle` tokens, `StylePatch`/`ResponsiveStyle` (`sx`), style composition (`mergeStyle`/`composeStyles`), custom `MediaQuery` & `@container` rules, animations, and `UiTheme` presets.
- [Accessibility & Headless Controls](docs/ACCESSIBILITY_AND_CONTROLS.md) — `UiA11y` (23 ARIA roles, `aria-busy`, focus trapping, keyboard nav), `FormState`/`InputType`/`input_mask`/`readOnly`, headless `TableState`/`DataGrid`/`VirtualList`/`DragState`, `CommandPalette`, and `richParagraph`/`highlightCode`/`svgMulti`.
- [Routing, Events, Commands & DevTools](docs/ROUTING_AND_COMMANDS.md) — `RouteTable`, CoW `UiState` history, `NavStack`/`TabNav`, `Viewport`, opt-in scroll/hover/focus/pointer events, all 30 `AppCmd`s, `RpcClient`, and MVU `DevTimeline`.
- [Architecture, Binary Patch, SSR & Hosts](docs/ARCHITECTURE_AND_HOSTS.md) — `spur-ui/v1` wire protocol, full 27-kind `SPURBP01`/`SPBF` live binary patching, Zero-FOUC SSR `--prerender`, `"spur-gpu"` & `"spur-gfx"` islands, pure-Spur `src/ui/engine/`, and iOS/Android `spur-mobile` bundlers.
- **For LLMs:** [`llms.txt`](llms.txt) (concise index) & [`llms-full.txt`](llms-full.txt) (complete verified API reference & recipes)

## Quickstart (~25 lines)

Build a reactive, pure-functional WebAssembly counter with `spur::ui::app`, `spur::ui::kit`, and `spur::ui::components`:

```spur
namespace demo.counter
  use spur::ui
  use spur::ui::app
  use spur::ui::kit
  use spur::ui::components

  private function render(count: Int) returns String effects [alloc]
  do
    let label = stdlib::text::formatInt64(count as Int64)
    var page = pageNew("Spur Counter")
    pageWithState(edit page, label)

    var btns: List<Int> = listNew()
    listPush(edit btns, ghostButton(edit page.tree, "dec", "-1"))
    listPush(edit btns, primaryButton(edit page.tree, "inc", "+1"))
    listPush(edit btns, dangerButton(edit page.tree, "reset", "Reset"))

    var items: List<Int> = listNew()
    listPush(edit items, statCard(edit page.tree, "Count", label, "", Tone::Accent))
    listPush(edit items, hstack(edit page.tree, Space::Sm, btns))

    var shell: List<Int> = listNew()
    listPush(edit shell, card(edit page.tree, "Counter", items))
    let root = pageShell(edit page.tree, MaxWidth::Sm, shell)
    return pageEncode(take page, root)
  end

  function spurAppInit(path: String) returns String effects [alloc]
  do
    let _ = path
    return render(0)
  end

  function spurAppEvent(state: String, rawEvent: String) returns String effects [alloc]
  do
    var n = match stdlib::text::parseInt64(state)
      case Ok(v) v as Int
      case Err(_) 0
    end
    match decodeEvent(rawEvent)
      case Ok(ev)
        if isClick(ev, "inc")
          n = n + 1
        else if isClick(ev, "dec")
          n = n - 1
        else if isClick(ev, "reset")
          n = 0
        end
      case Err(_)
        let _ = 0
    end
    return render(n)
  end
end
```

See full runnable apps with tests in [`examples/counter_app.spur`](examples/counter_app.spur), [`examples/todo_app.spur`](examples/todo_app.spur), [`examples/dashboard_app.spur`](examples/dashboard_app.spur), and [`examples/custom_studio_app.spur`](examples/custom_studio_app.spur).

## Architecture & Module Map

### 1. Pure-Spur UI Framework (`src/ui/`)

| Module | Namespace | Highlights |
| --- | --- | --- |
| [`types.spur`](src/ui/types.spur), [`style.spur`](src/ui/style.spur) | `spur::ui` | Flat arena `UiTree` (`UiNodeRec`), typed `UiStyle` tokens (`Space`, `Tone`, `Surface`, `Radius`, `Align`, `Justify`, `TextSize`, `FontWeight`, `MaxWidth`), **27 UI primitives** (`Row`, `Col`, `Stack`, `Scroll`, `Grid`, `Box`, `Text`, `Heading`, `Button`, `Input`, `Toggle`, `Link`, `Code`, `Badge`, `Image`, `Island`, `Spacer`, `Textarea`, `Select`, `SelectOption`, `Dialog`, `Divider`, `Svg`, `Span`, `Strong`, `Em`, `InlineCode`), **11 `InputType`s**, `TextDir` (`ltr`/`rtl`/`auto`), `readOnly`, **30 `AppCmd`s**, **22 `UiEventKind`s** (including `viewport`, `back`, `scroll`, `hover`, `focus`, `pointer`), and opt-in node event masks. |
| [`style_ext.spur`](src/ui/style_ext.spur), [`style_ext_helpers.spur`](src/ui/style_ext_helpers.spur), [`style_ext_format.spur`](src/ui/style_ext_format.spur), [`style_ext_codec.spur`](src/ui/style_ext_codec.spur), [`style_compose.spur`](src/ui/style_compose.spur) | `spur::ui` | Full typed custom styling (`StylePatch`, `ResponsiveStyle`, `UiColor`, `UiLength`, `UiGradient`, `UiAnimation`, shadows, blur/backdrop-blur, transforms, `:hover`/`:focus`/`:active`, `sm`/`md`/`lg`/`xl` breakpoints, custom `MediaQuery` & `@container` rules) plus pure style composition (`mergePatch`, `composePatches`, `mergeStyle`, `composeStyles`), compiled into deduplicated scoped `.spur-x-<hash>` CSS rules with zero `innerHTML` and strict injection validation. |
| [`theme.spur`](src/ui/theme.spur) | `spur::ui::theme` | Programmatic `UiTheme` token overrides (`cmdSetThemeTokens`, `pageApplyTheme`, `themeWithFont`) with **8 built-in presets**: neutral modern dark/light defaults (`themeNeutralDark`, `themeNeutralLight`), `themeMidnight`, `themeForest`, `themeRose`, `themeHighContrast`, and opt-in `themeApolloDark`/`themeApolloLight`. |
| [`layout.spur`](src/ui/layout.spur), [`icons.spur`](src/ui/icons.spur), [`svg_shapes.spur`](src/ui/svg_shapes.spur), [`rich_text.spur`](src/ui/rich_text.spur) | `spur::ui::layout`, `spur::ui::icons`, `spur::ui`, `spur::ui::rich` | CSS-free intent layout (`Layer` semantic z-elevation, frosted glass, interactive card/button recipes, `responsiveGrid`, `responsiveStack`, `stickyHeader`, `styledBox`/`styledCard`/`styledButton`/`styledText`, `toastBanner`), 12 crisp 24×24 SVG icons, multi-primitive vector graphics (`svgMulti`, `svgPath`/`svgCircle`/`svgRect`/`svgLine`/`svgPolyline`/`svgPolygon`/`svgGroup`), and inline rich text & syntax highlighting (`richParagraph`, `highlightCode`). |
| [`builders.spur`](src/ui/builders.spur), [`builders_ext.spur`](src/ui/builders_ext.spur), [`href.spur`](src/ui/href.spur), [`codec.spur`](src/ui/codec.spur), [`codec_lite.spur`](src/ui/codec_lite.spur), [`codec_lite_decode.spur`](src/ui/codec_lite_decode.spur) | `spur::ui` | Ergonomic builders for all 27 primitives, `inputOf`, `readOnly`, event opt-ins (`onScroll`, `onHover`, `onFocus`, `onPointer`), all 30 commands, safe URL/href sanitization (blocks `javascript:`, `vbscript:`, `data:`, control chars), strict `spur-ui/v1` JSON wire encoder/decoder (`encodeFrame`, `decodeEvent`), and zero-`stdlib::json` lean WASM codec (`encodeFrameLite`, `decodeEventLite`). |
| [`a11y.spur`](src/ui/a11y.spur), [`a11y_controls.spur`](src/ui/a11y_controls.spur) | `spur::ui`, `spur::ui::a11y` | Typed WAI-ARIA metadata (`UiA11y`, 23 allowlisted ARIA roles, tri-state flags, `aria-busy`, live regions, `navKeys` keyboard navigation, `dismissOutside` click-outside dismissal, modal focus trapping) plus accessible composite controls (`customSelect`, `combobox`, `customSwitch`, `customField`, `selectNextIndex`). |
| [`forms.spur`](src/ui/forms.spur), [`input_mask.spur`](src/ui/input_mask.spur) | `spur::ui::forms`, `spur::ui::mask` | Declarative `FormState` & `FieldRule` validation with accessible error wiring, plus pure input formatters (`applyMask`, `maskPhoneUs`, `maskDateIso`, `maskDateUs`, `maskCardNumber`, `maskCardExpiry`, `maskZipUs`, `maskCurrency`). |
| [`table.spur`](src/ui/table.spur), [`datagrid.spur`](src/ui/datagrid.spur), [`virtual_list.spur`](src/ui/virtual_list.spur), [`dnd.spur`](src/ui/dnd.spur), [`command_palette.spur`](src/ui/command_palette.spur) | `spur::ui::table`, `spur::ui::datagrid`, `spur::ui::virtual`, `spur::ui::dnd`, `spur::ui::palette` | Headless controls & data primitives: ARIA `TableState` with sticky headers & sortable columns, `GridState` sorting/filtering/pagination, windowed `virtualList` (`computeVirtualRange`), pointer & keyboard `DragState` reordering (`dndStart`/`dndMove`/`dndDrop`/`dndMoveByKey`), and keyboard-first `PaletteState` command palette. |
| [`kit.spur`](src/ui/kit.spur), [`components.spur`](src/ui/components.spur), [`components_ext.spur`](src/ui/components_ext.spur) | `spur::ui::kit`, `spur::ui::components` | High-level layout & style helpers (`vstack`, `hstack`, `hstackBetween`, `gridCols`, `card`, `section`, `pageShell`, `primaryButton`, `ghostButton`, `dangerButton`, `labeledInput`, `labeledSelect`, `labeledToggle`, `pillBadge`, `navLink`), starter composite components (`navbar`, `heroBanner`, `statCard`, `alertBanner`, `emptyState`, `tabBar`, `modalDialog`, `dataTable`, `keyValueList`, `searchBar`, `progressSummary`), custom `ResponsiveStyle` `*With` variants, and overlays (`popoverBox`, `dropdownMenu`, `tooltipBox`, `drawerPanel`, `accordion`, `splitPane`). |
| [`router.spur`](src/ui/router.spur), [`route.spur`](src/ui/route.spur), [`router_table.spur`](src/ui/router_table.spur), [`router_href.spur`](src/ui/router_href.spur), [`nav_stack.spur`](src/ui/nav_stack.spur), [`viewport.spur`](src/ui/viewport.spur), [`search.spur`](src/ui/search.spur) | `spur::ui::router`, `spur::ui::route`, `spur::ui::nav`, `spur::ui::viewport`, `spur::ui::search` | Static, `:param`, and `*wildcard` route matching, query parsing, `RouteTable` chunk/layout resolution, CoW `UiState` history, native-style `NavStack` & `TabNav` with system Back dispatch, responsive `Viewport` (`SizeClass`, `PointerKind`, safe-area insets, media prefs), and pure-Spur fuzzy/prefix search (`searchAndRank`). |
| [`app.spur`](src/ui/app.spur), [`rpc.spur`](src/ui/rpc.spur), [`devtools.spur`](src/ui/devtools.spur), [`diff.spur`](src/ui/diff.spur), [`diff_codec.spur`](src/ui/diff_codec.spur), [`prerender.spur`](src/ui/prerender.spur), [`prerender_css.spur`](src/ui/prerender_css.spur), [`testing.spur`](src/ui/testing.spur) | `spur::ui::app`, `spur::ui::rpc`, `spur::ui::devtools`, `spur::ui::diff`, `spur::ui::prerender`, `spur::ui::testing` | `Page` frame builder (`pageEncode`, `pageEncodeLite`) & typed event matchers, `RpcClient` request/cache/invalidation over `HttpFetch`, MVU `DevTimeline` time-travel trace recorder, full 27-kind `diffTrees` + `SPURBP01`/`SPBF` binary patch & frame codecs (`encodePatchBinary`/`decodePatchBinary`/`encodeBinaryFrame`/`decodeBinaryFrameHeader`), Zero-FOUC pure-Spur SSR HTML + scoped `.spur-x-` CSS prerendering (`PrerenderResult`, `prerenderFrame`, `prerenderFrameHtml`, `prerenderDocumentHtml`), and headless frame testing helpers. |

### 2. Pure-Spur Cross-Platform Engine (`src/ui/engine/`)

- [`layout_engine.spur`](src/ui/engine/layout_engine.spur) (`spur::ui::engine`) — Pure-Spur flexbox/grid/block layout & `MediaQuery`/`@container` solver (`computeLayout`, `resolveNodePatch`, `evaluateMediaQuery`, `layoutBoxFor`).
- [`hit_test.spur`](src/ui/engine/hit_test.spur) (`spur::ui::engine`) — Clipped, z-ordered pointer hit-testing (`hitTest`, `hitTestInteractive`, `rectContains`).
- [`draw_list.spur`](src/ui/engine/draw_list.spur) (`spur::ui::engine`) — Backend-neutral `DrawOp` render-list compiler (`buildDrawList`) targeting Metal, Vulkan, WebGPU, or software canvases.

### 3. Zero-Dependency Web Runtime, Binary Patcher, Bundler & CLI (`packages/spur-ui-web/`)

- **DOM & SPA Engine:** [`app.mjs`](packages/spur-ui-web/app.mjs) (`mountSpurApp` with automatic `spurAppInitBin`/`spurAppEventBin` binary transport & zero-flicker SSR `<style data-spur-ssr-sheet="1">` handoff), [`app_boot.mjs`](packages/spur-ui-web/app_boot.mjs) (leak-free JS string/Bytes ↔ Spur WASM heap-block marshaling via `spur_allocate`/`spur_release`), [`app_loop.mjs`](packages/spur-ui-web/app_loop.mjs) (re-entrancy-safe bounded FIFO event queue), [`dom.mjs`](packages/spur-ui-web/dom.mjs) (keyed zero-`innerHTML` DOM patcher, `aria-busy`/WAI-ARIA applier, RTL/InputType/readOnly forms, rich text & multi-shape SVG rendering, delegated & opt-in events), [`router.mjs`](packages/spur-ui-web/router.mjs) (History API SPA router), and [`viewport.mjs`](packages/spur-ui-web/viewport.mjs) (responsive viewport/safe-area/media observer).
- **`SPURBP01` + `SPBF` Binary Patcher:** [`binary_patch.mjs`](packages/spur-ui-web/binary_patch.mjs) — Zero-copy binary frame & patch decoders (`decodeBinaryFrame`, `decodeBinaryPatch`) covering all 27 `NodeKind`s, `readOnly`/`inputType`/`dir`, and opcodes `11..14` (`SetSx`, `SetA11y`, `SetSvg`, `SetEvMask`) with an O(1) `Map`-backed incremental DOM patcher (`createBinaryPatcher`).
- **30-Command Host Runner:** [`cmds.mjs`](packages/spur-ui-web/cmds.mjs) (+ modular `cmds_store.mjs`, `cmds_idb.mjs`, `cmds_http.mjs`, `cmds_ux.mjs`, `cmds_shortcuts.mjs`, `cmds_realtime.mjs`, `cmds_files.mjs`) implementing every `AppCmd` with fail-closed origin/size/cap guards.
- **Neutral Default Theme + Opt-in Apollo & Scoped `sx` CSS:** [`apollo.css`](packages/spur-ui-web/apollo.css) + [`apollo_theme.css`](packages/spur-ui-web/apollo_theme.css) (neutral modern dark/light default palette, opt-in `[data-spur-preset="apollo"]`, live runtime `--spur-*` token overrides via `set_theme_tokens`) and [`dom_custom_style.mjs`](packages/spur-ui-web/dom_custom_style.mjs) (deduplicated scoped `CSSStyleSheet` compiler supporting `ResponsiveStyle`, custom `@media` queries, and `@container` rules).
- **Lazy Chunks, Islands & Built-in GPU/`spur-gfx` Islands:** [`chunks.mjs`](packages/spur-ui-web/chunks.mjs), [`islands.mjs`](packages/spur-ui-web/islands.mjs), [`islands_builtin.mjs`](packages/spur-ui-web/islands_builtin.mjs), [`gpu.mjs`](packages/spur-ui-web/gpu.mjs) (`"spur-gpu"` WebGPU-first with WebGL2/WebGL fallback), [`island_gfx.mjs`](packages/spur-ui-web/island_gfx.mjs) (`"spur-gfx"` island bridge for `Spur-lang/spur-gfx`), plus `<canvas>` + WebAudio runtime [`spur_web.mjs`](packages/spur-ui-web/spur_web.mjs).
- **Pure-Spur SPA Bundler, Zero-FOUC SSR & Zero-Dep CLI:** [`manifest.spur`](packages/spur-ui-web/manifest.spur), [`bundler.spur`](packages/spur-ui-web/bundler.spur) (`renderIndexHtmlWithSsr`), [`types.spur`](packages/spur-ui-web/types.spur), [`ssr.mjs`](packages/spur-ui-web/ssr.mjs) (`renderFrameToSsr`, `prerenderWasmRoutes`), [`bundle_runtime.mjs`](packages/spur-ui-web/bundle_runtime.mjs) (`bundleApolloCss`, `bundleRuntimeJs` single-file CSS/ESM bundler & minifier), [`cli.mjs`](packages/spur-ui-web/cli.mjs) (`init`, `build` with `--prerender [--routes /,/docs]`, `--prerender-html`, `--bundle`, and `--gzip`, `dev`), and [`dev_server.mjs`](packages/spur-ui-web/dev_server.mjs) (SPA fallback + SSE live-reload).

### 4. Deterministic Mobile Bundlers & Native Shells (`packages/spur-mobile/`)

- **Pure-Spur Bundlers:** [`manifest.spur`](packages/spur-mobile/manifest.spur) & [`bundler.spur`](packages/spur-mobile/bundler.spur) — `MobileAppConfig` validation, XML/C/Swift/Kotlin escaping, MSL 3.1 & SPIR-V magic (`0x07230203`) checks, and deterministic Xcode/MetalKit & Android NDK/Gradle emission (`buildIosBundle`, `buildAndroidBundle`).
- **Native Mobile Shells:** [`packages/spur-mobile/ios/`](packages/spur-mobile/ios) (`SpurBridge.h`, `SpurMetalView.swift`, `spur_ios_bridge.c`, `build_ios.sh`) and [`packages/spur-mobile/android/`](packages/spur-mobile/android) (`spur_android_bridge.h`, `spur_android_bridge.c`, `spur_android_main.c`, `CMakeLists.txt`, `build_android.sh`).

### 5. Examples (`examples/`)

- [`examples/counter_app.spur`](examples/counter_app.spur) — Minimal pure-functional counter with `statCard` + button controls.
- [`examples/todo_app.spur`](examples/todo_app.spur) — Task manager with `searchAndRank`, `progressSummary`, `emptyState`, `kv_set` persistence, and `.txt` export via `cmdDownloadBlob`.
- [`examples/dashboard_app.spur`](examples/dashboard_app.spur) — Multi-route console with `RouteTable`, `navbar`, `heroBanner`, `tabBar`, `dataTable`, `modalDialog`, `alertBanner`, settings form, and live dark/light theme switching.
- [`examples/custom_studio_app.spur`](examples/custom_studio_app.spur) — Interactive Theme & Custom UI Studio demonstrating all 8 `UiTheme` presets, dynamic brand accent overrides via `pageApplyTheme`, sticky frosted-glass header, gradient hero card, responsive 1→2→4 grid of hover-lift cards, crisp SVG icons, and dismissible toast banner.

## CLI Workflow (`packages/spur-ui-web/cli.mjs`)

```bash
# Scaffold a starter Spur UI app (app.spur)
node packages/spur-ui-web/cli.mjs init ./my-app --title "My Spur App"

# Build & atomically stage a static web SPA bundle (index.html, 404.html, _redirects, web-manifest.json, app.wasm, app.wasm.mjs, spur-ui-web/*)
# Automatically detects exported spurAppInit/spurAppEvent (*Bin / salApp*) entrypoints, passes `--release --size --entry ...`
# for call-graph tree-shaking + trimmed JS bridge (~141 KB raw / ~37.5 KB gzip .wasm on full counter_app,
# ~53.3 KB raw / ~16.1 KB gzip .wasm on zero-stdlib::json counter_lite, and ~0.7 KB .wasm.mjs),
# and reports raw + gzip KB sizes for both app.wasm and app.wasm.mjs.
# Override detected entrypoints with repeatable `--entry NS::FN`, disable tree-shaking with `--no-tree-shake`,
# or control Binaryen `wasm-opt -Oz` post-processing via `--wasm-opt` / `--no-wasm-opt`.
node packages/spur-ui-web/cli.mjs build --entry ./my-app/app.spur --stdlib /path/to/spur/stdlib --out ./dist --title "My Spur App"

# Zero-FOUC build-time SSR prerendering directly from compiled WASM (emits #app HTML + <style data-spur-ssr-sheet="1">)
node packages/spur-ui-web/cli.mjs build --entry ./my-app/app.spur --stdlib /path/to/spur/stdlib --prerender --routes /,/docs --out ./dist --title "My Spur App"

# Production single-file runtime bundle (spur-ui.min.mjs + spur-ui.min.css) with level-9 pre-compressed .gz siblings
node packages/spur-ui-web/cli.mjs build --entry ./my-app/app.spur --stdlib /path/to/spur/stdlib --bundle --gzip --out ./dist --title "My Spur App"

# Or inject a prebuilt SSR HTML fragment inside #app (data-spur-ssr="1")
node packages/spur-ui-web/cli.mjs build --wasm ./app.wasm --prerender-html ./ssr-fragment.html --out ./dist --title "My Spur App"

# Start the zero-dependency dev server with SPA fallback and SSE live-reload
node packages/spur-ui-web/cli.mjs dev ./dist --port 4173
```

## Quick Start (`package.spur` Cross-Repo `[dependencies]`)

`spur-ui`'s `package.spur` uses valid `spur3` TOML, so downstream apps can depend on `spur-ui` directly via `[dependencies]` without passing any `spur-ui` `.spur` file paths on the CLI (and `spur3` runs directly from the `spur-ui` or downstream project CWD—no CWD workaround needed):

```toml
[package]
name = "my_app"
version = "0.1.0"
namespace = "my.app"
sources = ["src/main.spur"]

[dependencies]
spur_ui = { path = "../spur-ui" }
```

```bash
# Typecheck and compile to tree-shaken WASM directly from your app directory
spur3 check --no-hints --stdlib=/path/to/spur/stdlib
node ../spur-ui/packages/spur-ui-web/cli.mjs build \
  --entry src/main.spur \
  --stdlib /path/to/spur/stdlib \
  --out ./dist --title "My App"
```

## Local Verification

```bash
STD="--stdlib=/path/to/spur/stdlib"

# Format checks
spur3 fmt --check \
  src/ui/*.spur src/ui/engine/*.spur \
  packages/spur-ui-web/*.spur packages/spur-mobile/*.spur examples/*.spur

# Typecheck & native Spur test suites
spur3 check --no-hints "$STD" src/ui/*.spur
spur3 test --native "$STD" src/ui/*.spur

LIB_SRCS=($(ls src/ui/*.spur | grep -v '_tests\.spur$'))
spur3 check --no-hints "$STD" "${LIB_SRCS[@]}" src/ui/engine/*.spur
spur3 test --native "$STD" "${LIB_SRCS[@]}" src/ui/engine/*.spur

spur3 check --no-hints "$STD" packages/spur-ui-web/*.spur
spur3 test --native "$STD" packages/spur-ui-web/*.spur

spur3 check --no-hints "$STD" packages/spur-mobile/*.spur
spur3 test --native "$STD" packages/spur-mobile/*.spur

# Example apps (compiled against non-test src/ui/*.spur)
for ex in examples/*.spur; do
  spur3 check --no-hints "$STD" "${LIB_SRCS[@]}" "$ex"
  spur3 test --native "$STD" "${LIB_SRCS[@]}" "$ex"
done

# Zero-dependency Node 22 web runtime, binary patch, island & live WASM smoke test suites
node packages/spur-ui-web/tests/bundle_runtime_test.mjs
node packages/spur-ui-web/tests/cmds_test.mjs
node packages/spur-ui-web/tests/dom_test.mjs
node packages/spur-ui-web/tests/gpu_test.mjs
node packages/spur-ui-web/tests/dev_server_test.mjs
node packages/spur-ui-web/tests/binary_patch_test.mjs
node packages/spur-ui-web/tests/island_gfx_test.mjs
node packages/spur-ui-web/tests/wasm_smoke_test.mjs

# Mobile shell script syntax checks
bash -n packages/spur-mobile/ios/build_ios.sh
bash -n packages/spur-mobile/android/build_android.sh
```

## 6-Repo Spur Ecosystem

| Repository | Scope |
| --- | --- |
| [**`Spur-lang/spur`**](https://github.com/Spur-lang/spur) | Self-hosted compiler (`spur` / `spur3`), `spur-pkg`, lean core stdlib, pure-Spur runtime, proofs |
| [**`Spur-lang/spur-packages`**](https://github.com/Spur-lang/spur-packages) | 10 official packages (`csv`, `sqlite`, `toml`, `compress`, `archive`, `http2`, `ws`, `dns`, `tls_pq`, `audio`) |
| [**`Spur-lang/spur-gfx`**](https://github.com/Spur-lang/spur-gfx) | 2D/3D GPU engine, live Metal 3 / Vulkan 1.3 / WebGPU bindings, zero-JSPI `spur-web` browser runtime |
| [**`Spur-lang/spur-ui`**](https://github.com/Spur-lang/spur-ui) | **This repo** — Pure-Spur declarative UI framework, zero-dep Web SPA/SSR + `SPURBP01` runtime, pure-Spur layout/hit-test/draw-list engine, routing, and iOS/Android `spur-mobile` bundlers |
| [**`Spur-lang/spur-ai`**](https://github.com/Spur-lang/spur-ai) | Pure-Spur LLM SDK (`spur::ai`) and tensor compute & autograd (`spur::tensor`) |
| [**`Spur-lang/spur-bootstrap`**](https://github.com/Spur-lang/spur-bootstrap) | Frozen Stage-0 Rust seed compiler for reproducible cold bootstrap |

## License

[MIT](./LICENSE)
