// WAI-ARIA validation, DOM id syncing, navKeys, modal Tab focus trap, and dismissOutside tests.
import assert from "node:assert/strict";
import { ALLOWED_ARIA_ROLES, applyA11y, attachDelegatedEvents, patchTree } from "../dom.mjs";
import { fire, mount } from "./dom_shim.mjs";

export const cases = [];
const test = (name, fn) => cases.push([name, fn]);

const ev = (kind, id, value = "", checked = false) => ({ kind, id, value, checked, ok: true, status: 0 });

test("a11y: all 23 roles, tri-state/boolean flags, live/hasPopup, IDREFs, tabindex, DOM id syncing", () => {
  assert.equal(ALLOWED_ARIA_ROLES.size, 23);
  const expectedRoles = [
    "combobox", "listbox", "option", "menu", "menuitem", "tablist", "tab", "tabpanel",
    "switch", "alert", "status", "dialog", "tooltip", "region", "search", "navigation",
    "progressbar", "group", "table", "grid", "row", "columnheader", "gridcell",
  ];
  for (const r of expectedRoles) assert.equal(ALLOWED_ARIA_ROLES.has(r), true, r);

  const { doc, root } = mount();
  const tree = patchTree(root, null, {
    k: "col",
    id: "plain-root",
    c: [
      {
        k: "input",
        id: "combo-input",
        value: "",
        a11y: {
          role: "combobox",
          expanded: true,
          hasPopup: "listbox",
          controls: "combo-list",
          activeDescendant: "opt-1",
          describedBy: "hint-1  hint-2",
          labelledBy: "lbl-1",
          invalid: true,
          required: true,
          tabIndex: 0,
          navKeys: true,
        },
      },
      {
        k: "col",
        id: "combo-list",
        a11y: { role: "listbox", dismissOutside: true, tabIndex: -1 },
        c: [
          { k: "box", id: "opt-1", a11y: { role: "option", selected: true } },
          { k: "box", id: "opt-2", a11y: { role: "option", selected: false } },
        ],
      },
      {
        k: "button",
        id: "mute-btn",
        text: "Mute",
        a11y: { role: "switch", pressed: false, checked: true },
      },
      {
        k: "box",
        id: "toast-1",
        a11y: { role: "status", live: "polite" },
      },
      {
        k: "box",
        id: "modal-1",
        a11y: { role: "dialog", modal: true, live: "assertive", hasPopup: "dialog" },
      },
      { k: "box", id: "empty-a11y", a11y: {} },
    ],
  });

  // Non-a11y and empty-a11y elements remain untouched (no DOM `id` synced).
  assert.equal(tree.hasAttribute("id"), false);
  const [combo, list, mute, toast, modal, emptyA11y] = tree.childNodes;
  assert.equal(emptyA11y.hasAttribute("id"), false);

  // Combobox attributes + DOM id resolution via getElementById.
  assert.equal(combo.getAttribute("id"), "combo-input");
  assert.equal(combo.getAttribute("role"), "combobox");
  assert.equal(combo.getAttribute("aria-expanded"), "true");
  assert.equal(combo.getAttribute("aria-haspopup"), "listbox");
  assert.equal(combo.getAttribute("aria-controls"), "combo-list");
  assert.equal(combo.getAttribute("aria-activedescendant"), "opt-1");
  assert.equal(combo.getAttribute("aria-describedby"), "hint-1 hint-2");
  assert.equal(combo.getAttribute("aria-labelledby"), "lbl-1");
  assert.equal(combo.getAttribute("aria-invalid"), "true");
  assert.equal(combo.getAttribute("aria-required"), "true");
  assert.equal(combo.getAttribute("tabindex"), "0");
  assert.equal(combo.getAttribute("data-spur-nav-keys"), "1");
  assert.equal(combo.hasAttribute("data-spur-dismiss-outside"), false);

  assert.equal(doc.getElementById(combo.getAttribute("aria-controls")), list);
  assert.equal(doc.getElementById(combo.getAttribute("aria-activedescendant")), list.childNodes[0]);

  assert.equal(list.getAttribute("role"), "listbox");
  assert.equal(list.getAttribute("data-spur-dismiss-outside"), "1");
  assert.equal(list.getAttribute("tabindex"), "-1");
  assert.equal(list.childNodes[0].getAttribute("aria-selected"), "true");
  assert.equal(list.childNodes[1].getAttribute("aria-selected"), "false");

  assert.equal(mute.getAttribute("role"), "switch");
  assert.equal(mute.getAttribute("aria-pressed"), "false");
  assert.equal(mute.getAttribute("aria-checked"), "true");

  assert.equal(toast.getAttribute("role"), "status");
  assert.equal(toast.getAttribute("aria-live"), "polite");

  assert.equal(modal.getAttribute("role"), "dialog");
  assert.equal(modal.getAttribute("aria-modal"), "true");
  assert.equal(modal.getAttribute("aria-live"), "assertive");
  assert.equal(modal.getAttribute("aria-haspopup"), "dialog");

  // Every allowlisted role applies via direct `applyA11y`.
  const probe = doc.createElement("div");
  for (const r of expectedRoles) {
    applyA11y(probe, { id: "probe", a11y: { role: r } });
    assert.equal(probe.getAttribute("role"), r);
  }
});

