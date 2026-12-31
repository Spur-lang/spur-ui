// Tests for live `set_theme_tokens` command: valid token updates + CSS injection defense.
import assert from "node:assert/strict";
import { createCommandRunner } from "../cmds.mjs";
import { el, fakeDoc, fakeWin } from "./cmds_ux_mocks.mjs";

export const cases = [];
const test = (name, fn) => cases.push({ name, fn });

function setup() {
  const doc = fakeDoc();
  const root = el("div");
  doc.body.appendChild(root);
  const r = createCommandRunner({ win: fakeWin(), doc, root });
  return { r, doc, root };
}

test("set_theme_tokens: applies validated colors, fonts, colorScheme, radiusScale, density and preset", async () => {
  const { r, doc, root } = setup();
  const payload = JSON.stringify({
    bg: "#101218",
    fg: "#f8fafc",
    fgMuted: "rgba(248, 250, 252, 0.65)",
    surface: "#181b22",
    surfaceRaised: "#20242e",
    surfaceSunken: "#090b0f",
    border: "rgba(255,255,255,0.1)",
    primary: "#6366f1",
    accent: "#ec4899",
    info: "var(--spur-info)",
    success: "#10b981",
    warn: "#f59e0b",
    danger: "#ef4444",
    onPrimary: "#ffffff",
    focus: "#818cf8",
    font: '"Plus Jakarta Sans", Inter, sans-serif',
    mono: "'Fira Code', ui-monospace, monospace",
    colorScheme: "light",
    radiusScale: "rounded",
    density: "compact",
    preset: "apollo",
  });

  assert.equal(await r.run({ k: "set_theme_tokens", value: payload }), null);

  const st = doc.documentElement.style;
  assert.equal(st.getPropertyValue("--spur-bg"), "#101218");
  assert.equal(st.getPropertyValue("--spur-fg"), "#f8fafc");
  assert.equal(st.getPropertyValue("--spur-fg-muted"), "rgba(248, 250, 252, 0.65)");
  assert.equal(st.getPropertyValue("--spur-surface"), "#181b22");
  assert.equal(st.getPropertyValue("--spur-surface-raised"), "#20242e");
  assert.equal(st.getPropertyValue("--spur-surface-sunken"), "#090b0f");
  assert.equal(st.getPropertyValue("--spur-border"), "rgba(255,255,255,0.1)");
  assert.equal(st.getPropertyValue("--spur-primary"), "#6366f1");
  assert.equal(st.getPropertyValue("--spur-accent"), "#ec4899");
  assert.equal(st.getPropertyValue("--spur-info"), "var(--spur-info)");
  assert.equal(st.getPropertyValue("--spur-success"), "#10b981");
  assert.equal(st.getPropertyValue("--spur-warn"), "#f59e0b");
  assert.equal(st.getPropertyValue("--spur-danger"), "#ef4444");
  assert.equal(st.getPropertyValue("--spur-on-primary"), "#ffffff");
  assert.equal(st.getPropertyValue("--spur-focus"), "#818cf8");
  assert.equal(st.getPropertyValue("--spur-font"), '"Plus Jakarta Sans", Inter, sans-serif');
  assert.equal(st.getPropertyValue("--spur-mono"), "'Fira Code', ui-monospace, monospace");
  assert.equal(st.getPropertyValue("color-scheme"), "light");
  assert.equal(doc.documentElement.getAttribute("data-spur-theme"), "light");
  assert.equal(root.getAttribute("data-spur-theme"), "light");
  assert.equal(doc.documentElement.getAttribute("data-spur-preset"), "apollo");
  assert.equal(root.getAttribute("data-spur-preset"), "apollo");
  assert.equal(st.getPropertyValue("--spur-radius-sm"), "8px");
  assert.equal(st.getPropertyValue("--spur-radius-md"), "12px");
  assert.equal(st.getPropertyValue("--spur-radius-lg"), "20px");
  assert.equal(st.getPropertyValue("--spur-space-1"), "0.1875rem");
  assert.equal(st.getPropertyValue("--spur-space-4"), "0.75rem");
  assert.equal(st.getPropertyValue("--spur-space-6"), "1.875rem");

  // Switch radiusScale, density, colorScheme, preset back to neutral/comfortable/pill/dark
  await r.run({
    k: "set_theme_tokens",
    value: JSON.stringify({
      colorScheme: "dark",
      radiusScale: "pill",
      density: "comfortable",
      preset: "neutral",
      fontSans: "Inter, system-ui, sans-serif",
      fontMono: "JetBrains Mono, monospace",
    }),
  });
  assert.equal(doc.documentElement.getAttribute("data-spur-theme"), "dark");
  assert.equal(doc.documentElement.getAttribute("data-spur-preset"), null);
  assert.equal(st.getPropertyValue("--spur-radius-lg"), "999px");
  assert.equal(st.getPropertyValue("--spur-space-4"), "1.375rem");
  assert.equal(st.getPropertyValue("--spur-font"), "Inter, system-ui, sans-serif");
  assert.equal(st.getPropertyValue("--spur-mono"), "JetBrains Mono, monospace");

  await r.run({ k: "set_theme_tokens", value: JSON.stringify({ radiusScale: "sharp", density: "default" }) });
  assert.equal(st.getPropertyValue("--spur-radius-sm"), "0px");
  assert.equal(st.getPropertyValue("--spur-space-4"), "1rem");
});

