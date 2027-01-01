// Tests for dom_custom_style.mjs (scoped sx compilation, deduplication, injection defense),
// safe Svg node rendering, and neutral default + opt-in Apollo palette in apollo_theme.css.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { patchTree, UI_KINDS } from "../dom.mjs";
import { applyCustomStyle, compileCustomStyleRules, ensureCustomStyleClass, isSafeColor } from "../dom_custom_style.mjs";
import { FakeDoc, mount } from "./dom_shim.mjs";

export const cases = [];
const test = (name, fn) => cases.push([name, fn]);

test("sx compiler: base, hover, focus, active and sm/md/lg/xl breakpoints", () => {
  const rules = compileCustomStyleRules("spur-x-demo", {
    base: {
      bg: "#0b0d10",
      fg: "var(--spur-fg)",
      borderColor: "rgba(255, 255, 255, 0.15)",
      borderW: 1,
      borderStyle: "solid",
      shadow: "lg",
      opacity: 90,
      blur: 2,
      backdropBlur: 12,
      radiusPx: 16,
      w: "100%",
      h: "auto",
      minW: "0",
      maxW: "64rem",
      minH: "100dvh",
      maxH: "90vh",
      padX: "16px",
      padY: "1.5rem",
      padT: "20px",
      m: "0",
      mX: "auto",
      top: "-4px",
      aspect: "16/9",
      gapPx: 12,
      display: "grid",
      cols: 3,
      colSpan: 2,
      rowSpan: 1,
      pos: "relative",
      z: 20,
      overflow: "hidden",
      shrink: 0,
      textAlign: "center",
      fontPx: 18,
      lineH: 150,
      track: -2,
      lineClamp: 3,
      italic: true,
      underline: true,
      uppercase: true,
      truncate: true,
      cursor: "pointer",
      transition: "spring",
      tx: 4,
      ty: -2,
      rot: 15,
      scale: 105,
      gradient: { angle: 135, from: "#3b82f6", to: "#8b5cf6" },
    },
    hover: { bg: "#1d2128", scale: 110 },
    focus: { borderColor: "var(--spur-focus)" },
    active: { scale: 95, opacity: 80 },
    sm: { display: "flex-row", cols: 2 },
    md: { display: "flex-col", padL: "24px", padR: "24px" },
    lg: { cols: 4, gapPx: 24 },
    xl: { maxW: "1280px" },
  });

  assert.equal(rules.length, 8);
  assert.ok(rules[0].startsWith(".spur-x-demo{"));
  assert.ok(rules[0].includes("background-color:#0b0d10"));
  assert.ok(rules[0].includes("color:var(--spur-fg)"));
  assert.ok(rules[0].includes("border-color:rgba(255,255,255,0.15)"));
  assert.ok(rules[0].includes("background-image:linear-gradient(135deg,#3b82f6,#8b5cf6)"));
  assert.ok(rules[0].includes("border-width:1px;border-style:solid"));
  assert.ok(rules[0].includes("box-shadow:"));
  assert.ok(rules[0].includes("opacity:0.9"));
  assert.ok(rules[0].includes("filter:blur(2px)"));
  assert.ok(rules[0].includes("-webkit-backdrop-filter:blur(12px);backdrop-filter:blur(12px)"));
  assert.ok(rules[0].includes("border-radius:16px"));
  assert.ok(rules[0].includes("width:100%;height:auto;min-width:0;max-width:64rem;min-height:100dvh;max-height:90vh"));
  assert.ok(rules[0].includes("padding-left:16px;padding-right:16px;padding-top:1.5rem;padding-bottom:1.5rem;padding-top:20px"));
  assert.ok(rules[0].includes("margin:0;margin-left:auto;margin-right:auto;top:-4px"));
  assert.ok(rules[0].includes("aspect-ratio:16/9;gap:12px;display:grid;grid-template-columns:repeat(3,minmax(0,1fr))"));
  assert.ok(rules[0].includes("grid-column:span 2 / span 2;grid-row:span 1 / span 1"));
  assert.ok(rules[0].includes("position:relative;z-index:20;overflow:hidden;flex-shrink:0"));
  assert.ok(rules[0].includes("text-align:center;font-size:18px;line-height:1.5;letter-spacing:-0.02em"));
  assert.ok(rules[0].includes("display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden"));
  assert.ok(rules[0].includes("font-style:italic;text-decoration:underline;text-transform:uppercase"));
  assert.ok(rules[0].includes("text-overflow:ellipsis;white-space:nowrap"));
  assert.ok(rules[0].includes("cursor:pointer;transition:all 320ms cubic-bezier(0.34,1.56,0.64,1)"));
  assert.ok(rules[0].includes("transform:translateX(4px) translateY(-2px) rotate(15deg) scale(1.05)"));

  assert.equal(rules[1], ".spur-x-demo:hover{background-color:#1d2128;transform:scale(1.1)}");
  assert.equal(rules[2], ".spur-x-demo:focus-visible{border-color:var(--spur-focus)}");
  assert.equal(rules[3], ".spur-x-demo:active{opacity:0.8;transform:scale(0.95)}");
  assert.equal(rules[4], "@media (min-width:640px){.spur-x-demo{display:flex;flex-direction:row;grid-template-columns:repeat(2,minmax(0,1fr))}}");
  assert.equal(rules[5], "@media (min-width:768px){.spur-x-demo{padding-right:24px;padding-left:24px;display:flex;flex-direction:column}}");
  assert.equal(rules[6], "@media (min-width:1024px){.spur-x-demo{gap:24px;grid-template-columns:repeat(4,minmax(0,1fr))}}");
  assert.equal(rules[7], "@media (min-width:1280px){.spur-x-demo{max-width:1280px}}");
});