test("a11y: stale attribute and synced DOM id cleanup on re-patch", () => {
  const { root } = mount();
  const el = patchTree(root, null, {
    k: "box",
    id: "widget-1",
    a11y: {
      role: "menu",
      expanded: true,
      selected: false,
      pressed: true,
      checked: false,
      invalid: true,
      required: true,
      modal: true,
      live: "assertive",
      hasPopup: "menu",
      controls: "target-1",
      activeDescendant: "item-1",
      describedBy: "d1 d2",
      labelledBy: "l1",
      tabIndex: 0,
      navKeys: true,
      dismissOutside: true,
    },
  });
  assert.equal(el.getAttribute("id"), "widget-1");
  assert.equal(el.getAttribute("role"), "menu");
  assert.equal(el.getAttribute("aria-expanded"), "true");

  // Update a subset: dropped attributes are removed, changed ones update.
  patchTree(root, null, {
    k: "box",
    id: "widget-2",
    a11y: { role: "tabpanel", expanded: false, invalid: false, modal: false, navKeys: false },
  });
  assert.equal(el.getAttribute("id"), "widget-2");
  assert.equal(el.getAttribute("role"), "tabpanel");
  assert.equal(el.getAttribute("aria-expanded"), "false");
  for (const removed of [
    "aria-selected", "aria-pressed", "aria-checked", "aria-invalid", "aria-required", "aria-modal",
    "aria-live", "aria-haspopup", "aria-controls", "aria-activedescendant", "aria-describedby",
    "aria-labelledby", "tabindex", "data-spur-nav-keys", "data-spur-dismiss-outside",
  ]) {
    assert.equal(el.hasAttribute(removed), false, `expected ${removed} removed`);
  }

  // Clear `a11y` completely: all remaining ARIA attrs + synced DOM `id` are removed.
  patchTree(root, null, { k: "box", id: "widget-2" });
  assert.equal(el.hasAttribute("role"), false);
  assert.equal(el.hasAttribute("aria-expanded"), false);
  assert.equal(el.hasAttribute("id"), false);
  assert.equal(el.getAttribute("data-spur-id"), "widget-2");
});

