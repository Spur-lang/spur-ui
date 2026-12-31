// Opt-in extended event tests (scroll, hover, focus, pointer, data-spur-ev) for spur-ui-web.
import assert from "node:assert/strict";
import { attachDelegatedEvents, patchTree } from "../dom.mjs";
import { normalizeEvent } from "../app_loop.mjs";
import { fire, mount } from "./dom_shim.mjs";

export const cases = [];
const test = (name, fn) => cases.push([name, fn]);

const mkEv = (kind, id, value = "", checked = false) => ({ kind, id, value, checked, ok: true, status: 0 });

function withMockRaf(fn) {
  const origRaf = globalThis.requestAnimationFrame;
  const origCancel = globalThis.cancelAnimationFrame;
  const pending = new Map();
  let nextId = 1;
  const cancelled = [];
  globalThis.requestAnimationFrame = (cb) => {
    const id = nextId++;
    pending.set(id, cb);
    return id;
  };
  globalThis.cancelAnimationFrame = (id) => {
    if (pending.delete(id)) cancelled.push(id);
  };
  const flush = () => {
    const entries = [...pending.entries()];
    pending.clear();
    for (const [, cb] of entries) cb();
  };
  try {
    return fn({ pending, cancelled, flush });
  } finally {
    if (origRaf === undefined) delete globalThis.requestAnimationFrame;
    else globalThis.requestAnimationFrame = origRaf;
    if (origCancel === undefined) delete globalThis.cancelAnimationFrame;
    else globalThis.cancelAnimationFrame = origCancel;
  }
}

test("data-spur-ev attribute is set for 1..15 and cleared for 0/absent/out-of-range", () => {
  const { root } = mount();
  let el = patchTree(root, null, {
    k: "col",
    c: [
      { k: "scroll", id: "s1", ev: 1 },
      { k: "box", id: "all", ev: 15 },
      { k: "box", id: "none", ev: 0 },
      { k: "box", id: "too-high", ev: 16 },
      { k: "box", id: "neg", ev: -2 },
    ],
  });
  const [s1, all, none, tooHigh, neg] = el.childNodes;
  assert.equal(s1.getAttribute("data-spur-ev"), "1");
  assert.equal(all.getAttribute("data-spur-ev"), "15");
  assert.equal(none.hasAttribute("data-spur-ev"), false);
  assert.equal(tooHigh.hasAttribute("data-spur-ev"), false);
  assert.equal(neg.hasAttribute("data-spur-ev"), false);

  // Patching removes data-spur-ev when ev returns to 0 / omitted
  el = patchTree(root, el, {
    k: "col",
    c: [
      { k: "scroll", id: "s1" },
      { k: "box", id: "all", ev: 0 },
      { k: "box", id: "none", ev: 6 },
      { k: "box", id: "too-high" },
      { k: "box", id: "neg" },
    ],
  });
  assert.equal(el.childNodes[0].hasAttribute("data-spur-ev"), false);
  assert.equal(el.childNodes[1].hasAttribute("data-spur-ev"), false);
  assert.equal(el.childNodes[2].getAttribute("data-spur-ev"), "6");
});

test("app_loop normalizeEvent accepts scroll, hover, focus, and pointer kinds", () => {
  assert.deepEqual(normalizeEvent({ kind: "scroll", id: "feed", value: "10,500,200" }), mkEv("scroll", "feed", "10,500,200"));
  assert.deepEqual(normalizeEvent({ kind: "hover", id: "card", checked: true }), mkEv("hover", "card", "", true));
  assert.deepEqual(normalizeEvent({ kind: "focus", id: "in", checked: false }), mkEv("focus", "in", "", false));
  assert.deepEqual(normalizeEvent({ kind: "pointer", id: "pad", value: "down,4,8" }), mkEv("pointer", "pad", "down,4,8"));
});

test("scroll opt-in emits immediate without RAF and coalesces via RAF when present", () => {
  const { root } = mount();
  const events = [];
  const el = patchTree(root, null, {
    k: "col",
    c: [
      { k: "scroll", id: "feed", ev: 1 },
      { k: "scroll", id: "plain" },
      { k: "scroll", ev: 1 },
    ],
  });
  const detach = attachDelegatedEvents(root, (e) => events.push(e));
  const [feed, plain, noId] = el.childNodes;
  feed.scrollTop = 120.4;
  feed.scrollHeight = 2400;
  feed.clientHeight = 400;
  plain.scrollTop = 50;
  noId.scrollTop = 50;

  // Immediate fallback (no requestAnimationFrame in node)
  fire(feed, "scroll", { bubbles: false });
  fire(plain, "scroll", { bubbles: false });
  fire(noId, "scroll", { bubbles: false });
  assert.deepEqual(events, [mkEv("scroll", "feed", "120,2400,400")]);

  // With RAF throttling: rapid scroll events coalesce into latest scrollTop
  events.length = 0;
  withMockRaf(({ pending, flush }) => {
    feed.scrollTop = 200;
    fire(feed, "scroll", { bubbles: false });
    feed.scrollTop = 360.7;
    fire(feed, "scroll", { bubbles: false });
    assert.equal(pending.size, 1);
    assert.equal(events.length, 0);
    flush();
    assert.deepEqual(events, [mkEv("scroll", "feed", "361,2400,400")]);
  });

  detach();
  assert.equal(root.listeners.length, 0);
});