test("sx deduplication: identical nodes share one class and one rule, zero innerHTML", () => {
  const { doc, root } = mount();
  const sx1 = { base: { bg: "#14171c", radiusPx: 12 }, hover: { bg: "#1d2128" } };
  const sx2 = { hover: { bg: "#1d2128" }, base: { radiusPx: 12, bg: "#14171c", bogus: "ignored" } };
  const tree = {
    k: "row",
    c: [
      { k: "box", id: "a", sx: sx1 },
      { k: "box", id: "b", sx: sx2 },
      { k: "box", id: "c", sx: { base: { bg: "#3b82f6" } } },
    ],
  };
  const row = patchTree(root, null, tree);
  const [a, b, c] = row.childNodes;
  const clsA = a.className.split(" ").find((x) => x.startsWith("spur-x-"));
  const clsB = b.className.split(" ").find((x) => x.startsWith("spur-x-"));
  const clsC = c.className.split(" ").find((x) => x.startsWith("spur-x-"));
  assert.ok(clsA && clsA.startsWith("spur-x-"));
  assert.equal(clsA, clsB, "identical canonical sx payloads reuse the exact same class");
  assert.notEqual(clsA, clsC, "distinct sx payloads get distinct classes");

  const styles = doc.head.children.filter((el) => el.tagName === "STYLE");
  assert.equal(styles.length, 1, "one managed <style> tag per document");
  const lines = styles[0].textContent.trim().split("\n");
  assert.equal(lines.length, 3, "2 rules for sx1/sx2 (deduped) + 1 rule for sx3");
  assert.equal(lines.filter((l) => l.startsWith(`.${clsA}{`)).length, 1);

  // Re-patching the same tree does not duplicate rules
  patchTree(root, tree, tree);
  assert.equal(styles[0].textContent.trim().split("\n").length, 3);

  // Verify sheet.insertRule fast path when CSSStyleSheet is present
  const sheetRules = [];
  const docWithSheet = new FakeDoc();
  const origCreate = docWithSheet.createElement.bind(docWithSheet);
  docWithSheet.createElement = (tag) => {
    const el = origCreate(tag);
    if (tag === "style") {
      el.sheet = {
        cssRules: sheetRules,
        insertRule(rule, idx) { sheetRules.splice(idx, 0, rule); },
      };
    }
    return el;
  };
  const boxEl = docWithSheet.createElement("div");
  const applied = applyCustomStyle(docWithSheet, boxEl, { base: { fg: "#fff" }, hover: { fg: "#3b82f6" } });
  assert.ok(applied.startsWith("spur-x-"));
  assert.equal(boxEl.className, applied);
  assert.equal(sheetRules.length, 2);
  assert.equal(ensureCustomStyleClass(docWithSheet, { base: { fg: "#fff" }, hover: { fg: "#3b82f6" } }), applied);
  assert.equal(sheetRules.length, 2, "cached class never re-inserts into CSSStyleSheet");
});

