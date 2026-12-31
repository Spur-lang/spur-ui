# Spur UI (`Spur-lang/spur-ui`)

[![License: MIT](https://img.shields.io/badge/license-MIT-green)](./LICENSE)

Cross-platform **declarative UI framework**, **zero-dependency Web SPA runtime & dev server (`spur-ui-web`)**, **URL/screen router with Copy-on-Write history**, and **deterministic iOS (MetalKit / Metal 3) & Android (NDK / Vulkan 1.3) bundlers (`spur-mobile`)** for **[Spur](https://spur-lang.org)**, built to pair with [`Spur-lang/spur-gfx`](https://github.com/Spur-lang/spur-gfx).

Core UI trees, styles, components, wire codecs, routing, search, testing, and web/mobile bundlers are **100% pure Spur** (`effects [alloc]`, zero `unsafe`, zero browser FFI in `src/ui/`).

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
| [`types.spur`](src/ui/types.spur), [`style.spur`](src/ui/style.spur) | `spur::ui` | Flat arena `UiTree` (`UiNodeRec`), typed `UiStyle` tokens (`Space`, `Tone`, `Surface`, `Radius`, `Align`, `Justify`, `TextSize`, `FontWeight`, `MaxWidth`), **23 UI primitives** (`Row`, `Col`, `Stack`, `Scroll`, `Grid`, `Box`, `Text`, `Heading`, `Button`, `Input`, `Toggle`, `Link`, `Code`, `Badge`, `Image`, `Island`, `Spacer`, `Textarea`, `Select`, `SelectOption`, `Dialog`, `Divider`, `Svg`), **30 `AppCmd`s** (navigation, KV/IndexedDB/cookies, HTTP fetch, clipboard, theme & runtime token overrides, timers, focus/scroll, meta, keyboard shortcuts, WebSockets, SSE, file picker & blob download), and **16 `UiEventKind`s**. |
| [`style_ext.spur`](src/ui/style_ext.spur), [`style_ext_helpers.spur`](src/ui/style_ext_helpers.spur), [`style_ext_format.spur`](src/ui/style_ext_format.spur), [`style_ext_codec.spur`](src/ui/style_ext_codec.spur) | `spur::ui` | Full typed custom styling (`StylePatch`, `ResponsiveStyle`, `UiColor`, `UiLength`, `UiGradient`, shadows, blur/backdrop-blur, transforms, `:hover`/`:focus`/`:active`, and `sm`/`md`/`lg`/`xl` breakpoints) compiled into deduplicated scoped `.spur-x-<hash>` CSS rules with zero `innerHTML` and strict injection validation. |
| [`theme.spur`](src/ui/theme.spur) | `spur::ui::theme` | Programmatic `UiTheme` token overrides (`cmdSetThemeTokens`, `pageApplyTheme`) with **8 built-in presets**: neutral modern dark/light defaults (`themeNeutralDark`, `themeNeutralLight`), `themeMidnight`, `themeForest`, `themeRose`, `themeHighContrast`, and opt-in `themeApolloDark`/`themeApolloLight`. |
| [`layout.spur`](src/ui/layout.spur), [`icons.spur`](src/ui/icons.spur) | `spur::ui::layout`, `spur::ui::icons` | CSS-free intent layout & 1-word UI recipes (`Layer` semantic z-elevation, `sxFill`/`sxFullScreen`/`sxHug`, `sxFrostedGlass`, `sxGlassSurface`, `sxInteractiveCard`, `sxInteractiveButton`, `rsHideOnMobile`, `rsStackToRow`, `rsResponsiveCols`, `responsiveGrid`, `responsiveStack`, `stickyHeader`, `styledBox`/`styledCard`/`styledButton`/`styledText`, `toastBanner`) plus 12 crisp 24×24 SVG vector icons (`icon`, `iconSearch`, `iconPalette`, `iconSparkles`, `iconLayers`, `iconSliders`, etc.). |
| [`builders.spur`](src/ui/builders.spur), [`builders_ext.spur`](src/ui/builders_ext.spur), [`href.spur`](src/ui/href.spur) | `spur::ui` | Ergonomic builders for all 22 primitives and 29 commands plus safe URL/href sanitization (blocks `javascript:`, `vbscript:`, `data:`, control chars). |
| [`codec.spur`](src/ui/codec.spur) | `spur::ui` | Strict `spur-ui/v1` JSON encoder/decoder (`encodeFrame`, `decodeEvent`, fail-closed on unknown event kinds). |
| [`a11y.spur`](src/ui/a11y.spur), [`a11y_controls.spur`](src/ui/a11y_controls.spur) | `spur::ui`, `spur::ui::a11y` | Typed WAI-ARIA metadata (`UiA11y`, 18 allowlisted ARIA roles, tri-state flags, live regions, `navKeys` keyboard navigation, `dismissOutside` click-outside dismissal, and modal focus trapping) plus accessible composite controls (`customSelect`, `combobox`, `customSwitch`, `customField`, `selectNextIndex`). |
| [`kit.spur`](src/ui/kit.spur), [`components.spur`](src/ui/components.spur), [`components_ext.spur`](src/ui/components_ext.spur) | `spur::ui::kit`, `spur::ui::components` | High-level layout & style helpers (`vstack`, `hstack`, `hstackBetween`, `gridCols`, `card`, `section`, `pageShell`, `primaryButton`, `ghostButton`, `dangerButton`, `labeledInput`, `labeledSelect`, `labeledToggle`, `pillBadge`, `navLink`), rich composite components (`navbar`, `heroBanner`, `statCard`, `alertBanner`, `emptyState`, `tabBar`, `modalDialog`, `dataTable`, `keyValueList`, `searchBar`, `progressSummary`), custom `ResponsiveStyle` override variants (`cardWith`, `buttonWith`, `modalWith`, `navbarWith`, `heroWith`, `statCardWith`, `alertWith`, `tabBarWith`, `dataTableWith`), and CSS-free interactive primitives (`popoverBox`, `dropdownMenu`, `tooltipBox`, `drawerPanel`, `accordion`, `splitPane`). |
| [`app.spur`](src/ui/app.spur), [`testing.spur`](src/ui/testing.spur) | `spur::ui::app`, `spur::ui::testing` | `Page` frame builder (`pageNew`, `pageWithState`, `pageEmit`, `pageNavigate`, `pageTheme`, `pageFocus`, `pageTimeout`, `pageFinish`, `pageEncode`), event matchers (`isClick`, `isInput`, `isToggle`, `isSubmit`, `isRoute`, `isKey`, `isTimer`, `isClose`, `isHttp`, `isKv`, `isFile`), and headless frame testing helpers (`findById`, `hasText`, `hasCmdKind`, `clickEventJson`, `inputEventJson`, `routeEventJson`, etc.). |
| [`router.spur`](src/ui/router.spur), [`route.spur`](src/ui/route.spur), [`router_table.spur`](src/ui/router_table.spur), [`router_href.spur`](src/ui/router_href.spur) | `spur::ui::router` | Static, `:param`, and `*wildcard` route matching, query-string parsing, `RouteTable` chunk/layout resolution, and Copy-on-Write `UiState` history (`navigate`, `replaceRoute`, `goBack`, `goForward`). |
| [`search.spur`](src/ui/search.spur) | `spur::ui::search` | Pure-Spur fuzzy/prefix/category search & ranking (`searchAndRank`). |

### 2. Zero-Dependency Web Runtime, Bundler & CLI (`packages/spur-ui-web/`)

- **DOM & SPA Engine:** [`app.mjs`](packages/spur-ui-web/app.mjs) (`mountSpurApp`), [`app_boot.mjs`](packages/spur-ui-web/app_boot.mjs) (automatic JS string ↔ Spur WASM heap-block marshaling via `spur_allocate`/`spur_release` with zero leaks), [`app_loop.mjs`](packages/spur-ui-web/app_loop.mjs) (re-entrancy-safe bounded FIFO event queue), [`dom.mjs`](packages/spur-ui-web/dom.mjs) (keyed zero-`innerHTML` DOM patcher & delegated event listener), and [`router.mjs`](packages/spur-ui-web/router.mjs) (History API SPA router).
- **29-Command Host Runner:** [`cmds.mjs`](packages/spur-ui-web/cmds.mjs) (+ modular `cmds_store.mjs`, `cmds_idb.mjs`, `cmds_http.mjs`, `cmds_ux.mjs`, `cmds_shortcuts.mjs`, `cmds_realtime.mjs`, `cmds_files.mjs`) implementing every `AppCmd` with fail-closed origin/size/cap guards.
- **Neutral Default Theme + Opt-in Apollo & Scoped `sx` CSS:** [`apollo.css`](packages/spur-ui-web/apollo.css) + [`apollo_theme.css`](packages/spur-ui-web/apollo_theme.css) (neutral modern dark/light default palette, opt-in `[data-spur-preset="apollo"]`, live runtime `--spur-*` token overrides via `set_theme_tokens`) and [`dom_custom_style.mjs`](packages/spur-ui-web/dom_custom_style.mjs) (deduplicated scoped `CSSStyleSheet` compiler for `ResponsiveStyle` / `StylePatch`).
- **Lazy Chunks, Islands & Built-in GPU Island:** [`chunks.mjs`](packages/spur-ui-web/chunks.mjs), [`islands.mjs`](packages/spur-ui-web/islands.mjs), [`gpu.mjs`](packages/spur-ui-web/gpu.mjs) (WebGPU-first with WebGL2/WebGL fallback and live telemetry), plus `<canvas>` + WebAudio runtime [`spur_web.mjs`](packages/spur-ui-web/spur_web.mjs).
- **Pure-Spur SPA Bundler & Zero-Dep CLI:** [`manifest.spur`](packages/spur-ui-web/manifest.spur), [`bundler.spur`](packages/spur-ui-web/bundler.spur), [`types.spur`](packages/spur-ui-web/types.spur), [`cli.mjs`](packages/spur-ui-web/cli.mjs) (`init`, `build`, `dev`), and [`dev_server.mjs`](packages/spur-ui-web/dev_server.mjs) (SPA fallback + SSE live-reload).

### 3. Deterministic Mobile Bundlers & Native Shells (`packages/spur-mobile/`)

- **Pure-Spur Bundlers:** [`manifest.spur`](packages/spur-mobile/manifest.spur) & [`bundler.spur`](packages/spur-mobile/bundler.spur) — `MobileAppConfig` validation, XML/C/Swift/Kotlin escaping, MSL 3.1 & SPIR-V magic (`0x07230203`) checks, and deterministic Xcode/MetalKit & Android NDK/Gradle emission (`buildIosBundle`, `buildAndroidBundle`).
- **Native Mobile Shells:** [`packages/spur-mobile/ios/`](packages/spur-mobile/ios) (`SpurBridge.h`, `SpurMetalView.swift`, `spur_ios_bridge.c`, `build_ios.sh`) and [`packages/spur-mobile/android/`](packages/spur-mobile/android) (`spur_android_bridge.h`, `spur_android_bridge.c`, `spur_android_main.c`, `CMakeLists.txt`, `build_android.sh`).

### 4. Examples (`examples/`)

- [`examples/counter_app.spur`](examples/counter_app.spur) — Minimal pure-functional counter with `statCard` + button controls.
- [`examples/todo_app.spur`](examples/todo_app.spur) — Task manager with `searchAndRank`, `progressSummary`, `emptyState`, `kv_set` persistence, and `.txt` export via `cmdDownloadBlob`.
- [`examples/dashboard_app.spur`](examples/dashboard_app.spur) — Multi-route console with `RouteTable`, `navbar`, `heroBanner`, `tabBar`, `dataTable`, `modalDialog`, `alertBanner`, settings form, and live dark/light theme switching.
- [`examples/custom_studio_app.spur`](examples/custom_studio_app.spur) — Interactive Theme & Custom UI Studio demonstrating all 8 `UiTheme` presets, dynamic brand accent overrides via `pageApplyTheme`, sticky frosted-glass header, gradient hero card, responsive 1→2→4 grid of hover-lift cards, crisp SVG icons, and dismissible toast banner.

## CLI Workflow (`packages/spur-ui-web/cli.mjs`)

```bash
# Scaffold a starter Spur UI app (app.spur)
node packages/spur-ui-web/cli.mjs init ./my-app --title "My Spur App"

# Build & atomically stage a static web SPA bundle (index.html, 404.html, _redirects, web-manifest.json, app.wasm, spur-ui-web/*)
node packages/spur-ui-web/cli.mjs build --entry ./my-app/app.spur --stdlib /path/to/spur/stdlib --out ./dist --title "My Spur App"

# Or stage from a prebuilt app.wasm (+ app.wasm.mjs)
node packages/spur-ui-web/cli.mjs build --wasm ./app.wasm --out ./dist --title "My Spur App"

# Start the zero-dependency dev server with SPA fallback and SSE live-reload
node packages/spur-ui-web/cli.mjs dev ./dist --port 4173
```

## Quick Start (`package.spur` + `spur pkg`)

```spur
package my_app "0.1.0"
  entry app::main
  sources ["src"]
  use spur::ui "0.1.0"
end
```

```bash
spur pkg update                    # resolve spur::ui (+ spur::gfx) -> spur.lock
spur pkg install                   # frozen install into ~/.cache/spur/pkg/<sha256>/
spur pkg fork spur::ui             # optional: fork locally into ./forks/spur.ui + record override
```

## Local Verification

```bash
STD="--stdlib=/path/to/spur/stdlib"

# Format checks
spur3 fmt --check src/ui/*.spur packages/spur-ui-web/*.spur packages/spur-mobile/*.spur examples/*.spur

# Typecheck & native Spur test suites
spur3 check --no-hints "$STD" src/ui/*.spur
spur3 test --native "$STD" src/ui/*.spur

spur3 check --no-hints "$STD" packages/spur-ui-web/*.spur
spur3 test --native "$STD" packages/spur-ui-web/*.spur

spur3 check --no-hints "$STD" packages/spur-mobile/*.spur
spur3 test --native "$STD" packages/spur-mobile/*.spur

# Example apps (compiled against non-test src/ui/*.spur)
LIB_SRCS=($(ls src/ui/*.spur | grep -v '_tests\.spur$'))
for ex in examples/*.spur; do
  spur3 check --no-hints "$STD" "${LIB_SRCS[@]}" "$ex"
  spur3 test --native "$STD" "${LIB_SRCS[@]}" "$ex"
done

# Zero-dependency Node 22 web runtime & CLI test suites
node packages/spur-ui-web/tests/cmds_test.mjs
node packages/spur-ui-web/tests/dom_test.mjs
node packages/spur-ui-web/tests/gpu_test.mjs
node packages/spur-ui-web/tests/dev_server_test.mjs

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
| [**`Spur-lang/spur-ui`**](https://github.com/Spur-lang/spur-ui) | **This repo** — Pure-Spur declarative UI framework, zero-dep Web SPA runtime/dev server, routing, and iOS/Android `spur-mobile` bundlers |
| [**`Spur-lang/spur-ai`**](https://github.com/Spur-lang/spur-ai) | Pure-Spur LLM SDK (`spur::ai`) and tensor compute & autograd (`spur::tensor`) |
| [**`Spur-lang/spur-bootstrap`**](https://github.com/Spur-lang/spur-bootstrap) | Frozen Stage-0 Rust seed compiler for reproducible cold bootstrap |

## License

[MIT](./LICENSE)
