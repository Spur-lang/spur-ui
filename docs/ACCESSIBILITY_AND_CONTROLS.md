# Accessibility, Controls, Forms & Rich Content

`spur-ui` treats accessibility as a **first-class headless primitive**, not an afterthought locked inside opinionated widgets. Build your own fully accessible Select, Menu, Dialog, Table, or Switch in ~20 lines of pure Spur—or grab the optional starter controls when you want defaults.

---

## 1. Headless WAI-ARIA Primitives (`UiA11y` in `spur::ui`)

Attach typed ARIA metadata to any node with `setA11y(edit tree, nodeId, a11y)`. The web runtime (`dom_a11y.mjs`) strictly allowlists every role and IDREF, cleans up stale attributes on patch, and **automatically syncs real DOM `id` attributes** for `aria-controls`, `aria-activedescendant`, `aria-describedby`, and `aria-labelledby` (even on targets that have no `a11y` block of their own, like helper text).

### Supported `UiA11y` Capabilities

| Feature | Spur API (`spur::ui`) | Notes |
| --- | --- | --- |
| **23 ARIA Roles** | `a11yRole(a, AriaRole::...)` | `Combobox`, `Listbox`, `Option`, `Menu`, `Menuitem`, `Tablist`, `Tab`, `Tabpanel`, `Switch`, `Alert`, `Status`, `Dialog`, `Tooltip`, `Region`, `Search`, `Navigation`, `Progressbar`, `Group`, `Table`, `Grid`, `Row`, `Columnheader`, `Gridcell` |
| **Tri-state flags** | `a11yExpanded`, `a11ySelected`, `a11yPressed`, `a11yChecked` | Emit explicit `"true"` or `"false"`, omitted when `TriState::Unset` |
| **Boolean flags** | `a11yInvalid`, `a11yRequired`, `a11yModal`, `a11yBusy` | `a11yModal(a, true)` enables automatic `Tab`/`Shift+Tab` **focus trapping** in the web host |
| **Live & popup & sort** | `a11yLive` (`Polite`/`Assertive`), `a11yHasPopup` (`Listbox`/`Menu`/`Dialog`/`True`), `a11ySort` (`None`/`Ascending`/`Descending`) | `aria-live`, `aria-haspopup`, `aria-sort` |
| **IDREFs** | `a11yControls`, `a11yActiveDescendant`, `a11yDescribedBy`, `a11yLabelledBy` | Validated safe IDs (`[A-Za-z0-9_:-]`); space-separated lists supported for `describedBy`/`labelledBy` |
| **Focus & Host Behaviors** | `a11yTabIndex(a, 0 \| -1)`, `a11yNavKeys(a, true)`, `a11yDismissOutside(a, true)` | `navKeys` routes `Arrow*`/`Home`/`End`/`Enter`/`Space`/`Escape` as `UiEventKind::Key`; `dismissOutside` emits `UiEventKind::Close` on outside clicks |

### Example: Custom Accessible Switch from Scratch (~20 Lines)

```spur
use spur::ui
use spur::ui::layout

function mySwitch(edit tree: UiTree, id: String, label: String, on: Bool) returns Int effects [alloc]
do
  let btn = button(edit tree, id, "", buttonGhostStyle())
  let _ = setAriaLabel(edit tree, btn, label)
  let _ = setA11y(edit tree, btn, a11yChecked(a11yRole(a11yEmpty(), AriaRole::Switch), on))

  let track = box(edit tree, defaultStyle())
  var tp = sxRadiusPx(sxFixed(sxEmpty(), 44, 24), 999)
  tp = sxBg(tp, if on
    colorToken("primary")
  else
    colorToken("surface-sunken")
  end)
  let _ = setPatch(edit tree, track, tp)
  let _ = addChild(edit tree, btn, track)
  return btn
end
```

For ready-made accessible widgets, `spur::ui::a11y` provides `customSelect`, `combobox`, `customSwitch`, `customField`, `CustomOption`, and `selectNextIndex(current, count, keyName)`.

---

## 2. Forms, Input Attributes, Masking & Validation

### Native Input Controls & Bidirectional Text (`spur::ui`)

- **11 `InputType`s:** `Text`, `Password`, `Email`, `Number`, `Search`, `Url`, `Tel`, `Date`, `Time`, `Range`, `Color` — construct with `inputOf(edit tree, InputType::Email, placeholder, value, style)` or update with `setInputType(edit tree, nodeId, kind)`.
- **Node flags & direction:** `setDisabled(edit tree, node, true)`, `setReadOnly(edit tree, node, true)` (on `Input`/`Textarea`), and `setDir(edit tree, node, TextDir::Rtl)` (`Ltr`, `Rtl`, `Auto`).

### Pure-Spur Input Masking (`spur::ui::mask`)

Format user input deterministically inside `spurAppEvent` with zero regex dependencies (`#` = digit, `A` = letter, `*` = alphanumeric):

- Generic: `applyMask(raw, pattern)`, `stripNonDigits(raw)`, `stripNonAlnum(raw)`
- Presets: `maskPhoneUs`, `maskDateIso` (`####-##-##`), `maskDateUs` (`##/##/####`), `maskCardNumber`, `maskCardExpiry` (`##/##`), `maskZipUs`, `maskCurrency(raw, "$")` (cents-first formatting, e.g. `"123456"` → `"$1,234.56"`).

### Headless Form Validation (`spur::ui::forms`)

