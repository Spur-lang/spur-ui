# Styling, Layout & Theming

`spur-ui` separates **semantic theming** (`UiTheme`), **fast structural tokens** (`UiStyle`), and **typed custom styles** (`StylePatch` + `ResponsiveStyle`). Every style value is plain Spur data compiled into deduplicated, allowlisted `.spur-x-<hash>` rules—no raw CSS strings, no cascade wars, and no `innerHTML`.

---

## 1. Neutral Default Theme & Programmatic `UiTheme`

Out of the box, `spur-ui-web` ships with a **neutral modern dark/light palette** (`apollo.css` + `apollo_theme.css`)—warm Apollo styling is strictly opt-in.

To customize every color, font stack, radius scale (`"sharp"` | `"default"` | `"rounded"` | `"pill"`), and density (`"compact"` | `"default"` | `"comfortable"`) at runtime, build a `UiTheme` in `spur::ui::theme` and emit it via `pageApplyTheme(edit page, theme)` (which emits `cmdSetThemeTokens(theme)`):

| Preset (`spur::ui::theme`) | Appearance |
| --- | --- |
| `themeNeutralDark()` / `themeNeutralLight()` | Clean modern neutral defaults |
| `themeMidnight()` | Deep indigo dark with cyan accent |
| `themeForest()` | Emerald dark with lime accent |
| `themeRose()` | Warm plum dark with rose accent |
| `themeHighContrast()` | Pure black/white with high-visibility borders & focus |
| `themeApolloDark()` / `themeApolloLight()` | Opt-in warm terracotta/parchment palette |
| `themeEmpty()` | Sparse override (only set the fields you want to change) |

### Custom Brand Theme + Safe Webfont Loading

`themeWithFont` validates font stacks (`isValidFontStack`) and restricts `fontUrl` (`isValidFontUrl`) to `https://fonts.googleapis.com/...`, `https://fonts.bunny.net/...`, or safe local `./*.css` / `/*.css` paths (blocking traversal and injection):

```spur
use spur::ui::app
use spur::ui::theme

var brand = themeNeutralDark()
brand.primary = "#06b6d4"
brand.accent = "#a855f7"
brand.radiusScale = "rounded"
brand = themeWithFont(
  brand,
  "\"Plus Jakarta Sans\", system-ui, sans-serif",
  "https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;600;700&display=swap",
)
pageApplyTheme(edit page, brand)
```

For quick dark/light switching without changing tokens, call `pageTheme(edit page, "dark")` or `pageTheme(edit page, "light")` (`cmdSetTheme`).

---

## 2. Two-Tier Styling: `UiStyle` vs `StylePatch` & `ResponsiveStyle`

### Tier 1 — 14 Fast `UiStyle` Tokens (`spur::ui`)

Every primitive takes a `UiStyle` record for common structure (`defaultStyle()`, `cardStyle()`, `glassCardStyle()`, `pillStyle()`, `buttonPrimaryStyle()`, `buttonGhostStyle()`, `codeBlockStyle()`, `pageContainerStyle()`):

- `tone`: `Tone` (`Default`, `Muted`, `Accent`, `Teal`, `Ochre`, `Danger`, `Success`)
- `surface`: `Surface` (`Unset`, `Bare`, `Card`, `Glass`, `Elevated`, `Code`, `Pill`)
- `pad`, `gap`: `Space` (`Unset`, `Zero`, `Xs`, `Sm`, `Md`, `Lg`, `Xl`)
- `radius`: `Radius` (`Unset`, `Square`, `Sm`, `Md`, `Lg`, `Full`)
- `align`: `Align` (`Start`, `Center`, `End`, `Stretch`) · `justify`: `Justify` (`Start`, `Center`, `End`, `Between`)
- `size`: `TextSize` (`Xs`..`Xl3`) · `weight`: `FontWeight` (`Normal`, `Medium`, `Semibold`, `Bold`)
- `cols` (`0..12`), `grow`, `wrap`, `mono`, `maxW` (`MaxWidth::Unbounded`, `Sm`, `Md`, `Lg`, `Xl`, `Full`)

`spur::ui::kit` provides pipeable setters (`stylePad`, `styleGap`, `styleTone`, `styleSurface`, `styleRadius`, `styleAlign`, `styleJustify`, `styleText`, `styleMaxW`, `styleCols`, `styleGrow`, `styleWrap`, `styleMono`).

### Tier 2 — Full 60+ Property `StylePatch` & `ResponsiveStyle` (`spur::ui`)

Attach full visual, box, layout, typography, transform, and motion control to any node with `setPatch(edit tree, nodeId, patch)` or `setCustomStyle(edit tree, nodeId, rs)`:

