// Self-contained Node test suite for packages/spur-ui-web/{dev_server.mjs,cli.mjs} (zero npm deps).
// Run: node packages/spur-ui-web/tests/dev_server_test.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createDevServer, RELOAD_ENDPOINT } from "../dev_server.mjs";
import { detectSpurAppEntries, parseArgs, renderIndexHtml, scaffoldApp, stageWebDist } from "../cli.mjs";
import { prerenderWasmRoutes, renderFrameToSsr } from "../ssr.mjs";
import { mountSpurApp } from "../app.mjs";
import { FakeNode, mount } from "./dom_shim.mjs";

function makeTempDir(prefix = "spur-web-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rawHttpGet(urlStr, rawPathOverride) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: Number(parsed.port),
        path: rawPathOverride ?? parsed.pathname + parsed.search,
        method: "GET",
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks),
            text: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

const cases = [
  {
    name: "stageWebDist emits index.html, byte-identical 404.html, _redirects, valid web-manifest.json, runtime files, wasm, and assets",
    async fn() {
      const tmp = makeTempDir();
      try {
        const outDir = path.join(tmp, "dist");
        const fakeWasm = path.join(tmp, "sample.wasm");
        const fakeLoader = path.join(tmp, "sample.wasm.mjs");
        const assetFile = path.join(tmp, "logo.svg");
        const wasmBytes = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
        fs.writeFileSync(fakeWasm, wasmBytes);
        fs.writeFileSync(fakeLoader, "export async function instantiateSpur() { return {}; }\n");
        fs.writeFileSync(assetFile, '<svg xmlns="http://www.w3.org/2000/svg"></svg>\n');

        const result = stageWebDist({
          outDir,
          title: "Spur <Demo> & App",
          base: "/app/",
          description: "Spur web SPA",
          favicon: "static/logo.svg",
          fullscreen: true,
          wasmPath: fakeWasm,
          loaderPath: fakeLoader,
          assets: [{ src: assetFile, dest: "static/logo.svg" }],
          stylesheets: ["static/extra.css"],
        });

        const indexHtml = fs.readFileSync(path.join(outDir, "index.html"), "utf8");
        const fallbackHtml = fs.readFileSync(path.join(outDir, "404.html"), "utf8");
        assert.equal(fallbackHtml, indexHtml, "404.html must be byte-identical to index.html");
        assert.match(indexHtml, /<base href="\/app\/">/);
        assert.match(indexHtml, /<title>Spur &lt;Demo&gt; &amp; App<\/title>/);
        assert.match(indexHtml, /viewport-fit=cover/);
        assert.match(indexHtml, /<body class="spur-gpu-fullscreen">/);
        assert.match(indexHtml, /mountSpurApp\(/);
        assert.match(indexHtml, /href="\.\/spur-ui-web\/apollo\.css"/);
        assert.match(indexHtml, /href="\.\/static\/extra\.css"/);
        assert.match(indexHtml, /href="\.\/static\/logo\.svg"/);

        const redirects = fs.readFileSync(path.join(outDir, "_redirects"), "utf8");
        assert.equal(redirects, "/app/* /app/index.html 200\n");

        const manifest = JSON.parse(fs.readFileSync(path.join(outDir, "web-manifest.json"), "utf8"));
        assert.equal(manifest.format, 1);
        assert.equal(manifest.title, "Spur <Demo> & App");
        assert.equal(manifest.base, "/app/");
        assert.equal(manifest.app.wasm, "app.wasm");
        assert.equal(manifest.app.loader, "app.wasm.mjs");
        assert.equal(manifest.app.wasm_bytes, 8);
        assert.ok(manifest.runtime.files.includes("app.mjs"));
        assert.ok(manifest.runtime.files.includes("apollo.css"));
        assert.ok(!manifest.runtime.files.includes("cli.mjs"));
        assert.ok(!manifest.runtime.files.includes("dev_server.mjs"));
        assert.ok(!manifest.runtime.files.includes("bundle_runtime.mjs"));
        assert.deepEqual(manifest.assets, ["static/logo.svg"]);
        assert.deepEqual(manifest.fallback, ["_redirects", "404.html"]);

        assert.ok(fs.existsSync(path.join(outDir, "spur-ui-web", "app.mjs")));
        assert.ok(fs.existsSync(path.join(outDir, "spur-ui-web", "apollo.css")));
        assert.deepEqual(fs.readFileSync(path.join(outDir, "app.wasm")), wasmBytes);
        assert.ok(fs.existsSync(path.join(outDir, "static", "logo.svg")));
        assert.equal(result.manifest.format, 1);

        // Re-staging replaces previous bundle cleanly and drops stale files.
        fs.writeFileSync(path.join(outDir, "stale.txt"), "old");
        stageWebDist({ outDir, title: "Updated App" });
        assert.ok(!fs.existsSync(path.join(outDir, "stale.txt")));
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    },
  },
  {
    name: "stageWebDist rejects reserved-name asset collisions, path traversal, and overwriting non-bundle dirs",
    async fn() {
      const tmp = makeTempDir();
      try {
        const outDir = path.join(tmp, "dist");
        assert.throws(
          () => stageWebDist({ outDir, assets: [{ dest: "INDEX.HTML", content: "bad" }] }),
          /reserved output/i,
        );
        assert.throws(
          () => stageWebDist({ outDir, assets: [{ dest: "Spur-UI-Web/override.mjs", content: "bad" }] }),
          /reserved output/i,
        );
        assert.throws(
          () => stageWebDist({ outDir, assets: [{ dest: "chunks/evil.wasm", content: "bad" }] }),
          /reserved output/i,
        );
        assert.throws(
          () => stageWebDist({ outDir, assets: [{ dest: "../escape.txt", content: "bad" }] }),
          /parent traversal/i,
        );
        assert.throws(
          () => stageWebDist({ outDir, assets: [{ dest: "/abs/path.txt", content: "bad" }] }),
          /must be relative/i,
        );
        assert.throws(
          () => stageWebDist({ outDir, base: "//evil.example/" }),
          /cannot start with/i,
        );

        const nonBundleDir = path.join(tmp, "existing");
        fs.mkdirSync(nonBundleDir);
        fs.writeFileSync(path.join(nonBundleDir, "important.txt"), "keep me");
        assert.throws(
          () => stageWebDist({ outDir: nonBundleDir }),
          /refusing to overwrite/i,
        );
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    },
  },
  {
    name: "createDevServer serves index, SPA routes, MIME types, 404s, blocks traversal, injects reload script, and streams SSE reload",
    async fn() {
      const tmp = makeTempDir();
      let dev = null;
      try {
        const distDir = path.join(tmp, "dist");
        const fakeWasm = path.join(tmp, "app.wasm");
        fs.writeFileSync(fakeWasm, Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]));
        stageWebDist({
          outDir: distDir,
          title: "Dev Server Test",
          wasmPath: fakeWasm,
        });

        dev = await createDevServer({ rootDir: distDir, port: 0, host: "127.0.0.1", liveReload: true });
        assert.match(dev.url, /^http:\/\/127\.0\.0\.1:\d+$/);

        // Root index.html + live-reload injection
        const rootRes = await rawHttpGet(dev.url, "/");
        assert.equal(rootRes.status, 200);
        assert.match(rootRes.headers["content-type"], /^text\/html/);
        assert.match(rootRes.text, /<title>Dev Server Test<\/title>/);
        assert.match(rootRes.text, new RegExp(`EventSource\\("${RELOAD_ENDPOINT}"\\)`));

        // Extensionless SPA route fallback
        const spaRes = await rawHttpGet(dev.url, "/projects/42");
        assert.equal(spaRes.status, 200);
        assert.match(spaRes.headers["content-type"], /^text\/html/);
        assert.match(spaRes.text, /<title>Dev Server Test<\/title>/);

        // Static JS runtime module MIME type
        const mjsRes = await rawHttpGet(dev.url, "/spur-ui-web/app.mjs");
        assert.equal(mjsRes.status, 200);
        assert.match(mjsRes.headers["content-type"], /^text\/javascript/);
        assert.match(mjsRes.text, /mountSpurApp/);

        // WASM MIME type
        const wasmRes = await rawHttpGet(dev.url, "/app.wasm");
        assert.equal(wasmRes.status, 200);
        assert.equal(wasmRes.headers["content-type"], "application/wasm");
        assert.equal(wasmRes.body.length, 8);

        // Missing file with extension returns 404 (not SPA fallback)
        const missingRes = await rawHttpGet(dev.url, "/missing.js");
        assert.equal(missingRes.status, 404);

        // Path traversal blocked (raw `..` and percent-encoded `%2e%2e`)
        const travRaw = await rawHttpGet(dev.url, "/../etc/passwd");
        assert.equal(travRaw.status, 403);
        const travEncoded = await rawHttpGet(dev.url, "/%2e%2e/etc/passwd");
        assert.equal(travEncoded.status, 403);

        // Live-reload SSE stream receives `event: reload` when notifyReload() is called
        const sseEvent = await new Promise((resolve, reject) => {
          const parsed = new URL(dev.url);
          let buf = "";
          const req = http.get(
            { hostname: parsed.hostname, port: Number(parsed.port), path: RELOAD_ENDPOINT },
            (res) => {
              assert.equal(res.statusCode, 200);
              assert.match(res.headers["content-type"], /^text\/event-stream/);
              res.setEncoding("utf8");
              res.on("data", (chunk) => {
                buf += chunk;
                if (buf.includes(": connected")) {
                  dev.notifyReload("test-change");
                }
                if (buf.includes("event: reload")) {
                  req.destroy();
                  resolve(buf);
                }
              });
              res.on("error", () => {});
            },
          );
          req.on("error", (err) => {
            if (!buf.includes("event: reload")) reject(err);
          });
          setTimeout(() => {
            req.destroy();
            reject(new Error(`Timed out waiting for SSE reload event; got: ${buf}`));
          }, 3000);
        });
        assert.match(sseEvent, /event: reload/);
        assert.match(sseEvent, /test-change/);
      } finally {
        if (dev) await dev.close();
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    },
  },
  {
    name: "createDevServer respects liveReload: false",
    async fn() {
      const tmp = makeTempDir();
      let dev = null;
      try {
        const distDir = path.join(tmp, "dist");
        stageWebDist({ outDir: distDir, title: "Static Mode" });
        dev = await createDevServer({ rootDir: distDir, port: 0, liveReload: false });
        const rootRes = await rawHttpGet(dev.url, "/");
        assert.equal(rootRes.status, 200);
        assert.ok(!rootRes.text.includes(RELOAD_ENDPOINT));
      } finally {
        if (dev) await dev.close();
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    },
  },
  {
    name: "scaffoldApp creates a clean starter Spur UI app using spur::ui::app and spur::ui::kit",
    async fn() {
      const tmp = makeTempDir();
      try {
        const target = path.join(tmp, "my-app");
        const { dir, appFile } = scaffoldApp(target, { title: "My Counter" });
        assert.equal(dir, path.resolve(target));
        assert.ok(fs.existsSync(appFile));
        const source = fs.readFileSync(appFile, "utf8");
        assert.match(source, /^namespace starter::web_app\b/);
        assert.match(source, /use spur::ui::app/);
        assert.match(source, /use spur::ui::kit/);
        assert.match(source, /function spurAppInit\(/);
        assert.match(source, /function spurAppEvent\(/);
        assert.match(source, /My Counter/);
        assert.deepEqual(detectSpurAppEntries(source), [
          "starter::web_app::spurAppInit",
          "starter::web_app::spurAppEvent",
        ]);
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    },
  },
  {
    name: "parseArgs parses build, dev, and init flags accurately",
    async fn() {
      const buildOpts = parseArgs([
        "build",
        "--entry",
        "app.spur",
        "-o",
        "out-dist",
        "--title",
        "My App",
        "--base",
        "/sub/",
        "--fullscreen",
        "--stage-only",
        "--asset",
        "public/logo.svg",
      ]);
      assert.equal(buildOpts.command, "build");
      assert.equal(buildOpts.entry, "app.spur");
      assert.equal(buildOpts.outDir, "out-dist");
      assert.equal(buildOpts.title, "My App");
      assert.equal(buildOpts.base, "/sub/");
      assert.equal(buildOpts.fullscreen, true);
      assert.equal(buildOpts.stageOnly, true);
      assert.deepEqual(buildOpts.assets, ["public/logo.svg"]);

      const devOpts = parseArgs(["dev", "dist", "--port", "8080", "--host", "0.0.0.0", "--no-reload"]);
      assert.equal(devOpts.command, "dev");
      assert.deepEqual(devOpts.positionals, ["dist"]);
      assert.equal(devOpts.port, 8080);
      assert.equal(devOpts.host, "0.0.0.0");
      assert.equal(devOpts.liveReload, false);

      const ssrOpts = parseArgs(["build", "--stage-only", "--prerender-html", "ssr.html"]);
      assert.equal(ssrOpts.prerenderHtml, "ssr.html");

      const autoSsrOpts = parseArgs(["build", "--entry", "app.spur", "--prerender", "--routes", "/,/docs,/about"]);
      assert.equal(autoSsrOpts.prerender, true);
      assert.deepEqual(autoSsrOpts.routes, ["/", "/docs", "/about"]);

      const headOpts = parseArgs([
        "build",
        "--stage-only",
        "--preset",
        "apollo",
        "--theme-color",
        "#171b20",
        "--head-html",
        "extra-head.html",
      ]);
      assert.equal(headOpts.preset, "apollo");
      assert.equal(headOpts.themeColor, "#171b20");
      assert.equal(headOpts.headHtml, "extra-head.html");

      // Repeatable --entry <NS::FN> and --no-tree-shake flags
      const treeShakeOpts = parseArgs([
        "build",
        "--entry",
        "app.spur",
        "--entry",
        "examples::counter::spurAppInit",
        "--entry",
        "examples::counter::spurAppEvent",
      ]);
      assert.equal(treeShakeOpts.entry, "app.spur");
      assert.deepEqual(treeShakeOpts.appEntries, [
        "examples::counter::spurAppInit",
        "examples::counter::spurAppEvent",
      ]);
      assert.equal(treeShakeOpts.treeShake, true);

      const noShakeOpts = parseArgs(["build", "app.spur", "--no-tree-shake"]);
      assert.deepEqual(noShakeOpts.positionals, ["app.spur"]);
      assert.equal(noShakeOpts.treeShake, false);
      assert.equal(noShakeOpts.wasmOpt, null);

      const wasmOptOn = parseArgs(["build", "--entry", "app.spur", "--wasm-opt"]);
      assert.equal(wasmOptOn.wasmOpt, true);

      const wasmOptOff = parseArgs(["build", "--entry", "app.spur", "--no-wasm-opt"]);
      assert.equal(wasmOptOff.wasmOpt, false);

      assert.throws(
        () => parseArgs(["build", "--entry", "app.spur", "--wasm-opt", "--no-wasm-opt"]),
        /conflicting flags/i,
      );
      assert.throws(
        () => parseArgs(["build", "--entry", "app.spur", "--no-wasm-opt", "--wasm-opt"]),
        /conflicting flags/i,
      );
    },
  },
  {
    name: "detectSpurAppEntries extracts qualified entrypoints for standard JSON, binary *Bin, and legacy salApp* apps",
    async fn() {
      const jsonApp = `
namespace examples::counter
  use spur::ui::app
  -- function spurAppInit(ignored: String) returns String
  private function helper() returns Int
  do
    return 0
  end
  function spurAppInit(route: String) returns String effects [alloc]
  do
    return ""
  end
  function spurAppEvent(state: String, raw: String) returns String effects [alloc]
  do
    return ""
  end
end
`;
      assert.deepEqual(detectSpurAppEntries(jsonApp), [
        "examples::counter::spurAppInit",
        "examples::counter::spurAppEvent",
      ]);

      const nestedNsApp = `
namespace acme::web::studio
  function spurAppInit(route: String) returns String effects [alloc]
  do
    return ""
  end
end
`;
      assert.deepEqual(detectSpurAppEntries(nestedNsApp), [
        "acme::web::studio::spurAppInit",
      ]);

      const binApp = `
namespace smoke::bin_counter
  function spurAppInitBin(route: String) returns Bytes effects [alloc]
  do
    return bytesNew()
  end
  function spurAppEventBin(state: String, raw: String) returns Bytes effects [alloc]
  do
    return bytesNew()
  end
end
`;
      assert.deepEqual(detectSpurAppEntries(binApp), [
        "smoke::bin_counter::spurAppInitBin",
        "smoke::bin_counter::spurAppEventBin",
      ]);

      const legacyApp = `
namespace legacy.sal_demo
  function salAppInit(route: String) returns String effects [alloc]
  do
    return ""
  end
  function salAppEvent(state: String, raw: String) returns String effects [alloc]
  do
    return ""
  end
end
`;
      assert.deepEqual(detectSpurAppEntries(legacyApp), [
        "legacy::sal_demo::salAppInit",
        "legacy::sal_demo::salAppEvent",
      ]);

      assert.deepEqual(detectSpurAppEntries("function spurAppInit(r: String) returns String\n"), [
        "spurAppInit",
      ]);
      assert.deepEqual(detectSpurAppEntries(""), []);
    },
  },
  {
    name: "stageWebDist embeds prerenderHtml into index.html and 404.html with data-spur-ssr=1",
    async fn() {
      const tmp = makeTempDir();
      try {
        const outDir = path.join(tmp, "dist");
        const ssrInner = '<div class="spur-col"><h1 class="spur-heading spur-h1">SSR First Paint</h1></div>';
        stageWebDist({
          outDir,
          title: "SSR Demo",
          prerenderHtml: ssrInner,
        });
        const indexHtml = fs.readFileSync(path.join(outDir, "index.html"), "utf8");
        const fallbackHtml = fs.readFileSync(path.join(outDir, "404.html"), "utf8");
        assert.equal(fallbackHtml, indexHtml, "404.html must remain byte-identical to index.html");
        assert.ok(
          indexHtml.includes(`<div id="app" class="spur-root" data-spur-ssr="1">${ssrInner}</div>`),
          "index.html must embed prerenderHtml inside #app with data-spur-ssr=1",
        );
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    },
  },
  {
    name: "mountSpurApp hydrates SSR root cleanly: clears data-spur-ssr and static children with zero duplicate DOM nodes",
    async fn() {
      const { doc, root } = mount();
      root.setAttribute("data-spur-ssr", "1");
      // Pre-populate static SSR children (not owned by dom.mjs META)
      const ssrCol = doc.createElement("div");
      ssrCol.className = "spur-col";
      const ssrH1 = doc.createElement("h1");
      ssrH1.textContent = "SSR Static Title";
      ssrCol.appendChild(ssrH1);
      root.appendChild(ssrCol);
      const extraStatic = doc.createElement("p");
      extraStatic.textContent = "Extra SSR Sibling";
      root.appendChild(extraStatic);
      assert.equal(root.childNodes.length, 2);

      const win = new FakeNode(doc);
      win.document = doc;
      win.scrollTo = () => {};
      win.setTimeout = setTimeout;
      win.location = { href: "https://app.example/", origin: "https://app.example", pathname: "/", search: "", hash: "", protocol: "https:" };
      win.history = { pushState: () => {}, replaceState: () => {} };

      const spur = {
        spurAppInit: () => JSON.stringify({
          v: 1,
          title: "Hydrated App",
          tree: {
            k: "col",
            c: [
              { k: "heading", level: 1, text: "Live WASM Title" },
              { k: "button", id: "go", text: "Click" },
            ],
          },
        }),
        spurAppEvent: () => "",
      };

      const app = await mountSpurApp({ root, spur, win, doc });
      assert.equal(root.hasAttribute("data-spur-ssr"), false, "data-spur-ssr removed on hydration");
      assert.equal(root.getAttribute("data-spur-hydrated"), "1", "data-spur-hydrated=1 set on hydration");
      assert.equal(root.childNodes.length, 1, "zero duplicate root children after hydration");
      assert.equal(root.firstChild.childNodes.length, 2);
      assert.equal(root.firstChild.childNodes[0].textContent, "Live WASM Title");
      assert.equal(root.firstChild.childNodes[1].textContent, "Click");
      assert.equal(doc.title, "Hydrated App");
      app.destroy();
    },
  },
  {
    name: "renderFrameToSsr emits Zero-FOUC HTML+CSS with dedup, XSS safety, inputType, dir, aria-sort, and synced a11y IDs",
    async fn() {
      const cardSx = {
        base: { bg: "#0f172a", radiusPx: 12, gradient: { angle: 135, from: "#3b82f6", to: "#8b5cf6" } },
        hover: { ty: -4, scale: 105 },
        md: { cols: 3 },
        rules: [{ q: { k: "cq_min", px: 480 }, p: { fontPx: 18 } }],
      };
      const frame = {
        v: 1,
        title: "Zero-FOUC <SSR>",
        tree: {
          k: "col",
          dir: "rtl",
          sx: { base: { container: true } },
          c: [
            { k: "box", sx: cardSx, c: [{ k: "text", text: "Card <1> & \"quote\"" }] },
            { k: "box", sx: cardSx, c: [{ k: "text", text: "Card 2" }] },
            { k: "input", id: "pw", inputType: "password", placeholder: "Secret", readOnly: true, disabled: true, a11y: { describedBy: "pw-help", busy: true } },
            { k: "text", id: "pw-help", text: "Must be 12+ chars" },
            { k: "button", id: "sort-btn", text: "Name", a11y: { role: "columnheader", sort: "ascending" } },
            { k: "link", href: "javascript:alert(1)", text: "Evil" },
            { k: "link", href: "https://spur.dev/docs", text: "Docs" },
            { k: "link", href: "/install.sh", text: "Install", reload: true },
            { k: "link", href: "/guide/", text: "Guide", newTab: true },
            { k: "link", href: "https://github.com/Spur-lang/spur-ui", text: "GitHub", newTab: true },
            {
              k: "svg",
              viewBox: "0 0 24 24",
              aria: "Badge",
              shapes: [
                { t: "circle", x: 12, y: 12, r: 8, fill: "#22c55e" },
                { t: "path", d: 'M0 0"><script>alert(1)</script>', fill: "#fff" },
              ],
            },
          ],
        },
      };
      const res = renderFrameToSsr(JSON.stringify(frame));
      assert.equal(res.title, "Zero-FOUC <SSR>");
      assert.match(res.html, /<div class="spur-col spur-x-[a-z0-9]+" dir="rtl">/);
      assert.ok(res.html.includes("Card &lt;1&gt; &amp; &quot;quote&quot;"));
      assert.match(res.html, /<input type="password" class="spur-input" data-spur-id="pw" aria-label="Secret" aria-busy="true" aria-describedby="pw-help" id="pw" placeholder="Secret" disabled readonly>/);
      assert.match(res.html, /<p class="spur-text" data-spur-id="pw-help" id="pw-help">Must be 12\+ chars<\/p>/);
      assert.match(res.html, /role="columnheader"/);
      assert.match(res.html, /aria-sort="ascending"/);
      assert.ok(!res.html.includes("javascript:"));
      assert.ok(!res.html.includes("<script>"));
      assert.match(res.html, /<a class="spur-link" href="https:\/\/spur\.dev\/docs" rel="noopener noreferrer">Docs<\/a>/);
      assert.match(res.html, /<a class="spur-link" href="\/install\.sh" data-spur-reload="1">Install<\/a>/);
      assert.match(res.html, /<a class="spur-link" href="\/guide\/" target="_blank" rel="noopener noreferrer">Guide<\/a>/);
      assert.match(res.html, /<a class="spur-link" href="https:\/\/github\.com\/Spur-lang\/spur-ui" target="_blank" rel="noopener noreferrer">GitHub<\/a>/);
      assert.ok(!res.html.includes('rel="noopener noreferrer" rel="noopener noreferrer"'));
      assert.match(res.html, /<circle cx="12" cy="12" r="8" fill="#22c55e"><\/circle>/);
      assert.ok(res.css.includes("container-type:inline-size"));
      assert.ok(res.css.includes("linear-gradient(135deg,#3b82f6,#8b5cf6)"));
      assert.ok(res.css.includes("@media (min-width:768px)"));
      assert.ok(res.css.includes("@container (min-width:480px)"));
      // Deduplication across the two identical cards
      const matches = res.css.match(/linear-gradient\(135deg,#3b82f6,#8b5cf6\)/g) ?? [];
      assert.equal(matches.length, 1, "identical card styles must emit exactly one CSS rule");
    },
  },
  {
    name: "prerenderWasmRoutes loads via loadSpur + resolveSpurApp and stageWebDist writes prerenderCss + multi-route HTML",
    async fn() {
      const tmp = makeTempDir();
      try {
        const fakeWasm = path.join(tmp, "app.wasm");
        const fakeLoader = path.join(tmp, "app.wasm.mjs");
        fs.writeFileSync(fakeWasm, Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]));
        fs.writeFileSync(
          fakeLoader,
          `export async function instantiateSpur() {
            return {
              spurAppInit(route) {
                if (route === "/docs") {
                  return JSON.stringify({
                    v: 1,
                    title: "Docs Page",
                    tree: { k: "col", sx: { base: { bg: "#1e293b" } }, c: [{ k: "heading", level: 1, text: "Docs" }] },
                  });
                }
                return JSON.stringify({
                  v: 1,
                  title: "Home Page",
                  tree: { k: "col", sx: { base: { bg: "#0f172a" } }, c: [{ k: "heading", level: 1, text: "Home" }] },
                });
              },
              spurAppEvent() { return ""; },
            };
          }\n`,
        );

        const routeMap = await prerenderWasmRoutes({
          wasmPath: fakeWasm,
          loaderPath: fakeLoader,
          routes: ["/", "/docs"],
        });
        assert.equal(routeMap.size, 2);
        assert.equal(routeMap.get("/").title, "Home Page");
        assert.equal(routeMap.get("/docs").title, "Docs Page");

        const outDir = path.join(tmp, "dist");
        const staged = stageWebDist({
          outDir,
          title: "Fallback Title",
          wasmPath: fakeWasm,
          loaderPath: fakeLoader,
          prerenderRoutes: routeMap,
        });
        assert.deepEqual(staged.prerenderedRoutes, ["/", "/docs"]);
        assert.ok(!staged.runtimeFiles.includes("ssr.mjs"), "ssr.mjs is Node-only and must not be copied to browser runtime");

        const indexHtml = fs.readFileSync(path.join(outDir, "index.html"), "utf8");
        const fallbackHtml = fs.readFileSync(path.join(outDir, "404.html"), "utf8");
        const docsHtml = fs.readFileSync(path.join(outDir, "docs", "index.html"), "utf8");
        assert.equal(fallbackHtml, indexHtml, "404.html must match root index.html");
        assert.match(indexHtml, /<title>Home Page<\/title>/);
        assert.match(indexHtml, /<style data-spur-ssr-sheet="1">[\s\S]*#0f172a[\s\S]*<\/style>/);
        assert.match(indexHtml, /data-spur-ssr="1"[^>]*>.*Home/);
        assert.match(docsHtml, /<title>Docs Page<\/title>/);
        assert.match(docsHtml, /<style data-spur-ssr-sheet="1">[\s\S]*#1e293b[\s\S]*<\/style>/);
        assert.match(docsHtml, /data-spur-ssr="1"[^>]*>.*Docs/);

        // Escape </style> breakout in prerenderCss and reject unsafe prerenderRoutes
        const safeOut = path.join(tmp, "dist-safe");
        stageWebDist({
          outDir: safeOut,
          title: "Safe CSS",
          prerenderCss: ".a{color:red}</style><script>alert(1)</script>",
        });
        const safeHtml = fs.readFileSync(path.join(safeOut, "index.html"), "utf8");
        assert.ok(!safeHtml.includes("</style><script>"));
        assert.ok(safeHtml.includes("<\\/style>"));
        assert.ok(safeHtml.includes("<\\/script>"));

        assert.throws(
          () => stageWebDist({ outDir: path.join(tmp, "bad1"), prerenderRoutes: { "/../escape": { html: "x" } } }),
          /invalid path segment/i,
        );
        assert.throws(
          () => stageWebDist({ outDir: path.join(tmp, "bad2"), prerenderRoutes: { "/spur-ui-web": { html: "x" } } }),
          /reserved output/i,
        );
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    },
  },
  {
    name: "renderIndexHtml and stageWebDist support preset, themeColor, and headHtml with strict validation",
    async fn() {
      const tmp = makeTempDir();
      try {
        const outDir = path.join(tmp, "dist-apollo");
        const headSnippet = '<meta property="og:title" content="Spur">\n<link rel="canonical" href="https://spur.dev/">';
        const routes = new Map([
          ["/", { title: "Home", html: "<p>Home</p>", css: "" }],
          ["/docs", { title: "Docs", html: "<p>Docs</p>", css: "" }],
        ]);
        stageWebDist({
          outDir,
          title: "Apollo Site",
          preset: "apollo",
          themeColor: "#171b20",
          headHtml: headSnippet,
          prerenderRoutes: routes,
        });

        const indexHtml = fs.readFileSync(path.join(outDir, "index.html"), "utf8");
        const docsHtml = fs.readFileSync(path.join(outDir, "docs", "index.html"), "utf8");
        for (const html of [indexHtml, docsHtml]) {
          assert.ok(html.includes('<html lang="en" data-spur-preset="apollo">'));
          assert.ok(html.includes('<meta name="theme-color" content="#171b20">'));
          assert.ok(html.includes(`${headSnippet}\n</head>`));
        }

        // rgb() and rgba() themeColor accepted
        const rgbHtml = renderIndexHtml({ title: "RGB", themeColor: "rgb(23, 27, 32)" });
        assert.ok(rgbHtml.includes('<meta name="theme-color" content="rgb(23, 27, 32)">'));
        const rgbaHtml = renderIndexHtml({ title: "RGBA", themeColor: "rgba(23, 27, 32, 0.9)" });
        assert.ok(rgbaHtml.includes('<meta name="theme-color" content="rgba(23, 27, 32, 0.9)">'));

        // Fail closed on invalid preset and themeColor
        assert.throws(() => renderIndexHtml({ preset: "Apollo" }), /preset/i);
        assert.throws(() => renderIndexHtml({ preset: 'apollo"><script>' }), /preset/i);
        assert.throws(() => renderIndexHtml({ preset: "a".repeat(33) }), /preset/i);
        assert.throws(() => renderIndexHtml({ themeColor: '#000" onload="alert(1)' }), /themeColor/i);
        assert.throws(() => renderIndexHtml({ themeColor: "rgb(300, 0, 0)" }), /themeColor/i);
        assert.throws(() => renderIndexHtml({ themeColor: "var(--spur-bg)" }), /themeColor/i);
        assert.throws(
          () => stageWebDist({ outDir: path.join(tmp, "bad-preset"), preset: "BAD!" }),
          /preset/i,
        );
        assert.throws(
          () => stageWebDist({ outDir: path.join(tmp, "bad-color"), themeColor: "javascript:1" }),
          /themeColor/i,
        );
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    },
  },
];

let failed = 0;
for (const { name, fn } of cases) {
  try {
    await fn();
    console.log(`ok - ${name}`);
  } catch (err) {
    failed += 1;
    console.log(`not ok - ${name}\n  ${err?.stack ?? err}`);
  }
}
console.log(`\n${cases.length - failed}/${cases.length} passed`);
if (failed) process.exitCode = 1;