test("hover enter/leave ignores internal child crossings and supports nested hover nodes", () => {
  const { root } = mount();
  const events = [];
  const el = patchTree(root, null, {
    k: "col",
    c: [
      {
        k: "box",
        id: "card",
        ev: 2,
        c: [
          { k: "text", text: "Title" },
          { k: "button", id: "inner-btn", text: "Act", ev: 2 },
        ],
      },
      { k: "box", id: "outside" },
    ],
  });
  const detach = attachDelegatedEvents(root, (e) => events.push(e));
  const [card, outside] = el.childNodes;
  const [title, innerBtn] = card.childNodes;

  // Enter card from outside
  fire(title, "mouseover", { relatedTarget: outside });
  assert.deepEqual(events, [mkEv("hover", "card", "", true)]);

  // Move inside card from title to card itself -> no spam!
  fire(title, "mouseout", { relatedTarget: card });
  fire(card, "mouseover", { relatedTarget: title });
  assert.equal(events.length, 1);

  // Move from card into nested opted-in inner-btn -> only inner-btn enters
  fire(card, "mouseout", { relatedTarget: innerBtn });
  fire(innerBtn, "mouseover", { relatedTarget: card });
  assert.deepEqual(events, [
    mkEv("hover", "card", "", true),
    mkEv("hover", "inner-btn", "", true),
  ]);

  // Leave inner-btn back to title inside card -> inner-btn leaves, card stays hovered
  fire(innerBtn, "mouseout", { relatedTarget: title });
  fire(title, "mouseover", { relatedTarget: innerBtn });
  assert.deepEqual(events, [
    mkEv("hover", "card", "", true),
    mkEv("hover", "inner-btn", "", true),
    mkEv("hover", "inner-btn", "", false),
  ]);

  // Leave card to outside -> card leaves
  fire(title, "mouseout", { relatedTarget: outside });
  assert.deepEqual(events.at(-1), mkEv("hover", "card", "", false));

  detach();
  assert.equal(root.listeners.length, 0);
});

test("focusin/focusout emits focus events only for bit-4 opted-in nodes", () => {
  const { root } = mount();
  const events = [];
  const el = patchTree(root, null, {
    k: "col",
    c: [
      { k: "input", id: "email", ev: 4 },
      { k: "input", id: "plain" },
    ],
  });
  const detach = attachDelegatedEvents(root, (e) => events.push(e));
  const [email, plain] = el.childNodes;

  fire(plain, "focusin");
  fire(plain, "focusout");
  fire(email, "focusin");
  fire(email, "focusout");
  assert.deepEqual(events, [
    mkEv("focus", "email", "", true),
    mkEv("focus", "email", "", false),
  ]);

  detach();
  assert.equal(root.listeners.length, 0);
});

test("pointerdown/move/up computes local coordinates, RAF-throttles move, and cleans up on detach", () => {
  const { root } = mount();
  const events = [];
  const el = patchTree(root, null, {
    k: "col",
    c: [
      { k: "box", id: "canvas", ev: 8, c: [{ k: "text", text: "dot" }] },
      { k: "box", id: "plain" },
    ],
  });
  const detach = attachDelegatedEvents(root, (e) => events.push(e));
  const [canvas, plain] = el.childNodes;
  const dot = canvas.childNodes[0];
  canvas.getBoundingClientRect = () => ({ left: 100, top: 50, width: 200, height: 100 });

  fire(plain, "pointerdown", { clientX: 10, clientY: 20 });
  assert.equal(events.length, 0);

  // Event on child bubbles up to opted-in canvas and uses canvas's rect
  fire(dot, "pointerdown", { clientX: 112.4, clientY: 75.6 });
  fire(dot, "pointermove", { clientX: 130, clientY: 80 });
  fire(dot, "pointerup", { clientX: 145, clientY: 90 });
  assert.deepEqual(events, [
    mkEv("pointer", "canvas", "down,12,26"),
    mkEv("pointer", "canvas", "move,30,30"),
    mkEv("pointer", "canvas", "up,45,40"),
  ]);

  // With RAF: multiple pointermoves coalesce to latest, and detach cancels pending RAFs
  events.length = 0;
  withMockRaf(({ pending, cancelled, flush }) => {
    fire(canvas, "pointermove", { clientX: 110, clientY: 60 });
    fire(canvas, "pointermove", { clientX: 125, clientY: 70 });
    assert.equal(pending.size, 1);
    assert.equal(events.length, 0);
    flush();
    assert.deepEqual(events, [mkEv("pointer", "canvas", "move,25,20")]);

    // Pending RAF cancelled on detach so nothing fires after detach
    events.length = 0;
    fire(canvas, "pointermove", { clientX: 150, clientY: 85 });
    assert.equal(pending.size, 1);
    detach();
    assert.equal(cancelled.length, 1);
    assert.equal(pending.size, 0);
    assert.equal(root.listeners.length, 0);
    flush();
    assert.equal(events.length, 0);
  });
});
