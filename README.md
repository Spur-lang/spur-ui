# `spur-ui` — Unified Cross-Platform UI & Routing Framework for Spur

`spur-ui` is the official UI, navigation, and mobile-packaging framework for the [Spur](https://github.com/Spur-lang/spur) programming language, built on top of [`spur-gfx`](https://github.com/Spur-lang/spur-gfx) for Web, Desktop, and Mobile targets.

## Architecture & Modules

| Path | Namespace | Description |
| --- | --- | --- |
| [`src/ui/router.spur`](src/ui/router.spur) | `spur.ui.router` | Pure-Spur URL/screen router (static, `:param`, and `*wildcard` segments, query string parsing) and Copy-on-Write (`CoW`) navigation & UI state history model. |
| [`packages/spur-mobile/`](packages/spur-mobile) | `packages.spur_mobile.*` | Deterministic iOS (MetalKit / Metal 3) and Android (NDK / Vulkan 1.3) project bundlers, `SpurMetalView.swift`, C11 host bridges, and cross-compile build scripts sharing the 48-byte `SpurGpuFrameInput` ABI with `spur-gfx`. |

## Manifest (`package.spur`)

`spur-ui` declares `package spur_ui "0.1.0"` with `use spur::gfx "0.1.0"`, keeping all core UI routing and mobile manifest emitters in pure Spur (`effects [alloc]`, zero `unsafe`).

## Local Development & Verification

Format, typecheck, and run native tests with `spur3`:

```bash
spur3 fmt --check src/ui/*.spur packages/spur-mobile/*.spur
spur3 check --stdlib /path/to/spur/stdlib src/ui/*.spur
spur3 check --stdlib /path/to/spur/stdlib packages/spur-mobile/*.spur
spur3 test --native --stdlib /path/to/spur/stdlib src/ui/*.spur
spur3 test --native --stdlib /path/to/spur/stdlib packages/spur-mobile/*.spur
```

## License

MIT — see [LICENSE](LICENSE).