test("a11y: adversarial validation rejects invalid roles, IDs, tabindex, live, hasPopup, prototype props", () => {
  const { root } = mount();
  const el = patchTree(root, null, {
    k: "box",
    id: "bad; id <script>",
    a11y: {
      role: "script",
      expanded: "true",
      selected: 1,
      pressed: "false",
      checked: null,
      invalid: "true",
      required: 1,
      modal: "yes",
      live: "rude",
      hasPopup: "grid",
      controls: "foo; bar",
      activeDescendant: "<script>",
      describedBy: "ok-id <script>",
      labelledBy: "a".repeat(257),
      tabIndex: 99,
      navKeys: "1",
      dismissOutside: 1,
    },
  });

  for (const attr of [
    "id", "role", "aria-expanded", "aria-selected", "aria-pressed", "aria-checked",
    "aria-invalid", "aria-required", "aria-modal", "aria-live", "aria-haspopup",
    "aria-controls", "aria-activedescendant", "aria-describedby", "aria-labelledby",
    "tabindex", "data-spur-nav-keys", "data-spur-dismiss-outside",
  ]) {
    assert.equal(el.hasAttribute(attr), false, `must reject ${attr}`);
  }

  // Additional boundary checks: 129-char single ID, control chars in ID list, out-of-range tabIndex.
  for (const badTab of [-2, 1, 2, 0.5, Number.NaN, "0", "-1", true, false]) {
    patchTree(root, null, { k: "box", id: "ok", a11y: { tabIndex: badTab } });
    assert.equal(el.hasAttribute("tabindex"), false, `rejects tabIndex=${String(badTab)}`);
  }
  for (const badId of ["", "a".repeat(129), "foo bar", "foo;bar", "foo/bar", "a\nb"]) {
    patchTree(root, null, { k: "box", id: "ok", a11y: { controls: badId, activeDescendant: badId } });
    assert.equal(el.hasAttribute("aria-controls"), false, `rejects controls=${JSON.stringify(badId)}`);
    assert.equal(el.hasAttribute("aria-activedescendant"), false);
  }
  for (const badList of ["", "   ", "ok bad;", "a\nb", "a\tb", `${"a".repeat(129)} ok`, "a ".repeat(130)]) {
    patchTree(root, null, { k: "box", id: "ok", a11y: { describedBy: badList, labelledBy: badList } });
    assert.equal(el.hasAttribute("aria-describedby"), false, `rejects list=${JSON.stringify(badList)}`);
    assert.equal(el.hasAttribute("aria-labelledby"), false);
  }
  for (const badRole of ["button", "link", "application", "presentation", "<img", "__proto__", 42]) {
    patchTree(root, null, { k: "box", id: "ok", a11y: { role: badRole } });
    assert.equal(el.hasAttribute("role"), false, `rejects role=${String(badRole)}`);
  }
  // Inherited prototype properties on a11y object are ignored.
  const inherited = Object.create({ role: "dialog", modal: true });
  inherited.tabIndex = 0;
  patchTree(root, null, { k: "box", id: "ok", a11y: inherited });
  assert.equal(el.hasAttribute("role"), false);
  assert.equal(el.hasAttribute("aria-modal"), false);
  assert.equal(el.getAttribute("tabindex"), "0");
});

