# Getting Started with `spur-ui`

`spur-ui` is a cross-platform UI framework built around **composable, headless pure-data primitives** (`UiTree`, `StylePatch`/`ResponsiveStyle`, `UiTheme`, `UiA11y`, `Viewport`, `RouteTable`, `NavStack`, `AppCmd`, `UiEvent`)—paired with an optional starter layer (`kit`, `components`, `a11y`, `forms`, `table`, `palette`) when you want to ship quickly. You are never locked into pre-styled components or CSS cascade baggage.

Core UI code in `src/ui/` is **100% pure Spur** (`effects [alloc]`, zero `unsafe`, zero browser FFI).

---

## 1. Mental Model: Pure Spur MVU

Every `spur-ui` app is a pure state machine implementing two exported functions:

```text
  initial route ──► spurAppInit(route: String) ──────────────────────► UiFrame JSON
                                                                             │
  host (DOM / native) patches UI + runs AppCmds                              │
         │                                                                   ▼
         └── user & async UiEvents ──► spurAppEvent(state, rawEvent) ──► UiFrame JSON
```

- **`spurAppInit(route: String) returns String`** — initializes state for the starting path and returns an encoded `UiFrame` JSON string (or export `spurAppInitBin(route: String) returns Bytes` + `spurAppEventBin(state: String, rawEvent: String) returns Bytes` with `encodeBinaryFrame` from `spur::ui::diff` so `mountSpurApp` automatically uses compact `SPBF`/`SPURBP01` binary patching).
- **`spurAppEvent(state: String, rawEvent: String) returns String`** — receives the previous `frame.state` string and a `UiEvent` JSON string, computes the next state, builds a fresh `UiTree` arena, attaches any side-effect `AppCmd`s, and returns the next `UiFrame`.
- **No mutable globals required:** `mountSpurApp` automatically threads `frame.state` back into the next `spurAppEvent` call, making your entire UI deterministic, serializable, and trivially testable under `spur3 test --native`.

---

## 2. 5-Minute Quickstart

### Step 1 — Scaffold a Starter App

```bash
node packages/spur-ui-web/cli.mjs init ./my-app --title "My Spur App"
```

This creates `./my-app/app.spur`.

### Step 2 — Write an Interactive App (~25 lines)

Use `spur::ui::app` (`Page` builder + event matchers) and `spur::ui::kit` / `spur::ui::components`:

```spur
namespace my_app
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

  function spurAppInit(route: String) returns String effects [alloc]
  do
    let _ = route
    return render(0)
  end

  function spurAppEvent(state: String, rawEvent: String) returns String effects [alloc]
  do
    var n = match stdlib::text::parseInt64(state)
      case Ok(v)
        v as Int
      case Err(_)
        0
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

### Step 3 — Build the Static Web SPA Bundle (with Optional SSR)

```bash
# Standard SPA build (compiles to WASM and stages dist/)
node packages/spur-ui-web/cli.mjs build \
  --entry ./my-app/app.spur \
  --stdlib /path/to/spur/stdlib \
  --out ./dist \
  --title "My Spur App"

# Zero-FOUC SSR: execute compiled WASM at build time to prerender HTML + scoped <style data-spur-ssr-sheet="1">
node packages/spur-ui-web/cli.mjs build \
  --entry ./my-app/app.spur \
  --stdlib /path/to/spur/stdlib \
  --prerender --routes /,/docs \
  --out ./dist \
  --title "My Spur App"

# Or inject a prebuilt SSR HTML fragment into #app (sets data-spur-ssr="1")
node packages/spur-ui-web/cli.mjs build \
  --entry ./my-app/app.spur \
  --stdlib /path/to/spur/stdlib \
  --prerender-html ./ssr-fragment.html \
  --out ./dist \
  --title "My Spur App"
