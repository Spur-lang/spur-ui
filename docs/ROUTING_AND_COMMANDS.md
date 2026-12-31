# Routing, Events, Commands & Time-Travel Debugging

`spur-ui` keeps URL resolution, navigation history, side effects, and state transitions **100% pure and host-agnostic**—the same Spur app logic drives Web SPAs, Desktop windows, and iOS/Android shells.

---

## 1. Two-Layer Cross-Platform Navigation

### Layer 1 (Shared): `RouteTable` & Safe URLs (`spur::ui::router` + `spur::ui::route`)

Define routes, layouts, lazy WASM chunks, and loop-checked redirects once:

```spur
use spur::ui::route
use spur::ui::router

var routes = routeTableNew("not_found")
let _ = addRoute(edit routes, "home", "/", "main", "")
let _ = addRoute(edit routes, "item", "/items/:id", "main", "items_chunk")
let _ = addRoute(edit routes, "docs", "/docs/*slug", "docs", "docs_chunk")
let _ = addRedirect(edit routes, "/old", "/items/1", true)

let res = resolveRoute(routes, "/items/42?tab=specs#top")
match res.outcome
  case RouteOutcome::Matched(name, layout, chunk)
    let id = routeParam(res, "id")       -- Some("42")
    let tab = routeQuery(res, "tab")     -- Some("specs")
    let _ = res.hash                     -- "top"
  case RouteOutcome::Redirect(toPath, replace)
    pageNavigate(edit page, toPath, replace)
  case RouteOutcome::NotFound(layout)
    -- render 404
end
```

Reverse URLs, query sync, and sanitization:
- **`buildHref(pattern, params, query, hash)`** / **`hrefFor(table, name, params, query, hash)`** — percent-encodes and validates every param, blocking path traversal (`..`) and unsafe schemes.
- **`isSafeHref(raw)`** (`spur::ui::route`) — allows only relative paths, `#hash`, `?query`, `http://`, and `https://` (blocks `javascript:`, `vbscript:`, `data:`, `//`, control bytes).
- **`withQueryParam` / `withoutQueryParam` / `syncQueryCmd(rawUrl, key, value)`** — updates query parameters cleanly (`syncQueryCmd` emits a replace `AppCmd::Navigate`).
- **`chunkForPath(table, rawUrl)`** — pairs with `cmdPrefetchChunk(chunk)` to pre-warm lazy WASM chunks.

### Layer 2 (Platform History): Web/Desktop `UiState` vs Mobile `NavStack` / `TabNav`

Choose the history model that matches your target platform:

- **Web & Desktop linear Back/Forward (`spur::ui::router`):**
  `newRouter`, `registerRoute`, `matchRoute`, and Copy-on-Write `UiState` (`newUiState`, `navigate`, `replaceRoute`, `goBack`, `goForward`, `currentEntry`, `canGoBack`, `canGoForward`).
- **iOS & Android stacks + multi-tab (`spur::ui::nav`):**
  - Single stack: `navStackNew("/")`, `navPush`, `navReplace`, `navPop`, `navPopToRoot`, `navReset`, `navCurrent`, `navDepth`, `navCanPop`.
  - Multi-tab stacks: `tabNavNew("home", "/")`, `tabNavAdd`, `tabNavSwitch` (re-tapping active tab pops to root), `tabNavPush`, `tabNavPop`, `tabNavCurrentPath`, `tabNavActiveName`.
  - System Back dispatch (Android Back / iOS edge swipe): **`handleBack(nav, hasOpenOverlay)`** returns `BackResult(nav, action)` where `action` is `BackAction::ClosedOverlay` → `PoppedStack` → `SwitchedToHomeTab` → `Unhandled`.

---

## 2. All 22 `UiEventKind`s

Events arrive as JSON and decode strictly via `decodeEvent(rawEvent)` (fail-closed on unknown kinds or >16 keys) into `UiEvent(kind, id, value, checked, ok, status)`.

| Group | `UiEventKind`s | `spur::ui::app` Matchers & Parsers |
| --- | --- | --- |
| **User Interaction** | `Click`, `Input`, `Toggle`, `Submit`, `Key`, `Close` | `isClick`, `isInput`, `isToggle`, `isSubmit`, `isKey`, `isClose` |
| **Navigation & Device** | `Route`, `Viewport`, `Back` | `isRoute`, `isViewport` + `spur::ui::viewport::parseViewportJson(ev.value)`, `isBack` |
| **Opt-in Low-Level** *(enable per node via `onScroll`/`onHover`/`onFocus`/`onPointer`)* | `Scroll`, `Hover`, `Focus`, `Pointer` | `isScroll` + `spur::ui::virtual::parseScrollEvent(ev)`, `isHover` (`ev.checked` = entered), `isFocus` (`ev.checked` = focused), `isPointer` + `spur::ui::virtual::parsePointerEvent(ev)` |
| **Async Command Replies** | `Kv`, `Db`, `Http`, `Cookie`, `Clipboard`, `Timer`, `Ws`, `Sse`, `File` | `isKv`, `isHttp`, `isTimer`, `isFile` (check `ev.ok`, `ev.status`, `ev.value`) |