test("navKeys: forwards widget keys and preserves cursor typing in editable inputs/textareas", () => {
  const { root } = mount();
  const events = [];
  const tree = patchTree(root, null, {
    k: "col",
    c: [
      {
        k: "col",
        id: "menu-nav",
        a11y: { role: "menu", navKeys: true },
        c: [{ k: "button", id: "item-1", text: "One", a11y: { role: "menuitem" } }],
      },
      {
        k: "col",
        id: "combo-nav",
        a11y: { role: "combobox", navKeys: true },
        c: [
          { k: "input", id: "combo-in", value: "abc" },
          { k: "textarea", id: "combo-ta", value: "xyz" },
        ],
      },
      { k: "input", id: "plain-in", value: "hello" },
      { k: "box", a11y: { role: "listbox", navKeys: true } }, // no id -> no event
    ],
  });
  const detach = attachDelegatedEvents(root, (e) => events.push(e));
  const [menu, combo, plainIn, anonNav] = tree.childNodes;
  const menuItem = menu.childNodes[0];
  const [comboIn, comboTa] = combo.childNodes;

  // All 9 widget keys from a child inside a navKeys container.
  const allKeys = [
    ["ArrowDown", "ArrowDown", true],
    ["ArrowUp", "ArrowUp", true],
    ["ArrowLeft", "ArrowLeft", true],
    ["ArrowRight", "ArrowRight", true],
    ["Home", "Home", true],
    ["End", "End", true],
    [" ", "Space", true],
    ["Escape", "Escape", false],
    ["Enter", "Enter", false],
  ];
  for (const [key, expected, shouldPrevent] of allKeys) {
    const res = fire(menuItem, "keydown", { key });
    assert.equal(res.defaultPrevented, shouldPrevent, `preventDefault for ${key}`);
    assert.deepEqual(events.at(-1), ev("key", "menu-nav", expected));
  }

  // Non-nav keys and IME composition are ignored.
  assert.equal(fire(menuItem, "keydown", { key: "a" }).defaultPrevented, false);
  assert.equal(fire(menuItem, "keydown", { key: "ArrowDown", isComposing: true }).defaultPrevented, false);
  assert.equal(events.length, allKeys.length);

  // Anonymous navKeys container emits nothing.
  fire(anonNav, "keydown", { key: "ArrowDown" });
  assert.equal(events.length, allKeys.length);

  // Editable <input> / <textarea> inside combobox: left/right/home/end/space are NOT hijacked.
  events.length = 0;
  for (const editable of [comboIn, comboTa]) {
    for (const k of ["ArrowLeft", "ArrowRight", "Home", "End", " "]) {
      const res = fire(editable, "keydown", { key: k });
      assert.equal(res.defaultPrevented, false, `does not hijack ${k} in ${editable.tagName}`);
    }
  }
  assert.deepEqual(events, []);

  // Combobox <input> STILL forwards ArrowUp, ArrowDown, Escape, Enter as `key` events.
  for (const [k, prev] of [["ArrowDown", true], ["ArrowUp", true], ["Escape", false], ["Enter", false]]) {
    const res = fire(comboIn, "keydown", { key: k });
    assert.equal(res.defaultPrevented, prev);
  }
  assert.deepEqual(events, [
    ev("key", "combo-nav", "ArrowDown"),
    ev("key", "combo-nav", "ArrowUp"),
    ev("key", "combo-nav", "Escape"),
    ev("key", "combo-nav", "Enter"),
  ]);

  // Plain <input> outside navKeys still emits `submit` on Enter.
  events.length = 0;
  fire(plainIn, "keydown", { key: "Enter" });
  assert.deepEqual(events, [ev("submit", "plain-in", "hello")]);

  detach();
});