```

`build` automatically detects exported Spur UI entrypoints (`spurAppInit`/`spurAppEvent`, `*Bin`, or legacy `salApp*`), passes `--release --size --entry <ns::fn>` to `spur3` for call-graph tree-shaking (~70% smaller WASM), prints raw & gzipped KB sizes, and atomically stages `index.html`, `404.html`, `_redirects`, `web-manifest.json`, `app.wasm`, `app.wasm.mjs`, and `spur-ui-web/*`. Pass repeatable `--entry NS::FN` to override detected entrypoints, `--no-tree-shake` to disable tree-shaking, `--wasm ./app.wasm --loader ./app.wasm.mjs` to stage a prebuilt WASM binary, `--base /subpath/`, `--asset ./public`, or `--fullscreen` for GPU apps.

### Step 4 — Run the Zero-Dependency Dev Server (SSE Live Reload)

```bash
node packages/spur-ui-web/cli.mjs dev ./dist --port 4173
```

`dev` serves `./dist` with SPA fallback routing and an automatic Server-Sent Events (`SSE`) live-reload watcher (pass `--no-reload` to disable).

---

## 3. Headless Testing with `spur::ui::testing`

Because your UI is pure Spur data, you can assert against rendered `UiTree` nodes, text, and emitted `AppCmd`s natively—no browser or DOM mocks needed:

```spur
  use spur::ui::testing

  test "increment updates state and rendered count" effects [alloc]
  do
    var page = pageNew("Counter")
    let root = buildView(edit page, 1)
    let frame = pageFinish(take page, root)

    assertEq(frame.state, "1")
    assert(hasText(frame.tree, "1"))
    assert(isSome(findById(frame.tree, "inc")))
    assert(not hasCmdKind(frame, "navigate"))

    -- Drive spurAppEvent directly with typed event builders
    let nextJson = spurAppEvent("1", clickEventJson("inc"))
    assert(stdlib::text::contains(nextJson, "\"state\":\"2\""))
  end
```

Key helpers in `spur::ui::testing`:

| Category | Functions |
| --- | --- |
| **Tree queries** | `findById`, `findByKey`, `findAllByKind`, `findByText`, `hasText`, `nodeText`, `nodeValue`, `countKind` |
| **Frame / Cmd assertions** | `cmdCount`, `hasNavigateCmd`, `hasCmdKind` |
| **Event JSON builders** | `clickEventJson`, `inputEventJson`, `toggleEventJson`, `submitEventJson`, `routeEventJson`, `keyEventJson`, `timerEventJson`, `closeEventJson`, `fileEventJson`, `httpEventJson`, `kvEventJson`, `viewportEventJson`, `backEventJson`, `scrollEventJson`, `hoverEventJson`, `focusEventJson`, `pointerEventJson` |

---

## 4. Cross-Repo `package.spur` & Local `spur3` Cheat Sheet

`spur-ui/package.spur` uses valid `spur3` TOML, so downstream projects can depend on `spur-ui` via `[dependencies]` with no manual `spur-ui` file lists—and `spur3` can be invoked directly from the `spur-ui` or downstream project CWD (the old `package.spur` CWD workaround is no longer needed):

```toml
# my-app/package.spur
[package]
name = "my_app"
version = "0.1.0"
namespace = "my.app"
sources = ["src/main.spur"]

[dependencies]
spur_ui = { path = "../spur-ui" }
```

```bash
STD="--stdlib=/path/to/spur/stdlib"

# From a downstream app directory (resolves spur-ui via package.spur [dependencies])
spur3 check --no-hints "$STD"
spur3 build --target wasm --release --size "$STD" \
  --entry my::app::spurAppInit --entry my::app::spurAppEvent \
  -o dist/app.wasm

# From inside spur-ui: format, typecheck, and VM tests run directly from CWD
spur3 fmt --check src/ui/*.spur examples/*.spur
spur3 check --no-hints "$STD" src/ui/*.spur src/ui/engine/*.spur
spur3 test --vm "$STD" src/ui/*.spur src/ui/engine/*.spur
# Note: `spur3 test --native` currently hits a `spur3` forked-emit quirk when `package.spur` is in CWD;
# run native tests from outside the package dir (e.g. `(cd /tmp && spur3 test --native "$STD" /path/to/spur-ui/src/ui/*.spur)`).

# Typecheck, test, or build a single example app against library sources
LIB_SRCS=($(ls src/ui/*.spur src/ui/engine/*.spur | grep -v '_tests\.spur$'))
spur3 check --no-hints "$STD" "${LIB_SRCS[@]}" examples/counter_app.spur
spur3 test --native "$STD" "${LIB_SRCS[@]}" examples/counter_app.spur
spur3 build --target wasm --release --size "$STD" \
  --entry examples::counter::spurAppInit --entry examples::counter::spurAppEvent \
  -o dist/app.wasm "${LIB_SRCS[@]}" examples/counter_app.spur
```

---

## Where to Go Next

- **[Styling & Theming](STYLING_AND_THEMING.md)** — `UiTheme` presets, `StylePatch`/`ResponsiveStyle` composition, custom `MediaQuery` rules, layout recipes, gradients, and animations.
- **[Accessibility & Controls](ACCESSIBILITY_AND_CONTROLS.md)** — Headless `UiA11y`, forms & masks, tables, virtual lists, `DataGrid`, `CommandPalette`, drag-and-drop, rich text, and SVGs.
- **[Routing & Commands](ROUTING_AND_COMMANDS.md)** — `RouteTable`, `UiState` vs `NavStack`/`TabNav`, all 22 `UiEventKind`s, all 30 `AppCmd`s, typed `RpcClient`, and `DevTimeline` time-travel debugging.
- **[Architecture & Hosts](ARCHITECTURE_AND_HOSTS.md)** — Wire JSON & WASM heap ABI, `SPURBP01` binary patching, SSR hydration, GPU/`spur-gfx` islands, cross-platform layout engine, and iOS/Android `spur-mobile`.
