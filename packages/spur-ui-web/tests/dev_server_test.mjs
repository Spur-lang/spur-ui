// Self-contained Node test suite for packages/spur-ui-web/{dev_server.mjs,cli.mjs} (zero npm deps).
// Run: node packages/spur-ui-web/tests/dev_server_test.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createDevServer, RELOAD_ENDPOINT } from "../dev_server.mjs";
import { parseArgs, scaffoldApp, stageWebDist } from "../cli.mjs";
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
        assert.match(source, /use spur::ui::app/);
        assert.match(source, /use spur::ui::kit/);
        assert.match(source, /function spurAppInit\(/);
        assert.match(source, /function spurAppEvent\(/);
        assert.match(source, /My Counter/);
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