test("sx security: rejects CSS injection, unsafe colors, lengths, bounds and bad class names", () => {
  assert.equal(isSafeColor("#fff"), true);
  assert.equal(isSafeColor("#1234"), true);
  assert.equal(isSafeColor("#3b82f6"), true);
  assert.equal(isSafeColor("#3b82f680"), true);
  assert.equal(isSafeColor("rgba(0, 128, 255, 0.5)"), true);
  assert.equal(isSafeColor("var(--spur-primary)"), true);

  for (const badColor of [
    "red; background: url(javascript:alert(1))",
    "#fff; } body { display: none",
    "url(https://evil.test/x.png)",
    "expression(alert(1))",
    "rgba(256,0,0,1)",
    "rgba(0,0,0,1.5)",
    "var(--spur-evil)",
    "var(--custom)",
    "#12345",
    "rgb(0,0,0)",
    "",
  ]) {
    assert.equal(isSafeColor(badColor), false, `must reject color: ${badColor}`);
  }

  const hostile = compileCustomStyleRules("spur-x-safe", {
    base: {
      bg: "red; background: url(javascript:alert(1))",
      fg: "expression(alert(1))",
      borderColor: "var(--spur-not-allowed)",
      gradient: { angle: 999, from: "#fff", to: "#000" },
      w: "10px; } body { display: none",
      h: "calc(100% - 10px)",
      padX: "1.234px",
      m: "10em",
      borderW: 99,
      borderStyle: "groove",
      shadow: "0 0 0 red",
      opacity: 150,
      blur: 100,
      backdropBlur: -1,
      radiusPx: 10000,
      aspect: "2/1",
      gapPx: 500,
      display: "inline-table",
      cols: 20,
      colSpan: 0,
      rowSpan: 13,
      pos: "sticky; content: 'x'",
      z: 99999,
      overflow: "overlay",
      shrink: 2,
      textAlign: "start",
      fontPx: 4,
      lineH: 999,
      track: 200,
      lineClamp: 99,
      italic: "true",
      cursor: "url(evil.cur), auto",
      transition: "all 1s linear",
      scale: 999,
      tx: 9999,
      ty: -9999,
      rot: 720,
    },
    hover: { bg: "url(javascript:alert(1))" },
  });
  assert.deepEqual(hostile, [], "every hostile / out-of-bounds value is dropped");
  assert.deepEqual(compileCustomStyleRules("bad} body{", { base: { bg: "#fff" } }), [], "invalid className rejected");
  const { doc } = mount();
  assert.equal(ensureCustomStyleClass(doc, { base: { bg: "javascript:alert(1)" } }), "");
});

test("Svg node rendering: SVG namespace, viewBox, safe path d, sx support, invalid path rejection", () => {
  assert.ok(UI_KINDS.includes("svg"));
  const { root } = mount();
  const v1 = {
    k: "svg",
    id: "ico",
    viewBox: "0 0 32 32",
    d: "M4 12 L16 4 L28 12 Z",
    aria: "Home",
    sx: { base: { w: "24px", h: "24px", fg: "#3b82f6" } },
  };
  const svg = patchTree(root, null, v1);
  assert.equal(svg.tagName, "SVG");
  assert.equal(svg.namespaceURI, "http://www.w3.org/2000/svg");
  assert.equal(svg.getAttribute("viewBox"), "0 0 32 32");
  assert.equal(svg.getAttribute("fill"), "none");
  assert.equal(svg.getAttribute("stroke"), "currentColor");
  assert.equal(svg.getAttribute("stroke-width"), "2");
  assert.equal(svg.getAttribute("stroke-linecap"), "round");
  assert.equal(svg.getAttribute("stroke-linejoin"), "round");
  assert.equal(svg.getAttribute("aria-label"), "Home");
  assert.equal(svg.getAttribute("aria-hidden"), null);
  assert.ok(svg.getAttribute("class").includes("spur-svg spur-x-"));
  assert.equal(svg.childNodes.length, 1);
  assert.equal(svg.firstChild.tagName, "PATH");
  assert.equal(svg.firstChild.namespaceURI, "http://www.w3.org/2000/svg");
  assert.equal(svg.firstChild.getAttribute("d"), "M4 12 L16 4 L28 12 Z");

  // Patching with invalid viewBox and hostile/oversized path d fails closed
  const v2 = {
    k: "svg",
    id: "ico",
    viewBox: "0 0 24 24\" onload=\"alert(1)",
    d: "M0 0\"><script>alert(1)</script>",
  };
  assert.equal(patchTree(root, v1, v2), svg, "reuses existing svg node");
  assert.equal(svg.getAttribute("viewBox"), "0 0 24 24", "invalid viewBox falls back to default");
  assert.equal(svg.firstChild.getAttribute("d"), null, "hostile path d is rejected and removed");
  assert.equal(svg.getAttribute("aria-hidden"), "true", "decorative svg without aria gets aria-hidden");

  // Oversized path d (> 4096 chars) is rejected
  patchTree(root, v2, { k: "svg", d: "M" + "1 ".repeat(2500) });
  assert.equal(svg.firstChild.getAttribute("d"), null);

  // Valid path via `svgPath` (Spur codec wire field) or `path` fallback works
  patchTree(root, v2, { k: "svg", svgPath: "M5 12h14M12 5l7 7-7 7" });
  assert.equal(svg.firstChild.getAttribute("d"), "M5 12h14M12 5l7 7-7 7");
  patchTree(root, v2, { k: "svg", path: "M12 2 L22 22 L2 22 Z" });
  assert.equal(svg.firstChild.getAttribute("d"), "M12 2 L22 22 L2 22 Z");
});