test("set_theme_tokens: mirrors custom properties onto root (#app) so [data-spur-theme] rules cannot clobber them", async () => {
  const { r, doc, root } = setup();
  root.setAttribute("id", "app");

  await r.run({
    k: "set_theme_tokens",
    value: JSON.stringify({
      bg: "#171b20",
      fg: "#f4ebd9",
      primary: "#d86036",
      accent: "#dca54a",
      colorScheme: "dark",
      preset: "apollo",
      radiusScale: "rounded",
      density: "compact",
    }),
  });

  // Both documentElement and #app root get data-spur-theme AND inline --spur-* tokens,
  // guaranteeing inline custom tokens on #app win over [data-spur-theme="dark"] stylesheet defaults.
  for (const el of [doc.documentElement, root]) {
    assert.equal(el.getAttribute("data-spur-theme"), "dark");
    assert.equal(el.getAttribute("data-spur-preset"), "apollo");
    assert.equal(el.style.getPropertyValue("--spur-bg"), "#171b20");
    assert.equal(el.style.getPropertyValue("--spur-fg"), "#f4ebd9");
    assert.equal(el.style.getPropertyValue("--spur-primary"), "#d86036");
    assert.equal(el.style.getPropertyValue("--spur-accent"), "#dca54a");
    assert.equal(el.style.getPropertyValue("color-scheme"), "dark");
    assert.equal(el.style.getPropertyValue("--spur-radius-md"), "12px");
    assert.equal(el.style.getPropertyValue("--spur-space-4"), "0.75rem");
  }
});

test("set_theme_tokens + set_theme: Apollo tokens on #app survive set_theme in both orders", async () => {
  const apolloTokens = JSON.stringify({
    bg: "#171b20",
    fg: "#f4ebd9",
    primary: "#d86036",
    accent: "#dca54a",
    preset: "apollo",
  });

  // Order 1: set_theme_tokens first, then set_theme("dark") and set_theme("light")
  const first = setup();
  first.root.setAttribute("id", "app");
  await first.r.run({ k: "set_theme_tokens", value: apolloTokens });
  await first.r.run({ k: "set_theme", value: "dark" });
  for (const el of [first.doc.documentElement, first.root]) {
    assert.equal(el.getAttribute("data-spur-theme"), "dark");
    assert.equal(el.getAttribute("data-spur-preset"), "apollo");
    assert.equal(el.style.getPropertyValue("--spur-primary"), "#d86036");
    assert.equal(el.style.getPropertyValue("--spur-accent"), "#dca54a");
    assert.equal(el.style.getPropertyValue("--spur-bg"), "#171b20");
  }
  await first.r.run({ k: "set_theme", value: "light" });
  for (const el of [first.doc.documentElement, first.root]) {
    assert.equal(el.getAttribute("data-spur-theme"), "light");
    assert.equal(el.getAttribute("data-spur-preset"), "apollo");
    assert.equal(el.style.getPropertyValue("--spur-primary"), "#d86036");
  }

  // Order 2: <html data-spur-preset="apollo"> + set_theme("dark") first, then set_theme_tokens
  const second = setup();
  second.doc.documentElement.setAttribute("data-spur-preset", "apollo");
  second.root.setAttribute("id", "app");
  await second.r.run({ k: "set_theme", value: "dark" });
  assert.equal(second.doc.documentElement.getAttribute("data-spur-preset"), "apollo");
  assert.equal(second.doc.documentElement.getAttribute("data-spur-theme"), "dark");
  assert.equal(second.root.getAttribute("data-spur-theme"), "dark");

  await second.r.run({
    k: "set_theme_tokens",
    value: JSON.stringify({ primary: "#d86036", accent: "#dca54a", colorScheme: "dark" }),
  });
  for (const el of [second.doc.documentElement, second.root]) {
    assert.equal(el.getAttribute("data-spur-theme"), "dark");
    assert.equal(el.style.getPropertyValue("--spur-primary"), "#d86036");
    assert.equal(el.style.getPropertyValue("--spur-accent"), "#dca54a");
    assert.equal(el.style.getPropertyValue("color-scheme"), "dark");
  }
  // Subsequent set_theme("light") updates inline color-scheme without clobbering tokens
  await second.r.run({ k: "set_theme", value: "light" });
  for (const el of [second.doc.documentElement, second.root]) {
    assert.equal(el.getAttribute("data-spur-theme"), "light");
    assert.equal(el.style.getPropertyValue("color-scheme"), "light");
    assert.equal(el.style.getPropertyValue("--spur-primary"), "#d86036");
  }
});