`FormState` validates fields with typed `FieldRule`s (`Required`, `MinLen(n)`, `MaxLen(n)`, `Contains(needle)`, `IsEmail`, `IsInt`, `MatchesField(otherName)`) and renders accessible fields via `formFieldView` (which delegates to `customField` with `aria-invalid`, `aria-required`, `aria-describedby`, and a polite `role="alert"` error node):

```spur
use spur::ui::forms

var rules: List<FieldRule> = listNew()
listPush(edit rules, FieldRule::Required)
listPush(edit rules, FieldRule::IsEmail)

var form = formNew()
form = formAddField(form, "email", "Email", "you@example.com", "Used for receipts", rules)
form = formSetValue(form, "email", "ada@spur.dev") -- updates value, marks touched, re-validates dependents
if formIsValid(form)
  -- submit!
else
  form = formTouchAll(form) -- reveal all errors on submit
end
let fieldNode = formFieldView(edit tree, form, "email", rsEmpty())
```

---

## 3. Tables, Virtual Lists, DataGrid, Palette, Toasts & Drag-and-Drop

### Headless Tables & Custom Cells (`spur::ui::table`)

Manage sort, multi-selection, keyboard active row, and scroll offset purely in `TableState` (`tableStateNew`, `tableToggleSort`, `tableToggleRow`, `tableSelectAll`, `tableClearSelection`, `tableAllSelected`, `tableMoveActiveRow`, `tableSetScroll`):

- **ARIA builders (for completely custom table markup):** `tableRootA11y`, `tableHeaderCellA11y` (sets `aria-sort`), `tableRowA11y` (roving `tabIndex` + `aria-selected`), `tableCellA11y`.
- **Custom-cell composable views:** pass any `UiTree` node IDs per cell inside `TableRowView(id, cells)`, build a sticky frosted header with `tableStickyHeaderRow`, rows with `tableNodeRow`, and wrap in `tableScrollable` (supports optional top/bottom virtual spacers).

### O(visible) Infinite-Scroll `virtualList` (`spur::ui::virtual`)

Pair `computeVirtualRange` with `virtualList` (which automatically sets `onScroll` on its `Scroll` container) and `parseScrollEvent`:

```spur
use spur::ui::virtual

let range = computeVirtualRange(100000, 40, 480, scrollTopPx, 4) -- overscan = 4
var visibleRows: List<Int> = listNew()
for i in range.startIndex..range.endIndex
  listPush(edit visibleRows, renderRow(edit tree, i))
end
let listNode = virtualList(edit tree, "feed", 480, range, visibleRows)
```

### Turnkey `DataGrid`, `CommandPalette`, & `ToastQueue`

- **`spur::ui::datagrid`:** `gridStateNew(pageSize)`, `gridToggleSort`, `gridToggleSelect`, `gridSetPage`, `gridFilterAndSort`, `gridWindow`, and `dataGridView(edit tree, "users", state, cols, rows)`.
- **`spur::ui::palette`:** `Cmd+K` command palette (`PaletteCommand`, `PaletteState`, `paletteStateNew`, `paletteOpen`, `paletteClose`, `paletteSetQuery`, `paletteFilter` backed by `spur::ui::search::searchAndRank`, `paletteView`) and auto-capped live toast queue (`ToastEntry`, `ToastQueue`, `toastQueueNew`, `toastPush`, `toastDismiss`, `toastQueueView`).

### Pointer-Driven Drag-and-Drop (`spur::ui::dnd`)

Opt any draggable item into pointer events with `onPointer(edit tree, nodeId)`, parse coordinates with `parsePointerEvent(ev)`, and drive `DragState`:

```spur
use spur::ui::dnd
use spur::ui::virtual

-- Inside spurAppEvent on isPointer(ev, itemId):
match parsePointerEvent(ev)
  case Ok(pos)
    let nextDrag = dragHandlePointer(drag, itemId, "todo", idx, pos, listTopY, 48, listLength(items))
    if pos.phase == "up" and drag.active and drag.overIndex != drag.startIndex
      items = reorderList(items, drag.startIndex, drag.overIndex)
    end
    drag = nextDrag
  case Err(_)
    let _ = 0
end
-- While rendering the dragged item:
if dragIsDragging(drag, itemId)
  let _ = setPatch(edit tree, rowNode, dragOffsetStyle(drag))
end
```

---

## 4. Rich Text, Syntax Highlighting, Icons & Multi-Shape SVGs

- **Inline Rich Text (`spur::ui::rich`):** `richParagraph(edit tree, runs, style)` composes `InlineRun::Plain`, `Bold` (`Strong`), `Italic` (`Em`), `Code` (`InlineCode`), `Link`, and `Toned` (`Span` with `Tone`) inside a `Text` node.
- **Pure-Spur Syntax Highlighting (`spur::ui::rich`):** `highlightCode(edit tree, lang, source)` tokenizes `"spur"`, `"js"`, `"json"`, and `"bash"` into toned `Span` children inside a `Code` block with zero external libraries.
- **12 Crisp 24×24 Vector Icons (`spur::ui::icons`):** `iconSearch`, `iconPlus`, `iconCheck`, `iconClose`, `iconSun`, `iconMoon`, `iconArrowRight`, `iconSparkles`, `iconPalette`, `iconSliders`, `iconLayers`, `iconMenu`, plus generic `icon(edit tree, pathData, sizePx, color)`.
- **Multi-Color / Multi-Shape SVGs (`spur::ui`):** combine `svgPathShape`, `svgCircleShape`, `svgRectShape`, `svgLineShape`, and `svgShapeOpacity` into `svgMulti(edit tree, "0 0 64 64", shapes, defaultStyle())`—every path string is byte-validated (`isValidSvgPath`) before serialization.
