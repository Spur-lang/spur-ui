# Spur UI (`Spur-lang/spur-ui`)

[![License: MIT](https://img.shields.io/badge/license-MIT-green)](./LICENSE)

Cross-platform **URL/screen routing (`spur::ui::router`)** and deterministic **`spur-mobile` iOS (MetalKit / Metal 3) & Android (NDK / Vulkan 1.3) app bundlers** for **[Spur](https://spur-lang.org)**, built to pair with [`Spur-lang/spur-gfx`](https://github.com/Spur-lang/spur-gfx).

> **Project status (honest scope):** Today this repository ships the pure-Spur router/history state model and deterministic iOS/Android native-shell bundlers. A declarative UI widget tree, layout engine, and native/DOM widget hosts are **on the roadmap** and have not shipped yet.

Core routing and mobile manifest/bundle emission are **100% pure Spur** (`effects [alloc]`, zero `unsafe`).

## What Ships Today

| Component | Path & Namespace | Status | Details |
| --- | --- | --- | --- |
| **URL & Screen Router + CoW History** | [`src/ui/router.spur`](src/ui/router.spur) (`spur::ui::router`) | **Shipped & tested** | Pure-Spur (`effects [alloc]`, zero `unsafe`) static, `:param`, and `*wildcard` route matching, query-string parsing, and Copy-on-Write `UiState` history (`navigate`, `replaceRoute`, `goBack`, `goForward`, `withTitle`, `currentEntry`). Verified by [`src/ui/router_tests.spur`](src/ui/router_tests.spur). |
| **Deterministic iOS / Android Bundlers** | [`packages/spur-mobile/manifest.spur`](packages/spur-mobile/manifest.spur), [`packages/spur-mobile/bundler.spur`](packages/spur-mobile/bundler.spur) (`packages::spur_mobile::*`) | **Shipped & tested** | Pure-Spur `MobileAppConfig` validation, XML/C/Swift/Kotlin escaping, MSL 3.1 & SPIR-V magic (`0x07230203`) checks, and deterministic Xcode/MetalKit & Android NDK/Gradle project emission (`buildIosBundle`, `buildAndroidBundle`). Verified by [`packages/spur-mobile/mobile_tests.spur`](packages/spur-mobile/mobile_tests.spur). |
| **Native Mobile Host Shells & ABI** | [`packages/spur-mobile/ios/`](packages/spur-mobile/ios), [`packages/spur-mobile/android/`](packages/spur-mobile/android) | **Shipped** | `SpurBridge.h`, `SpurMetalView.swift`, `spur_ios_bridge.c`, `build_ios.sh`, `spur_android_bridge.h`, `spur_android_main.c`, `CMakeLists.txt`, and `build_android.sh`, sharing the 48-byte `SpurGpuFrameInput` C ABI with [`Spur-lang/spur-gfx`](https://github.com/Spur-lang/spur-gfx). |

## Roadmap (Not Yet Shipped)

In line with Spur's [`TENETS.md`](https://github.com/Spur-lang/spur/blob/main/docs/TENETS.md) (explicit `effects [...]`, plain `record`/`choice`/`Fn` composition, no hidden reactive magic) and [`AUDIT_GUIDE.md`](https://github.com/Spur-lang/spur/blob/main/docs/AUDIT_GUIDE.md) (clean boundaries between pure-Spur modules and platform FFI hosts), the following UI framework layers are tracked under track `E1` in [`Spur-lang/spur/docs/ROADMAP.md`](https://github.com/Spur-lang/spur/blob/main/docs/ROADMAP.md):

- [ ] **Declarative Widget Tree & Layout Engine:** Platform-neutral `UiNode` tree, typed styles, layout solver, event dispatch, and explicit `AppCmd` state/effect loop.
- [ ] **Web Host & Dev Workflow:** Keyed zero-`innerHTML` browser DOM host, `spur build --target web --prerender`, and zero-Node `spur dev` live-reload server.
- [ ] **Native Desktop & Mobile Widget Hosts:** SwiftUI, Jetpack Compose, and GPU/HMI `DrawBuf` host adapters layered on top of `spur::ui::router` and `spur-mobile`.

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

## Quick `Router` Example

```spur
use spur::ui::router

function routeDemo() returns Result<String, RouteError> effects [alloc]
do
  var r = newRouter()
  r = try registerRoute(r, RouteDefinition(name: "home", pattern: "/"))
  r = try registerRoute(r, RouteDefinition(name: "user", pattern: "/users/:id"))

  let matched = try matchRoute(r, "/users/42?tab=profile")
  let userId = unwrapOr(lookupParam(matched.params, "id"), "")

  var nav = newUiState("Spur App")
  nav = navigate(nav, matched)                       -- Copy-on-Write navigation history
  return Ok(matched.name + ":" + userId)             -- "user:42"
end
```

## Local Verification

```bash
spur fmt --check src/ui/*.spur packages/spur-mobile/*.spur
spur check --stdlib=/path/to/spur/stdlib src/ui/*.spur
spur check --stdlib=/path/to/spur/stdlib packages/spur-mobile/*.spur
spur test --native --stdlib=/path/to/spur/stdlib src/ui/*.spur
spur test --native --stdlib=/path/to/spur/stdlib packages/spur-mobile/*.spur
```

## 6-Repo Spur Ecosystem

| Repository | Scope |
| --- | --- |
| [**`Spur-lang/spur`**](https://github.com/Spur-lang/spur) | Self-hosted compiler (`spur` / `spur3`), `spur-pkg`, lean core stdlib, pure-Spur runtime, proofs |
| [**`Spur-lang/spur-packages`**](https://github.com/Spur-lang/spur-packages) | 10 official packages (`csv`, `sqlite`, `toml`, `compress`, `archive`, `http2`, `ws`, `dns`, `tls_pq`, `audio`) |
| [**`Spur-lang/spur-gfx`**](https://github.com/Spur-lang/spur-gfx) | 2D/3D GPU engine, live Metal 3 / Vulkan 1.3 / WebGPU bindings, zero-JSPI `spur-web` browser runtime |
| [**`Spur-lang/spur-ui`**](https://github.com/Spur-lang/spur-ui) | **This repo** — Cross-platform routing (`spur::ui::router`) and deterministic iOS/Android `spur-mobile` bundlers (UI widget framework in progress) |
| [**`Spur-lang/spur-ai`**](https://github.com/Spur-lang/spur-ai) | Pure-Spur LLM SDK (`spur::ai`) and tensor compute & autograd (`spur::tensor`; CPU fallback today, GPU kernels in progress) |
| [**`Spur-lang/spur-bootstrap`**](https://github.com/Spur-lang/spur-bootstrap) | Frozen Stage-0 Rust seed compiler for reproducible cold bootstrap (accepts `.spur` & `.sal`) |

## License

[MIT](./LICENSE)