test("apollo_theme.css: neutral modern default palette + opt-in Apollo preset", () => {
  const css = readFileSync(new URL("../apollo_theme.css", import.meta.url), "utf8");
  assert.ok(css.includes("--spur-bg: #0b0d10;"), "neutral dark default bg");
  assert.ok(css.includes("--spur-primary: #3b82f6;"), "neutral dark default primary");
  assert.ok(css.includes('[data-spur-theme="light"]'), "neutral light selector");
  assert.ok(css.includes("--spur-bg: #ffffff;"), "neutral light bg");
  assert.ok(css.includes('[data-spur-preset="apollo"]'), "opt-in Apollo dark selector");
  assert.ok(css.includes('[data-spur-preset="apollo"][data-spur-theme="dark"]'), "opt-in Apollo dark combined selector");
  assert.ok(css.includes('[data-spur-preset="apollo"] [data-spur-theme="dark"]'), "opt-in Apollo dark descendant selector");
  assert.ok(css.includes('[data-spur-preset="apollo"][data-spur-theme="light"]'), "opt-in Apollo light selector");
  assert.ok(css.includes('[data-spur-preset="apollo"] [data-spur-theme="light"]'), "opt-in Apollo light descendant selector");
  assert.ok(
    css.indexOf('[data-spur-preset="apollo"] [data-spur-theme="dark"]') > css.indexOf('[data-spur-theme="dark"]'),
    "Apollo dark descendant rule must follow neutral dark rule",
  );
  assert.ok(
    css.indexOf('[data-spur-preset="apollo"] [data-spur-theme="light"]') > css.indexOf('[data-spur-theme="light"]'),
    "Apollo light descendant rule must follow neutral light rule",
  );
});

test("sx creative kit: 3-stop linear, radial gradients, textGradient, animations, stagger delay and keyframes", () => {
  const rules3 = compileCustomStyleRules("spur-x-hero", {
    base: {
      gradient: { kind: "linear3", angle: 135, from: "#3b82f6", via: "#8b5cf6", to: "#ec4899" },
      textGradient: true,
      anim: "slide-up",
      animDelay: 240,
    },
  });
  assert.equal(rules3.length, 1);
  assert.ok(rules3[0].includes("background-image:linear-gradient(135deg,#3b82f6,#8b5cf6,#ec4899)"));
  assert.ok(rules3[0].includes("background-clip:text;-webkit-background-clip:text;color:transparent"));
  assert.ok(rules3[0].includes("animation:spur-slide-up 420ms var(--spur-ease) both"));
  assert.ok(rules3[0].includes("animation-delay:240ms"));

  const rulesRad = compileCustomStyleRules("spur-x-orb", {
    base: {
      gradient: { kind: "radial", from: "var(--spur-primary)", to: "rgba(11, 13, 16, 0.8)" },
      anim: "float",
      animDelay: 0,
    },
  });
  assert.equal(rulesRad.length, 1);
  assert.ok(rulesRad[0].includes("background-image:radial-gradient(circle,var(--spur-primary),rgba(11,13,16,0.8))"));
  assert.ok(rulesRad[0].includes("animation:spur-float 3000ms var(--spur-ease) infinite"));
  assert.ok(rulesRad[0].includes("animation-delay:0ms"));

  for (const [name, expected] of [
    ["fade-in", "animation:spur-fade-in 360ms var(--spur-ease) both"],
    ["slide-up", "animation:spur-slide-up 420ms var(--spur-ease) both"],
    ["slide-down", "animation:spur-slide-down 420ms var(--spur-ease) both"],
    ["scale-in", "animation:spur-scale-in 320ms var(--spur-ease) both"],
    ["float", "animation:spur-float 3000ms var(--spur-ease) infinite"],
    ["pulse", "animation:spur-pulse 2000ms var(--spur-ease) infinite"],
  ]) {
    const r = compileCustomStyleRules("spur-x-anim", { base: { anim: name } });
    assert.equal(r.length, 1);
    assert.ok(r[0].includes(expected), `anim ${name} must compile to ${expected}`);
  }

  // Hostile / invalid creative kit values fail closed
  const bad = compileCustomStyleRules("spur-x-bad", {
    base: {
      gradient: { kind: "linear3", angle: 90, from: "#fff", via: "red;color:blue", to: "#000" },
      textGradient: "true",
      anim: "fade-in; } body { display: none",
      animDelay: 5001,
    },
  });
  assert.deepEqual(bad, []);
  assert.deepEqual(compileCustomStyleRules("spur-x-bad2", {
    base: {
      gradient: { kind: "conic", from: "#fff", to: "#000" },
      anim: "bounce",
      animDelay: -10,
    },
  }), []);
  assert.deepEqual(compileCustomStyleRules("spur-x-bad3", {
    base: {
      gradient: { kind: "radial", from: "#fff", to: "url(javascript:alert(1))" },
      animDelay: 12.5,
    },
  }), []);

  // Verify apollo_utils.css defines all 6 keyframes and prefers-reduced-motion override
  const utilsCss = readFileSync(new URL("../apollo_utils.css", import.meta.url), "utf8");
  for (const kf of ["spur-fade-in", "spur-slide-up", "spur-slide-down", "spur-scale-in", "spur-float", "spur-pulse"]) {
    assert.ok(utilsCss.includes(`@keyframes ${kf}`), `apollo_utils.css must define @keyframes ${kf}`);
  }
  assert.ok(utilsCss.includes("@media (prefers-reduced-motion: reduce)"), "must respect prefers-reduced-motion");
  assert.ok(utilsCss.includes("animation-duration: 0.01ms !important"), "must disable animations under reduced motion");
});