- **Colors (`UiColor`):** `colorHex("#3b82f6")`, `colorRgb(r, g, b)`, `colorRgba(r, g, b, aPct)`, `colorToken("surface-raised")` (resolves allowlisted `var(--spur-*)` tokens).
- **Lengths (`UiLength`):** `lenPx(n)`, `lenRem(n)`, `lenRemDec(1, 5)` (`1.5rem`), `lenPct(n)`, `lenVw(n)`, `lenVh(n)`, `lenDvh(n)`, `lenAuto()`, `lenFit()`.
- **Visuals:** `sxBg`, `sxFg`, `sxBorder`, `sxShadow` (`NoShadow`, `Xs`, `Sm`, `Md`, `Lg`, `Xl`, `Inner`, `Glow`), `sxOpacity`, `sxBlur`, `sxBackdropBlur`, `sxRadiusPx`.
- **Sizing & Spacing:** `sxWidth`, `sxHeight`, `sxSize`, `sxMinMax`, `sxAspect` (`Square`, `Standard`, `Classic`, `Wide`, `Ultrawide`), `sxPadXY`, `sxPadSides`, `sxMargin`, `sxMarginXY`, `sxMarginSides`, `sxGapPx`.
- **Layout & Position:** `sxDisplay` (`Hidden`, `Block`, `FlexRow`, `FlexCol`, `Grid`), `sxCols`, `sxColSpan`, `sxRowSpan`, `sxPosition`, `sxStickyTop`, `sxZ`, `sxOverflow`, `sxShrink`, `sxContainer`.
- **Typography:** `sxTextAlign`, `sxFontPx`, `sxLineHeight`, `sxTrack`, `sxLineClamp`, `sxTruncate`, `sxItalic`, `sxUnderline`, `sxUppercase`.
- **Interaction & Motion:** `sxCursor`, `sxTransition` (`NoTransition`, `Fast`, `Normal`, `Slow`, `Spring`), `sxAnimate`, `sxAnimDelay`, `sxStagger`, `sxScale`, `sxTranslate`, `sxRotate`.
- **States & Breakpoints (`ResponsiveStyle`):** `rsOf(base)`, `rsHover`, `rsFocus`, `rsActive`, `rsSm` (`640px`), `rsMd` (`768px`), `rsLg` (`1024px`), `rsXl` (`1280px`), plus `sxHoverLift(base)`.

---

## 3. Style Sharing & Composition (Zero Cascade Wars)

Instead of CSS specificity battles, styles are plain Spur values composed deterministically left-to-right (later non-unset fields win):

- **`mergePatch(base: StylePatch, over: StylePatch) returns StylePatch`**
- **`composePatches(patches: List<StylePatch>) returns StylePatch`**
- **`mergeStyle(base: ResponsiveStyle, over: ResponsiveStyle) returns ResponsiveStyle`** — merges `base`, `hover`, `focus`, `active`, `sm`/`md`/`lg`/`xl`, and concatenates custom `rules`.
- **`composeStyles(styles: List<ResponsiveStyle>) returns ResponsiveStyle`**

```spur
use spur::ui

function surfaceBase() returns ResponsiveStyle effects [alloc]
do
  var p = sxBg(sxEmpty(), colorToken("surface"))
  p = sxBorder(p, 1, UiBorderStyle::Solid, colorToken("border"))
  p = sxRadiusPx(sxPadXY(p, lenPx(16), lenPx(12)), 12)
  return rsOf(p)
end

function interactiveAccent() returns ResponsiveStyle effects [alloc]
do
  let hov = sxBorder(sxBg(sxEmpty(), colorToken("surface-raised")), 1, UiBorderStyle::Solid, colorToken("primary"))
  return rsHover(rsOf(sxTransition(sxCursor(sxEmpty(), UiCursor::Pointer), UiTransition::Fast)), hov)
end

-- Clean variant composition—last argument wins cleanly on any overlapping field
let cardStyleRs = mergeStyle(surfaceBase(), interactiveAccent())
```

Built-in starter components also offer `*With` variants (`cardWith`, `buttonWith`, `modalWith`, `navbarWith`, `heroWith`, `statCardWith`, `alertWith`, `tabBarWith`, `dataTableWith`) in `spur::ui::components` that accept a `ResponsiveStyle`.

---

## 4. Total Responsive Control: Custom `MediaQuery` & Container Queries

Beyond `sm`/`md`/`lg`/`xl`, attach arbitrary conditional rules with `rsWhen(rs, query, patch)` or the dedicated helpers (up to 32 rules per node):

