# Spur UI (`Spur-lang/spur-ui`)

[![License: MIT](https://img.shields.io/badge/license-MIT-green)](./LICENSE)

Unified cross-platform **Web / Desktop / Mobile UI & routing framework** plus deterministic **`spur-mobile`** iOS (MetalKit / Metal 3) and Android (NDK / Vulkan 1.3) project bundlers for **[Spur](https://spur-lang.org)**, built over [`Spur-lang/spur-gfx`](https://github.com/Spur-lang/spur-gfx).

Core routing and mobile manifest emission are **100% pure Spur** (`effects [alloc]`, zero `unsafe`).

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

## Modules

| Path | Namespace | Description |
| --- | --- | --- |
| [`src/ui/router.spur`](src/ui/router.spur) | `spur::ui::router` | URL/screen router (static, `:param`, `*wildcard`, query parsing) + Copy-on-Write `UiState` history (`navigate`, `replaceRoute`, `goBack`, `goForward`). |
| [`packages/spur-mobile/`](packages/spur-mobile) | `packages::spur_mobile::*` | Deterministic iOS (MetalKit / Metal 3) & Android (NDK / Vulkan 1.3) project bundlers sharing the 48-byte `SpurGpuFrameInput` ABI with `spur-gfx`. |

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
| [**`Spur-lang/spur-ui`**](https://github.com/Spur-lang/spur-ui) | **This repo** — Cross-platform Web / Desktop / Mobile UI router and `spur-mobile` bundlers |
| [**`Spur-lang/spur-ai`**](https://github.com/Spur-lang/spur-ai) | Pure-Spur LLM SDK (`spur::ai`) and n-dimensional tensor compute & autograd (`spur::tensor`) |
| [**`Spur-lang/spur-bootstrap`**](https://github.com/Spur-lang/spur-bootstrap) | Frozen Stage-0 Rust seed compiler for reproducible cold bootstrap (accepts `.spur` & `.sal`) |

## License

[MIT](./LICENSE)