test("modal focus trap: Tab / Shift+Tab cycles first <-> last focusable inside aria-modal", () => {
  const { doc, root } = mount();
  const tree = patchTree(root, null, {
    k: "col",
    c: [
      { k: "button", id: "outside-btn", text: "Outside" },
      {
        k: "col",
        id: "modal",
        a11y: { role: "dialog", modal: true, tabIndex: -1 },
        c: [
          { k: "button", id: "disabled-first", text: "Disabled", disabled: true },
          { k: "button", id: "first-btn", text: "First" },
          { k: "link", id: "no-href-link", text: "NoHref" },
          { k: "link", id: "mid-link", href: "/help", text: "Help" },
          { k: "box", id: "non-focusable", a11y: { tabIndex: -1 } },
          { k: "box", id: "focusable-box", a11y: { tabIndex: 0 } },
          { k: "input", id: "last-input", value: "" },
          { k: "button", id: "neg-tab-btn", text: "Skip", a11y: { tabIndex: -1 } },
        ],
      },
      {
        k: "col",
        id: "empty-modal",
        a11y: { role: "dialog", modal: true },
        c: [{ k: "text", text: "No focusables" }],
      },
    ],
  });
  const detach = attachDelegatedEvents(root, () => {});
  const [outsideBtn, modal, emptyModal] = tree.childNodes;
  const [, firstBtn, , midLink, , , lastInput] = modal.childNodes;

  // Tab on last focusable wraps to first focusable (skipping disabled & tabindex=-1).
  lastInput.focus();
  let res = fire(lastInput, "keydown", { key: "Tab" });
  assert.equal(res.defaultPrevented, true);
  assert.equal(doc.activeElement, firstBtn);

  // Shift+Tab on first focusable wraps back to last focusable.
  res = fire(firstBtn, "keydown", { key: "Tab", shiftKey: true });
  assert.equal(res.defaultPrevented, true);
  assert.equal(doc.activeElement, lastInput);

  // Tab on middle focusable does NOT preventDefault (lets native tab advance).
  midLink.focus();
  res = fire(midLink, "keydown", { key: "Tab" });
  assert.equal(res.defaultPrevented, false);

  // Shift+Tab when focus is on the modal container itself (outside focusables) jumps to last.
  modal.focus();
  res = fire(modal, "keydown", { key: "Tab", shiftKey: true });
  assert.equal(res.defaultPrevented, true);
  assert.equal(doc.activeElement, lastInput);

  // Tab when focus is on the modal container itself jumps to first.
  modal.focus();
  res = fire(modal, "keydown", { key: "Tab" });
  assert.equal(res.defaultPrevented, true);
  assert.equal(doc.activeElement, firstBtn);

  // Empty modal prevents Tab from escaping.
  res = fire(emptyModal.firstChild, "keydown", { key: "Tab" });
  assert.equal(res.defaultPrevented, true);

  // Tab outside modal is untouched.
  outsideBtn.focus();
  res = fire(outsideBtn, "keydown", { key: "Tab" });
  assert.equal(res.defaultPrevented, false);

  detach();
});

test("dismissOutside: emits close on outside click, ignores inside click, cleans up on detach", () => {
  const { doc, root } = mount();
  const events = [];
  const tree = patchTree(root, null, {
    k: "col",
    c: [
      { k: "box", id: "backdrop", c: [{ k: "text", text: "Backdrop" }] },
      {
        k: "col",
        id: "popover-1",
        a11y: { role: "menu", dismissOutside: true },
        c: [{ k: "button", id: "pop-item", text: "Action" }],
      },
      {
        k: "col",
        id: "popover-2",
        a11y: { role: "tooltip", dismissOutside: true },
        c: [{ k: "text", text: "Tip" }],
      },
      { k: "box", a11y: { role: "menu", dismissOutside: true } }, // no id -> no close event
    ],
  });
  const detach = attachDelegatedEvents(root, (e) => events.push(e));
  const [backdrop, pop1, pop2] = tree.childNodes;
  const popItem = pop1.childNodes[0];

  // Clicking inside pop1 does NOT emit close for pop1 (but does emit close for pop2 + click for popItem).
  fire(popItem, "click");
  assert.deepEqual(events, [ev("close", "popover-2"), ev("click", "pop-item")]);

  // Clicking directly on pop1 does NOT emit close for pop1.
  events.length = 0;
  fire(pop1, "click");
  assert.deepEqual(events, [ev("close", "popover-2")]);

  // Clicking outside both (sibling inside root) emits close for both pop1 and pop2.
  events.length = 0;
  fire(backdrop.firstChild, "click");
  assert.deepEqual(events, [ev("close", "popover-1"), ev("close", "popover-2")]);

  // Clicking completely outside root (on doc.body) emits close for both.
  events.length = 0;
  fire(doc.body, "click");
  assert.deepEqual(events, [ev("close", "popover-1"), ev("close", "popover-2")]);

  // Detach removes ALL listeners from both root and doc; subsequent clicks emit nothing.
  detach();
  assert.equal(root.listeners.length, 0);
  assert.equal(doc.listeners.length, 0);
  events.length = 0;
  fire(doc.body, "click");
  fire(backdrop, "click");
  assert.deepEqual(events, []);
  assert.equal(pop2.getAttribute("data-spur-dismiss-outside"), "1");
});

