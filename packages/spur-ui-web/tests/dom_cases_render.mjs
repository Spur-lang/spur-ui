// Render + keyed reconciliation cases for packages/spur-ui-web/dom.mjs.
import assert from "node:assert/strict";
import { patchTree, UI_KINDS } from "../dom.mjs";
import { createSpaRouter } from "../router.mjs";
import { renderFrameToSsr } from "../ssr.mjs";
import { FakeNode, fire, mount, tags } from "./dom_shim.mjs";

export const cases = [];
const test = (name, fn) => cases.push([name, fn]);

test("initial render of the 17 original UiNode kinds (+5 form kinds in dom_cases_forms)", () => {
  const { root } = mount();
  const mounted = [];
  const tree = { k: "col", s: { gap: "md", pad: 4 }, c: [
    { k: "row", c: [{ k: "text", text: "inline" }] },
    { k: "stack" }, { k: "scroll" }, { k: "grid", s: { cols: 3 } }, { k: "box", s: { surface: "glass" } },
    { k: "text", text: "para", s: { tone: "muted" } },
    { k: "heading", text: "H", level: 9 }, { k: "heading", text: "H", level: 0 }, { k: "heading", text: "H" },
    { k: "button", id: "go", text: "Go", disabled: true },
    { k: "input", id: "q", value: "v", placeholder: "Search" },
    { k: "toggle", id: "t", text: "Dark", checked: true },
    { k: "link", href: "/docs", text: "Docs" },
    { k: "code", text: "let x = 1" }, { k: "badge", text: "new" },
    { k: "image", src: "https://cdn.test/a.png", alt: "A" },
    { k: "island", id: "isl", island: "chart", chunk: "/c/chart.js" },
    { k: "spacer" },
  ] };
  assert.equal(UI_KINDS.length, 27);
  const el = patchTree(root, null, tree, { onIslandMount: (e, n) => mounted.push([e, n.island]) });
  assert.equal(el.className, "spur-col spur-pad-4 spur-gap-3");
  assert.deepEqual(tags(el), ["div", "div", "div", "div", "div", "p", "h4", "h1", "h2", "button", "input",
    "label", "a", "pre", "span", "img", "div", "div"]);
  const [row, stack, scroll, grid, box, text, h4, , h2, btn, input, toggle, link, code, badge, img, island, spacer] = el.childNodes;
  assert.equal(row.firstChild.tagName, "SPAN");
  assert.equal(stack.className, "spur-stack");
  assert.equal(scroll.className, "spur-scroll");
  assert.equal(grid.className, "spur-grid spur-cols-3");
  assert.equal(box.className, "spur-box spur-surface-glass");
  assert.equal(text.className, "spur-text spur-tone-muted");
  assert.equal(h4.className, "spur-heading spur-h4");
  assert.equal(h2.textContent, "H");
  assert.equal(btn.getAttribute("type"), "button");
  assert.equal(btn.disabled, true);
  assert.equal(btn.getAttribute("data-spur-id"), "go");
  assert.equal(input.getAttribute("type"), "text");
  assert.equal(input.value, "v");
  assert.equal(input.getAttribute("placeholder"), "Search");
  assert.deepEqual(tags(toggle), ["input", "span"]);
  assert.equal(toggle.firstChild.getAttribute("type"), "checkbox");
  assert.equal(toggle.firstChild.checked, true);
  assert.equal(toggle.lastChild.textContent, "Dark");
  assert.equal(link.getAttribute("href"), "/docs");
  assert.equal(code.firstChild.tagName, "CODE");
  assert.equal(code.textContent, "let x = 1");
  assert.equal(badge.className, "spur-badge");
  assert.equal(img.getAttribute("src"), "https://cdn.test/a.png");
  assert.equal(img.getAttribute("loading"), "lazy");
  assert.equal(img.getAttribute("decoding"), "async");
  assert.equal(img.getAttribute("alt"), "A");
  assert.equal(island.getAttribute("data-spur-island"), "chart");
  assert.equal(island.getAttribute("data-spur-chunk"), "/c/chart.js");
  assert.equal(spacer.getAttribute("aria-hidden"), "true");
  assert.deepEqual(mounted, [[island, "chart"]]);
});