| `MediaQuery` Variant | Helper (`spur::ui`) | Compiled CSS / Native Engine Rule |
| --- | --- | --- |
| `MinWidth(px)` | `rsMinWidth(rs, px, p)` | `@media (min-width: <px>px)` |
| `MaxWidth(px)` | `rsMaxWidth(rs, px, p)` | `@media (max-width: <px>px)` |
| `WidthBetween(minPx, maxPx)` | `rsWidthBetween(rs, min, max, p)` | `@media (min-width: ...) and (max-width: ...)` |
| `ContainerMin(px)` | `rsContainerMin(rs, px, p)` | `@container (min-width: <px>px)` |
| `ContainerMax(px)` | `rsContainerMax(rs, px, p)` | `@container (max-width: <px>px)` |
| `Touch` / `Mouse` | `rsTouch` / `rsMouse` | `@media (pointer:coarse)` / `(pointer:fine)` |
| `Portrait` / `Landscape` | `rsPortrait` / `rsLandscape` | `@media (orientation:portrait)` / `(landscape)` |
| `PrefersDark` / `PrefersLight` | `rsPrefersDark` / `rsPrefersLight` | `@media (prefers-color-scheme:dark/light)` |
| `ReducedMotion` | `rsReducedMotion` | `@media (prefers-reduced-motion:reduce)` |
| `HighContrast` | `rsHighContrast` | `@media (prefers-contrast:more)` |

Mark any parent as a CSS container query root with **`sxContainer(patch)`** (`container-type: inline-size`):

```spur
-- Parent container
let wrap = box(edit tree, defaultStyle())
let _ = setPatch(edit tree, wrap, sxContainer(sxFillWidth(sxEmpty())))

-- Child adapts to its parent's width, not just the viewport
var childRs = rsOf(sxDisplay(sxEmpty(), UiDisplay::FlexCol))
childRs = rsContainerMin(childRs, 480, sxDisplay(sxEmpty(), UiDisplay::FlexRow))
childRs = rsTouch(childRs, sxPadXY(sxEmpty(), lenPx(16), lenPx(14)))
```

---

## 5. CSS-Baggage-Free Intent Helpers (`spur::ui::layout`)

`spur::ui::layout` eliminates ad-hoc `z-index: 99999`, `100vh` mobile bugs, and boilerplate wrappers:

- **Semantic Stacking (`Layer`):** `sxLayer(p, Layer::Base)` (`0`), `Sticky` (`20`), `Dropdown` (`40`), `Overlay` (`60`), `Modal` (`80`), `Toast` (`100`).
- **Intent Sizing:** `sxFillWidth`, `sxFillHeight`, `sxFill` (`100% × 100%`), `sxFullScreen` (`100% × 100dvh`), `sxHug` (`fit-content`), `sxFixed(p, w, h)`, `sxSquare(p, px)`.
- **Surface & Interaction Recipes:** `sxFrostedGlass`, `sxGlassSurface`, `sxInteractiveCard()`, `sxInteractiveButton()`.
- **Responsive Helpers:** `rsHideOnMobile`, `rsShowOnMobileOnly`, `rsStackToRow`, `rsResponsiveCols`, `responsiveGrid(edit tree, 1, 2, 4, Space::Md, cards)`, `responsiveStack(edit tree, Space::Md, kids)`.
- **Ready Wrappers:** `stickyHeader(edit tree, nav)`, `styledBox`, `styledCard`, `styledButton`, `styledText`, `toastBanner`.

---

## 6. Creative Polish: Gradients & Reduced-Motion-Safe Animations

### 2-Stop, 3-Stop & Radial Gradients + Text Gradients

```spur
-- 3-stop linear gradient background
var heroBg = sxGradient3(
  sxEmpty(),
  135,
  colorHex("#3b82f6"),
  colorHex("#8b5cf6"),
  colorHex("#ec4899"),
)

-- Radial spotlight background
let glowBg = sxRadialGradient(sxEmpty(), colorRgba(59, 130, 246, 35), colorRgba(9, 9, 11, 0))

-- Gradient-clipped headline text
var titlePatch = sxFontPx(sxEmpty(), 44)
titlePatch = sxGradient(titlePatch, 90, colorHex("#38bdf8"), colorHex("#a855f7"))
titlePatch = sxTextGradient(titlePatch)
```

### Declarative `UiAnimation` & Staggered Entrances

Available presets: `UiAnimation::FadeIn`, `SlideUp`, `SlideDown`, `ScaleIn`, `Float`, `Pulse`.

```spur
for i in 0..listLength(cards)
  var anim = sxAnimate(sxEmpty(), UiAnimation::SlideUp)
  anim = sxStagger(anim, i, 60) -- 0ms, 60ms, 120ms, ...
  let _ = setPatch(edit tree, listGet(cards, i), anim)
end
```

`apollo_utils.css` automatically collapses animation and transition durations (`0.01ms`) whenever `@media (prefers-reduced-motion: reduce)` is active—no extra app code required.