test("set_theme_tokens: fails closed on bad JSON and rejects all adversarial injections", async () => {
  const { r, doc, root } = setup();

  // Bad JSON / wrong types -> zero side effects
  for (const bad of ["{not-json", "", "[]", '"dark"', "123", "null", null, undefined, 42]) {
    assert.equal(await r.run({ k: "set_theme_tokens", value: bad }), null);
  }
  assert.equal(doc.documentElement.style._props.size, 0);
  assert.equal(doc.documentElement.getAttribute("data-spur-theme"), null);

  // Hostile field values -> all rejected, valid sibling still applies cleanly
  const hostile = JSON.stringify({
    bg: "#fff; } body { background: url(javascript:alert(1))",
    fg: "expression(alert(1))",
    primary: "url(https://evil.test/steal)",
    accent: "rgba(300, 0, 0, 1)",
    danger: "var(--spur-not-a-token)",
    font: 'Inter; } body { background: url(https://evil.test/x)',
    mono: "url(https://evil.test/font.woff2)",
    fontSans: '"Unbalanced quote, sans-serif',
    colorScheme: "dark\" onload=alert(1)",
    radiusScale: "999px; color: red",
    density: "huge",
    preset: "evil",
    success: "#22c55e",
  });
  await r.run({ k: "set_theme_tokens", value: hostile });

  const st = doc.documentElement.style;
  assert.equal(st.getPropertyValue("--spur-bg"), "");
  assert.equal(st.getPropertyValue("--spur-fg"), "");
  assert.equal(st.getPropertyValue("--spur-primary"), "");
  assert.equal(st.getPropertyValue("--spur-accent"), "");
  assert.equal(st.getPropertyValue("--spur-danger"), "");
  assert.equal(st.getPropertyValue("--spur-font"), "");
  assert.equal(st.getPropertyValue("--spur-mono"), "");
  assert.equal(st.getPropertyValue("color-scheme"), "");
  assert.equal(st.getPropertyValue("--spur-radius-sm"), "");
  assert.equal(st.getPropertyValue("--spur-space-1"), "");
  assert.equal(doc.documentElement.getAttribute("data-spur-theme"), null);
  assert.equal(root.getAttribute("data-spur-preset"), null);
  assert.equal(st.getPropertyValue("--spur-success"), "#22c55e", "valid sibling still applies");

  // Missing documentElement / style never throws
  const bare = createCommandRunner({ win: {}, doc: {} });
  assert.equal(await bare.run({ k: "set_theme_tokens", value: JSON.stringify({ bg: "#000", colorScheme: "dark" }) }), null);
});

test("set_theme_tokens: fontUrl injects deduplicated safe stylesheet links and rejects hostile URLs", async () => {
  const { r, doc } = setup();
  const fontLinks = () => doc.head.children.filter((n) => n.tagName === "LINK" && n.getAttribute("data-spur-font") === "1");

  const googleUrl = "https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@400..700&display=swap";
  const bunnyUrl = "https://fonts.bunny.net/css?family=inter:400,600";
  const relDot = "./fonts/brand.css";
  const relRoot = "/assets/fonts/display.css";

  await r.run({ k: "set_theme_tokens", value: JSON.stringify({ fontSans: '"Space Grotesk", sans-serif', fontUrl: googleUrl }) });
  assert.equal(fontLinks().length, 1);
  assert.equal(fontLinks()[0].getAttribute("rel"), "stylesheet");
  assert.equal(fontLinks()[0].getAttribute("href"), googleUrl);

  // Deduplication: re-sending same fontUrl does not append a duplicate <link>
  await r.run({ k: "set_theme_tokens", value: JSON.stringify({ fontUrl: googleUrl }) });
  assert.equal(fontLinks().length, 1);

  // Bunny Fonts and safe relative .css paths also load cleanly and deduplicate
  await r.run({ k: "set_theme_tokens", value: JSON.stringify({ fontUrl: bunnyUrl }) });
  await r.run({ k: "set_theme_tokens", value: JSON.stringify({ fontUrl: relDot }) });
  await r.run({ k: "set_theme_tokens", value: JSON.stringify({ fontUrl: relRoot }) });
  await r.run({ k: "set_theme_tokens", value: JSON.stringify({ fontUrl: relDot }) });
  assert.equal(fontLinks().length, 4);
  assert.deepEqual(fontLinks().map((n) => n.getAttribute("href")), [googleUrl, bunnyUrl, relDot, relRoot]);

  // Hostile / untrusted URLs are strictly rejected
  for (const badUrl of [
    "javascript:alert(1)",
    "data:text/css,body{background:red}",
    "http://fonts.googleapis.com/css2?family=Inter",
    "https://evil.test/font.css",
    "https://fonts.googleapis.com.evil.test/css",
    "https://fonts.googleapis.com/",
    "https://fonts.googleapis.com/?family=Inter",
    "https://fonts.googleapis.com/../evil.css",
    "//evil.test/font.css",
    "./../secret.css",
    "/fonts/../secret.css",
    "/fonts/a\\b.css",
    "/fonts/my font.css",
    "/fonts/evil.js",
    "./.css",
    "/.css",
    "https://fonts.googleapis.com/css2?family=Inter\"onload=alert(1)",
  ]) {
    await r.run({ k: "set_theme_tokens", value: JSON.stringify({ fontUrl: badUrl }) });
  }
  assert.equal(fontLinks().length, 4, "no hostile fontUrl may append a <link> element");
});