test("a11y: syncReferencedA11yIds syncs and cleans up DOM id for plain targets of aria-describedby", () => {
  const { doc, root } = mount();
  patchTree(root, null, {
    k: "col",
    c: [
      { k: "input", id: "email", value: "", a11y: { describedBy: "email-help email-err", invalid: true } },
      { k: "text", id: "email-help", text: "Work email" },
      { k: "text", id: "email-err", text: "Required", a11y: { role: "alert", live: "polite" } },
      { k: "text", id: "unrelated", text: "Plain" },
    ],
  });
  const help = doc.getElementById("email-help");
  const err = doc.getElementById("email-err");
  assert.notEqual(help, null);
  assert.equal(help.textContent, "Work email");
  assert.notEqual(err, null);
  assert.equal(doc.getElementById("unrelated"), null);

  // Removing the describedBy reference cleans up the synced DOM id on the plain helper node.
  patchTree(root, null, {
    k: "col",
    c: [
      { k: "input", id: "email", value: "a@b.c" },
      { k: "text", id: "email-help", text: "Work email" },
      { k: "text", id: "unrelated", text: "Plain" },
    ],
  });
  assert.equal(doc.getElementById("email-help"), null);
});

test("a11y: table/grid roles and aria-sort allowlist, invalid rejection, and stale cleanup", () => {
  const { root } = mount();
  const grid = patchTree(root, null, {
    k: "scroll",
    id: "users-table",
    a11y: { role: "grid", navKeys: true },
    c: [
      {
        k: "row",
        id: "users-header",
        a11y: { role: "row" },
        c: [
          { k: "row", id: "col-0", a11y: { role: "columnheader", sort: "ascending" } },
          { k: "row", id: "col-1", a11y: { role: "columnheader", sort: "descending" } },
          { k: "row", id: "col-2", a11y: { role: "columnheader", sort: "none" } },
          { k: "row", id: "col-3", a11y: { role: "columnheader" } },
        ],
      },
      {
        k: "row",
        id: "row-1",
        a11y: { role: "row", selected: true, tabIndex: 0 },
        c: [
          { k: "row", id: "cell-1", a11y: { role: "gridcell" } },
        ],
      },
      { k: "box", id: "plain-table", a11y: { role: "table" } },
    ],
  });

  assert.equal(grid.getAttribute("role"), "grid");
  assert.equal(grid.getAttribute("data-spur-nav-keys"), "1");
  const [header, row1, plainTable] = grid.childNodes;
  assert.equal(header.getAttribute("role"), "row");
  assert.equal(header.childNodes[0].getAttribute("role"), "columnheader");
  assert.equal(header.childNodes[0].getAttribute("aria-sort"), "ascending");
  assert.equal(header.childNodes[1].getAttribute("aria-sort"), "descending");
  assert.equal(header.childNodes[2].getAttribute("aria-sort"), "none");
  assert.equal(header.childNodes[3].hasAttribute("aria-sort"), false);
  assert.equal(row1.getAttribute("role"), "row");
  assert.equal(row1.getAttribute("aria-selected"), "true");
  assert.equal(row1.getAttribute("tabindex"), "0");
  assert.equal(row1.childNodes[0].getAttribute("role"), "gridcell");
  assert.equal(plainTable.getAttribute("role"), "table");

  // Reject invalid sort values and prototype-inherited sort.
  const col0 = header.childNodes[0];
  for (const badSort of ["asc", "desc", "other", "ASCENDING", "", 1, true, null]) {
    applyA11y(col0, { id: "col-0", a11y: { role: "columnheader", sort: badSort } });
    assert.equal(col0.hasAttribute("aria-sort"), false, `rejects sort=${String(badSort)}`);
  }
  const protoSort = Object.create({ sort: "ascending" });
  protoSort.role = "columnheader";
  applyA11y(col0, { id: "col-0", a11y: protoSort });
  assert.equal(col0.getAttribute("role"), "columnheader");
  assert.equal(col0.hasAttribute("aria-sort"), false);

  // Stale aria-sort cleanup on update and full a11y clear.
  applyA11y(col0, { id: "col-0", a11y: { role: "columnheader", sort: "descending" } });
  assert.equal(col0.getAttribute("aria-sort"), "descending");
  applyA11y(col0, { id: "col-0", a11y: { role: "columnheader" } });
  assert.equal(col0.hasAttribute("aria-sort"), false);
  applyA11y(col0, { id: "col-0", a11y: { role: "columnheader", sort: "ascending" } });
  assert.equal(col0.getAttribute("aria-sort"), "ascending");
  applyA11y(col0, { id: "col-0" });
  assert.equal(col0.hasAttribute("aria-sort"), false);
  assert.equal(col0.hasAttribute("role"), false);
});