> **Viewport payload:** `parseViewportJson(ev.value)` returns `Viewport(width, height, sizeClass, pointer, safeTop/Bottom/Left/Right, prefersDark, reducedMotion, highContrast)` with helpers `isCompact`, `isExpanded`, `isPortrait`, `isLandscape`, `isTouch`.

---

## 3. All 30 `AppCmd`s & Typed `RpcClient`

Emit commands declaratively on your frame with `pageEmit(edit page, cmd)` (or `pushCmd(edit frame, cmd)`). The host executes them asynchronously after patching the UI and dispatches replies back as `UiEvent`s.

| Group | Commands (`AppCmd` / `cmd*` constructors) | Reply Event |
| --- | --- | --- |
| **Navigation, Title & Meta** | `cmdNavigate(path, replace)`, `cmdTitle(text)`, `cmdSetMeta(key, value)`, `cmdPrefetchChunk(chunk)` | `Route` (on nav) |
| **Storage (KV, IndexedDB, Cookies)** | `cmdKvGet`, `cmdKvSet`, `cmdKvDel`, `cmdDbGet`, `cmdDbPut`, `cmdDbDel`, `cmdDbList`, `cmdCookieGet`, `cmdCookieSet(id, name, val, maxAge)` | `Kv`, `Db`, `Cookie` |
| **HTTP & Typed RPC** | `cmdHttpFetch(id, method, url, body)` | `Http` |
| **Realtime (WebSocket & SSE)** | `cmdWsConnect`, `cmdWsSend`, `cmdWsClose`, `cmdSseConnect`, `cmdSseClose` | `Ws`, `Sse` |
| **UX, Timers, Focus & Shortcuts** | `cmdSetTimeout(id, ms)`, `cmdCancelTimer(id)`, `cmdFocus(id)`, `cmdScrollTo(target, behavior)`, `cmdShortcutAdd(id, combo)`, `cmdShortcutDel(id)`, `cmdClipboardCopy(id, text)` | `Timer`, `Key`, `Clipboard` |
| **Files** | `cmdPickFile(id, accept)`, `cmdDownloadBlob(id, filename, mime, content)` | `File` |
| **Theming** | `cmdSetTheme(theme)`, `spur::ui::theme::cmdSetThemeTokens(uiTheme)` | — |

### Typed Full-Stack RPC (`spur::ui::rpc`)

Build correlated JSON-RPC requests over `HttpFetch` or `WsSend` with automatic envelope parsing (`{ "ok": true, "data": ... }` / `{ "ok": false, "error": { "code", "message", "status" } }`):

```spur
use spur::ui::rpc

var client = rpcClientNew("/api/rpc")
let call = rpcCallCmd(edit client, "users.create", "{\"name\":\"Ada\"}")
pageEmit(edit page, call.cmd)

-- Later in spurAppEvent:
if rpcMatches(ev, pendingRequestId)
  match rpcDecodeEvent(ev)
    case Ok(resp)
      -- resp.dataJson, resp.status
    case Err(err)
      -- err.code, err.message, err.status
  end
end
```

Also available: `rpcGetCmd(edit client, procedure, query)` and `rpcWsSendCmd(connId, requestId, procedure, payloadJson)`.

---

## 4. Time-Travel Debugging (`spur::ui::devtools`)

Because every transition is `(stateBefore, eventJson) -> (stateAfter, cmds)`, `DevTimeline` gives you Copy-on-Write time-travel recording, stepping, jumping, and deterministic JSON session export/import:

```spur
use spur::ui::devtools

var tl = timelineNew(initialState, 500)
tl = timelineRecord(tl, rawEvent, nextState, listLength(frame.cmds))

-- Step backward / forward or jump to any index (-1 = initialState)
match timelineStepBack(tl)
  case Ok(prevTl)
    let restored = timelineCurrentState(prevTl)
  case Err(_)
    let _ = 0
end

-- Export a bug report and replay it in a unit test
let dump = timelineExportJson(tl)
let replayed = timelineImportJson(dump)
```

Full API: `timelineNew`, `timelineRecord`, `timelineCurrentState`, `timelineLen`, `timelineCanStepBack`, `timelineCanStepForward`, `timelineStepBack`, `timelineStepForward`, `timelineJump`, `timelineExportJson`, `timelineImportJson`.
