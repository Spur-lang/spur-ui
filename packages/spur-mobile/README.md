# `spur-mobile` — iOS (MetalKit / Metal 3) & Android (NDK / Vulkan 1.3) Packaging

Mobile packaging package for Spur applications inside `spur-ui`. Emits deterministic, ready-to-build iOS Xcode/MetalKit and Android NDK/Vulkan 1.3 project directories in pure Spur, reusing the native Metal 3 and Vulkan 1.3 drivers in `spur-gfx` and the 48-byte `SpurGpuFrameInput` ABI.

## Package Layout

- `manifest.spur` — `MobileAppConfig`, `MobileOrientation`, `MobileMslShader`, `MobileSpirvShader`, `MobileBundleFile`, strict cross-platform validation, and XML/C/Swift/Kotlin escaping helpers.
- `bundler.spur` — Pure-SPUR deterministic project emitters (`buildIosBundle`, `buildAndroidBundle`).
- `mobile_tests.spur` — VM and native unit tests for iOS/Android bundling, escaping, validation guards, SPIR-V magic checks, and non-GPU configurations.
- `ios/SpurBridge.h` — C99/C11 ABI header linking `libspur_app.a` into MetalKit.
- `ios/SpurMetalView.swift` — `MTKView` / `MTKViewDelegate` host with 60/120fps ProMotion, touch/pinch input forwarding, and G3 Metal 3 `MTLDevice` handoff.
- `ios/build_ios.sh` — Cross-compilation and packaging script for `arm64-apple-ios` and `arm64-apple-ios-simulator`.
- `android/spur_android_bridge.h` — C11 ABI header for Android NDK and Vulkan 1.3 (`VK_KHR_android_surface`) handoff.
- `android/spur_android_main.c` — `android_main` / `ANativeActivity` lifecycle bridge, Vulkan surface creation, and touch/key input forwarding.
- `android/CMakeLists.txt` — CMake build linking prebuilt `libspur_app.a`, `native_app_glue`, `vulkan`, `android`, and `log`.
- `android/build_android.sh` — Cross-compilation and Gradle APK/AAB packaging script for `arm64-v8a` and `x86_64`.

## `MobileAppConfig` Schema & Validation Rules

| Field | Type | Default / Rule |
| --- | --- | --- |
| `appName` | `String` | Non-empty, `<= 128` bytes, no leading/trailing spaces, no `/`, `\`, `..`, or control bytes |
| `bundleId` | `String` | Reverse-DNS (`org.spurlang.demo`), `>= 2` dot segments, each `[A-Za-z][A-Za-z0-9_]*` |
| `version` | `String` | Default `"1.0.0"`; 2 or 3 dot-separated numeric components |
| `minimumIosVersion` | `String` | Default `"16.0"`; dotted version with major `>= 14` |
| `minimumAndroidSdk` | `Int` | Default `29`; `29..45` when `usesGpu` is `true` (Vulkan 1.3), `24..45` otherwise |
| `orientation` | `MobileOrientation` | `OrientationPortrait`, `OrientationLandscape`, or `OrientationAll` |
| `usesGpu` | `Bool` | Default `true`; enables Metal capability / ProMotion on iOS and Vulkan 1.3 feature on Android |
| `mslShaders` | `List<MobileMslShader>` | Unique safe names (`[A-Za-z_][A-Za-z0-9_-]*`), non-empty MSL 3.1 source |
| `spirvShaders` | `List<MobileSpirvShader>` | Unique safe names, 4-byte aligned binary starting with SPIR-V magic `0x07230203` |

## Shared 48-Byte `SpurGpuFrameInput` C ABI

Both `ios/SpurBridge.h` and `android/spur_android_bridge.h` enforce `_Static_assert(sizeof(SpurGpuFrameInput) == 48)` matching `stdlib::gpu::GpuFrameInput` and `packages/spur-web/gpu_input.mjs`:

| Offset | Field | Type | Notes |
| --- | --- | --- | --- |
| `0` | `time_seconds` | `float` | Monotonic elapsed seconds since window/view init |
| `4` | `delta_seconds` | `float` | Clamped frame delta (`>= 1/240` s) |
| `8` | `width` | `int32_t` | Drawable / surface width in pixels (`>= 1`) |
| `12` | `height` | `int32_t` | Drawable / surface height in pixels (`>= 1`) |
| `16` | `pointer_horizontal` | `float` | Normalized touch X in `[0.0, 1.0]` |
| `20` | `pointer_vertical` | `float` | Normalized touch Y in `[0.0, 1.0]` |
| `24` | `pointer_down` | `uint32_t` | `1` while primary touch is active, `0` otherwise |
| `28` | `key_code` | `int32_t` | Hardware / Android key code (`0` when released) |
| `32` | `gamepad_horizontal` | `float` | Pinch scale delta (iOS) or gamepad axis X |
| `36` | `gamepad_vertical` | `float` | Gamepad axis Y |
| `40` | `frame_index` | `int32_t` | Monotonic frame counter |
| `44` | `reserved_flags` | `uint32_t` | Zero-initialized alignment padding |

## Building iOS (`build_ios.sh`)

```bash
./packages/spur-mobile/ios/build_ios.sh \
  --entry app/main.spur \
  --app-name SpurFluidDemo \
  --bundle-id org.spurlang.fluid_demo \
  --min-ios 16.0 \
  --target xcframework \
  --sign adhoc
```

Pass `--sign developer --identity "Apple Distribution: ..."` (or `APPLE_SIGNING_IDENTITY`) for App Store / Developer ID signing, or `--target app` to link `SpurMetalView.swift` and `libspur_app.a` into a `.app` bundle.

## Building Android (`build_android.sh`)

```bash
ANDROID_NDK_HOME=/path/to/android-ndk \
./packages/spur-mobile/android/build_android.sh \
  --entry app/main.spur \
  --abi all \
  --min-sdk 29 \
  --format aab \
  --release
```

Cross-compiles `aarch64-linux-android29` (`arm64-v8a`) and `x86_64-linux-android29` (`x86_64`) LLVM IR into `libspur_app.a`, copies `.spv` shaders into `app/src/main/assets/shaders/`, and builds an APK or Play Store AAB via Gradle.