test("readOnly on input/textarea and a11y.busy (aria-busy) set, validate, and clear", () => {
  const { root } = mount();
  const tree = patchTree(root, null, {
    k: "col",
    c: [
      { k: "input", id: "ro-in", value: "locked", readOnly: true },
      { k: "textarea", id: "ro-ta", value: "notes", readOnly: true },
      { k: "box", id: "busy-box", a11y: { role: "status", busy: true } },
    ],
  });

  const [inp, ta, busyBox] = tree.childNodes;
  assert.equal(inp.readOnly, true);
  assert.equal(inp.hasAttribute("readonly"), true);
  assert.equal(inp.getAttribute("readonly"), "");
  assert.equal(ta.readOnly, true);
  assert.equal(ta.hasAttribute("readonly"), true);
  assert.equal(ta.getAttribute("readonly"), "");
  assert.equal(busyBox.getAttribute("aria-busy"), "true");

  // Re-patch with readOnly: false / omitted and busy: false -> cleared.
  patchTree(root, null, {
    k: "col",
    c: [
      { k: "input", id: "ro-in", value: "editable", readOnly: false },
      { k: "textarea", id: "ro-ta", value: "editable" },
      { k: "box", id: "busy-box", a11y: { role: "status", busy: false } },
    ],
  });
  assert.equal(inp.readOnly, false);
  assert.equal(inp.hasAttribute("readonly"), false);
  assert.equal(ta.readOnly, false);
  assert.equal(ta.hasAttribute("readonly"), false);
  assert.equal(busyBox.hasAttribute("aria-busy"), false);
  assert.equal(busyBox.getAttribute("role"), "status");

  // Reject non-boolean / prototype-inherited busy and clean up when a11y is removed entirely.
  for (const badBusy of ["true", 1, "1", null, {}]) {
    applyA11y(busyBox, { id: "busy-box", a11y: { busy: badBusy } });
    assert.equal(busyBox.hasAttribute("aria-busy"), false, `rejects busy=${String(badBusy)}`);
  }
  const protoBusy = Object.create({ busy: true });
  protoBusy.role = "status";
  applyA11y(busyBox, { id: "busy-box", a11y: protoBusy });
  assert.equal(busyBox.hasAttribute("aria-busy"), false);

  patchTree(root, null, {
    k: "col",
    c: [
      { k: "input", id: "ro-in", value: "editable", readOnly: "true" },
      { k: "textarea", id: "ro-ta", value: "editable", readOnly: 1 },
      { k: "box", id: "busy-box", a11y: { busy: true } },
    ],
  });
  assert.equal(inp.readOnly, false);
  assert.equal(inp.hasAttribute("readonly"), false);
  assert.equal(ta.readOnly, false);
  assert.equal(ta.hasAttribute("readonly"), false);
  assert.equal(busyBox.getAttribute("aria-busy"), "true");

  patchTree(root, null, {
    k: "col",
    c: [
      { k: "input", id: "ro-in", value: "editable" },
      { k: "textarea", id: "ro-ta", value: "editable" },
      { k: "box", id: "busy-box" },
    ],
  });
  assert.equal(busyBox.hasAttribute("aria-busy"), false);
});