test("ensureStyleEl preserves CSS cascade order before SSR styles on hydration", () => {
  // 1) Both data-spur-ssr-sheet and data-spur-ssr-styles present: inserts before data-spur-ssr-sheet
  {
    const doc = new FakeDoc();
    const baseLink = doc.createElement("link");
    const ssrSheet = doc.createElement("style");
    ssrSheet.setAttribute("data-spur-ssr-sheet", "1");
    const ssrStyles = doc.createElement("style");
    ssrStyles.setAttribute("data-spur-ssr-styles", "1");
    doc.head.appendChild(baseLink);
    doc.head.appendChild(ssrSheet);
    doc.head.appendChild(ssrStyles);

    const cls = ensureCustomStyleClass(doc, { base: { bg: "#112233" } });
    assert.ok(cls.startsWith("spur-x-"));
    const customStyle = doc.head.querySelector('style[data-spur-custom-styles="1"]');
    assert.ok(customStyle, "custom style element created");
    assert.deepEqual(
      doc.head.childNodes,
      [baseLink, customStyle, ssrSheet, ssrStyles],
      "custom styles inserted directly before data-spur-ssr-sheet",
    );

    // After removeSsrSheets() removes data-spur-ssr-sheet, custom styles stay before data-spur-ssr-styles
    doc.head.removeChild(ssrSheet);
    assert.deepEqual(
      doc.head.childNodes,
      [baseLink, customStyle, ssrStyles],
      "custom styles remain before data-spur-ssr-styles after SSR sheet removal",
    );
  }

  // 2) Only data-spur-ssr-styles present (no data-spur-ssr-sheet): inserts before data-spur-ssr-styles
  {
    const doc = new FakeDoc();
    const baseLink = doc.createElement("link");
    const ssrStyles = doc.createElement("style");
    ssrStyles.setAttribute("data-spur-ssr-styles", "1");
    doc.head.appendChild(baseLink);
    doc.head.appendChild(ssrStyles);

    ensureCustomStyleClass(doc, { base: { fg: "#ffffff" } });
    const customStyle = doc.head.querySelector('style[data-spur-custom-styles="1"]');
    assert.ok(customStyle);
    assert.deepEqual(
      doc.head.childNodes,
      [baseLink, customStyle, ssrStyles],
      "custom styles inserted directly before data-spur-ssr-styles",
    );
  }

  // 3) Neither SSR style anchor present: falls back to appendChild at end of head
  {
    const doc = new FakeDoc();
    const baseLink = doc.createElement("link");
    const otherStyle = doc.createElement("style");
    doc.head.appendChild(baseLink);
    doc.head.appendChild(otherStyle);

    ensureCustomStyleClass(doc, { base: { fg: "#3b82f6" } });
    const customStyle = doc.head.querySelector('style[data-spur-custom-styles="1"]');
    assert.ok(customStyle);
    assert.deepEqual(
      doc.head.childNodes,
      [baseLink, otherStyle, customStyle],
      "custom styles appended to end of head when no SSR anchor exists",
    );
  }
});