test("keyed reorder reuses existing DOM nodes", () => {
  const { root } = mount();
  const item = (key) => ({ k: "text", key, text: `item ${key}` });
  const v1 = { k: "col", c: [item("a"), item("b"), item("c")] };
  const col = patchTree(root, null, v1);
  const [a, b, c] = col.childNodes;
  const writes = a.textWrites;
  const v2 = { k: "col", c: [item("c"), item("a"), item("d")] };
  assert.equal(patchTree(root, v1, v2), col);
  assert.equal(col.childNodes.length, 3);
  assert.equal(col.childNodes[0], c);
  assert.equal(col.childNodes[1], a);
  assert.equal(col.childNodes[2].textContent, "item d");
  assert.equal(b.parentNode, null);
  assert.equal(a.textWrites, writes, "unchanged text is not rewritten");
  assert.equal(c.getAttribute("data-spur-key"), "c");
  // unkeyed children match in order, kind changes replace the element
  const v3 = { k: "col", c: [{ k: "text", text: "x" }, { k: "badge", text: "y" }] };
  const v4 = { k: "col", c: [{ k: "text", text: "x2" }, { k: "button", text: "y" }] };
  patchTree(root, v2, v3);
  const [t1, b1] = col.childNodes;
  patchTree(root, v3, v4);
  assert.equal(col.childNodes[0], t1);
  assert.equal(t1.textContent, "x2");
  assert.notEqual(col.childNodes[1], b1);
  assert.equal(col.childNodes[1].tagName, "BUTTON");
});

test("link reload and newTab attributes render, update, clear, and bypass SPA router interception", () => {
  const { doc, root } = mount();
  const v1 = {
    k: "col",
    c: [
      { k: "link", href: "/app", text: "SPA" },
      { k: "link", href: "/install.sh", text: "Install", reload: true },
      { k: "link", href: "/docs/", text: "Docs", newTab: true },
      { k: "link", href: "https://spur.dev", text: "Site", newTab: true },
    ],
  };
  const col = patchTree(root, null, v1);
  const [spaLink, reloadLink, tabLink, extLink] = col.childNodes;

  assert.equal(spaLink.hasAttribute("data-spur-reload"), false);
  assert.equal(spaLink.hasAttribute("target"), false);
  assert.equal(spaLink.hasAttribute("rel"), false);

  assert.equal(reloadLink.getAttribute("href"), "/install.sh");
  assert.equal(reloadLink.getAttribute("data-spur-reload"), "1");
  assert.equal(reloadLink.hasAttribute("target"), false);
  assert.equal(reloadLink.hasAttribute("rel"), false);

  assert.equal(tabLink.getAttribute("href"), "/docs/");
  assert.equal(tabLink.hasAttribute("data-spur-reload"), false);
  assert.equal(tabLink.getAttribute("target"), "_blank");
  assert.equal(tabLink.getAttribute("rel"), "noopener noreferrer");

  assert.equal(extLink.getAttribute("target"), "_blank");
  assert.equal(extLink.getAttribute("rel"), "noopener noreferrer");

  // Router intercepts normal internal link, but leaves data-spur-reload and target="_blank" to browser
  const routes = [];
  const win = new FakeNode(doc);
  win.document = doc;
  win.scrollTo = () => {};
  win.location = {
    href: "https://spur.test/",
    origin: "https://spur.test",
    pathname: "/",
    search: "",
    hash: "",
    protocol: "https:",
  };
  win.history = {
    state: null,
    pushState(state, _title, url) {
      this.state = state;
      const u = new URL(url, win.location.href);
      win.location.href = u.href;
      win.location.pathname = u.pathname;
      win.location.search = u.search;
      win.location.hash = u.hash;
    },
    replaceState(state, _title, url) {
      this.state = state;
      if (url) {
        const u = new URL(url, win.location.href);
        win.location.href = u.href;
        win.location.pathname = u.pathname;
        win.location.search = u.search;
        win.location.hash = u.hash;
      }
    },
  };
  const router = createSpaRouter({ win, doc, onRoute: (p) => routes.push(p) });

  const clickReload = fire(reloadLink, "click");
  assert.equal(clickReload.defaultPrevented, false, "router must NOT intercept data-spur-reload link");
  assert.deepEqual(routes, []);

  const clickTab = fire(tabLink, "click");
  assert.equal(clickTab.defaultPrevented, false, "router must NOT intercept target=_blank link");
  assert.deepEqual(routes, []);

  const clickSpa = fire(spaLink, "click");
  assert.equal(clickSpa.defaultPrevented, true, "router intercepts standard internal link");
  assert.deepEqual(routes, ["/app"]);
  router.destroy();

  // Re-patching clears reload/newTab while preserving rel on https:// links
  const v2 = {
    k: "col",
    c: [
      { k: "link", href: "/app", text: "SPA" },
      { k: "link", href: "/install.sh", text: "Install", reload: false },
      { k: "link", href: "/docs/", text: "Docs", newTab: false },
      { k: "link", href: "https://spur.dev", text: "Site", newTab: false },
    ],
  };
  patchTree(root, v1, v2);
  assert.equal(reloadLink.hasAttribute("data-spur-reload"), false);
  assert.equal(tabLink.hasAttribute("target"), false);
  assert.equal(tabLink.hasAttribute("rel"), false);
  assert.equal(extLink.hasAttribute("target"), false);
  assert.equal(extLink.getAttribute("rel"), "noopener noreferrer");
});

test("image loading/decoding: .svg uses eager + decoding=sync, raster keeps lazy + async in DOM and SSR", () => {
  const { root } = mount();
  const tree = {
    k: "col",
    c: [
      { k: "image", src: "/brand/logo.svg", alt: "Logo" },
      { k: "image", src: "/brand/lockup.SVG?v=3#mark", alt: "Lockup" },
      { k: "image", src: "https://cdn.test/photo.png", alt: "Photo" },
      { k: "image", src: "/media/hero.webp?format=.svg#x.svg", alt: "Hero" },
    ],
  };

  // DOM build verification
  const col = patchTree(root, null, tree);
  const [svg1, svg2, png, webp] = col.childNodes;

  assert.equal(svg1.getAttribute("src"), "/brand/logo.svg");
  assert.equal(svg1.hasAttribute("loading"), false, ".svg must omit loading=lazy");
  assert.equal(svg1.getAttribute("decoding"), "sync", ".svg must use decoding=sync");

  assert.equal(svg2.getAttribute("src"), "/brand/lockup.SVG?v=3#mark");
  assert.equal(svg2.hasAttribute("loading"), false, ".SVG with query/hash must omit loading=lazy");
  assert.equal(svg2.getAttribute("decoding"), "sync", ".SVG with query/hash must use decoding=sync");

  assert.equal(png.getAttribute("src"), "https://cdn.test/photo.png");
  assert.equal(png.getAttribute("loading"), "lazy", ".png must keep loading=lazy");
  assert.equal(png.getAttribute("decoding"), "async", ".png must keep decoding=async");

  assert.equal(webp.getAttribute("src"), "/media/hero.webp?format=.svg#x.svg");
  assert.equal(webp.getAttribute("loading"), "lazy", "raster with .svg only in query/hash must keep loading=lazy");
  assert.equal(webp.getAttribute("decoding"), "async", "raster with .svg only in query/hash must keep decoding=async");

  // Patching existing <img> between .png and .svg flips loading/decoding cleanly
  const swapped = {
    k: "col",
    c: [
      { k: "image", src: "/brand/logo.png", alt: "Logo" },
      { k: "image", src: "/brand/lockup.SVG?v=3#mark", alt: "Lockup" },
      { k: "image", src: "https://cdn.test/icon.svg?v=1", alt: "Icon" },
      { k: "image", src: "/media/hero.webp?format=.svg#x.svg", alt: "Hero" },
    ],
  };
  patchTree(root, tree, swapped);
  assert.equal(svg1.getAttribute("loading"), "lazy");
  assert.equal(svg1.getAttribute("decoding"), "async");
  assert.equal(png.hasAttribute("loading"), false);
  assert.equal(png.getAttribute("decoding"), "sync");

  // SSR parity verification
  const ssr = renderFrameToSsr({ v: 1, title: "Images", tree });
  assert.ok(
    ssr.html.includes('<img class="spur-img" src="/brand/logo.svg" alt="Logo" decoding="sync">'),
    `expected eager sync SSR img for .svg, got: ${ssr.html}`,
  );
  assert.ok(
    ssr.html.includes('<img class="spur-img" src="/brand/lockup.SVG?v=3#mark" alt="Lockup" decoding="sync">'),
    `expected eager sync SSR img for .SVG?v=3#mark, got: ${ssr.html}`,
  );
  assert.ok(
    ssr.html.includes('<img class="spur-img" src="https://cdn.test/photo.png" alt="Photo" loading="lazy" decoding="async">'),
    `expected lazy async SSR img for .png, got: ${ssr.html}`,
  );
  assert.ok(
    ssr.html.includes('<img class="spur-img" src="/media/hero.webp?format=.svg#x.svg" alt="Hero" loading="lazy" decoding="async">'),
    `expected lazy async SSR img for raster with .svg query/hash, got: ${ssr.html}`,
  );
});
