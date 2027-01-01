// Self-contained Node test suite for packages/spur-ui-web/bundle_runtime.mjs + cli.mjs --bundle/--gzip.
// Run: node packages/spur-ui-web/tests/bundle_runtime_test.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath, pathToFileURL } from "node:url";
import { bundleApolloCss, bundleRuntimeJs, bundleRuntimeWithLazyChunks } from "../bundle_runtime.mjs";
import { parseArgs, renderIndexHtml, stageWebDist } from "../cli.mjs";
import { KIND_BY_ID, OP } from "../binary_patch.mjs";
import { FakeNode, fire, mount } from "./dom_shim.mjs";

const RUNTIME_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const KIND_ID = Object.fromEntries(KIND_BY_ID.map((k, i) => [k, i]));
const utf8Encoder = new TextEncoder();

function makeTempDir(prefix = "spur-bundle-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFakeWin(doc) {
  const win = new FakeNode(doc);
  win.document = doc;
  win.scrollTo = () => {};
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.innerWidth = 1280;
  win.innerHeight = 800;
  win.devicePixelRatio = 2;
  win.location = {
    href: "https://app.example/",
    origin: "https://app.example",
    pathname: "/",
    search: "",
    hash: "",
    protocol: "https:",
  };
  win.history = {
    state: null,
    pushState(state, _title, url) {
      this.state = state;
      if (typeof url === "string") {
        const u = new URL(url, win.location.origin);
        win.location.pathname = u.pathname;
        win.location.search = u.search;
        win.location.hash = u.hash;
        win.location.href = u.href;
      }
    },
    replaceState(state, _title, url) {
      this.pushState(state, _title, url);
    },
  };
  return win;
}

function encodeSpbp(ops) {
  const chunks = [];
  const pushU8 = (v) => chunks.push(Uint8Array.of(v & 0xff));
  const pushU16 = (v) => chunks.push(Uint8Array.of(v & 0xff, (v >>> 8) & 0xff));
  const pushU32 = (v) => chunks.push(Uint8Array.of(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff));
  const pushStr = (s) => {
    const b = utf8Encoder.encode(s ?? "");
    pushU32(b.byteLength);
    if (b.byteLength > 0) chunks.push(b);
  };
  chunks.push(Uint8Array.of(0x53, 0x50, 0x42, 0x50)); // "SPBP"
  pushU16(1);
  pushU16(0);
  pushU32(ops.length);
  for (const op of ops) {
    pushU8(op.op);
    if (op.op === OP.CREATE_NODE) {
      pushU32(op.nodeId);
      pushU8(op.kindId);
      pushStr(op.key);
      pushStr(op.id);
      pushStr(op.text);
      pushStr(op.href);
      pushStr(op.src);
      pushStr(op.alt);
      pushStr(op.placeholder);
      pushStr(op.value);
      pushU8(op.flags ?? 0);
      pushU8(op.level ?? 0);
      pushStr(op.aria);
      pushStr(op.styleJson);
    } else if (op.op === OP.SET_TEXT) {
      pushU32(op.nodeId);
      pushStr(op.text);
    } else if (op.op === OP.APPEND_CHILD) {
      pushU32(op.parentId);
      pushU32(op.childId);
    } else if (op.op === OP.SET_ROOT) {
      pushU32(op.rootId);
    } else {
      throw new Error(`unsupported test op: ${op.op}`);
    }
  }
  const total = chunks.reduce((n, c) => n + c.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.byteLength; }
  return out;
}

function encodeSpbf({ title = "", hasState = false, state = "", cmds = [], patchBytes }) {
  const chunks = [];
  const pushU16 = (v) => chunks.push(Uint8Array.of(v & 0xff, (v >>> 8) & 0xff));
  const pushU32 = (v) => chunks.push(Uint8Array.of(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff));
  const pushStr = (s) => {
    const b = utf8Encoder.encode(s ?? "");
    pushU32(b.byteLength);
    if (b.byteLength > 0) chunks.push(b);
  };
  chunks.push(Uint8Array.of(0x53, 0x50, 0x42, 0x46)); // "SPBF"
  pushU16(1);
  pushU16(hasState ? 1 : 0);
  pushStr(title);
  pushStr(hasState ? state : "");
  pushStr(JSON.stringify(cmds));
  pushU32(patchBytes.byteLength);
  chunks.push(patchBytes);
  const total = chunks.reduce((n, c) => n + c.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.byteLength; }
  return out;
}

const cssResult = bundleApolloCss(RUNTIME_DIR);
const jsResult = bundleRuntimeJs(RUNTIME_DIR);

const cases = [
  {
    name: "bundleApolloCss flattens all 8 apollo*.css sheets, preserves descendant selectors & #dca54a, and shrinks raw bytes",
    async fn() {
      const sourceFiles = [
        "apollo.css",
        "apollo_theme.css",
        "apollo_layout.css",
        "apollo_controls.css",
        "apollo_forms.css",
        "apollo_utils.css",
        "apollo_gpu.css",
        "apollo_responsive.css",
      ];
      const unminifiedBytes = sourceFiles.reduce(
        (sum, name) => sum + fs.statSync(path.join(RUNTIME_DIR, name)).size,
        0,
      );

      assert.equal(cssResult.sourceCount, 8, "all 8 apollo CSS files must be flattened");
      assert.ok(!cssResult.css.includes("@import"), "zero @import directives may remain");
      assert.ok(!cssResult.css.includes("/*"), "CSS block comments must be stripped");
      assert.ok(
        cssResult.css.includes('[data-spur-preset="apollo"] [data-spur-theme="dark"]'),
        "descendant selector spacing must be preserved",
      );
      assert.ok(
        cssResult.css.includes('[data-spur-preset="apollo"] [data-spur-theme="light"]'),
        "light descendant selector spacing must be preserved",
      );
      assert.ok(cssResult.css.includes("--apollo-ochre:#dca54a"), "Apollo Dark ochre must be canonical S4-B #dca54a");
      assert.ok(cssResult.css.includes("--apollo-ochre:#c99536"), "Apollo Light ochre must remain #c99536");
      assert.ok(cssResult.css.includes("--spur-accent:#a97a22"), "Apollo Light accent must remain #a97a22");
      assert.ok(cssResult.css.includes("--spur-code-accent:#e57249"), "Apollo Dark code keyword Terracotta must be bundled");
      assert.ok(cssResult.css.includes("--spur-code-teal:#66a3b8"), "Apollo Dark code type Teal must be bundled");
      assert.ok(cssResult.css.includes("--spur-code-ochre:#dca54a"), "Apollo Dark code number Ochre must be bundled");
      assert.ok(cssResult.css.includes("--spur-code-success:#6fa36b"), "Apollo Dark code string Sage must be bundled");
      assert.ok(cssResult.css.includes("--spur-code-danger:#f2646d"), "Apollo Dark code danger Coral must be bundled");
      assert.ok(cssResult.css.includes("--spur-code-muted:rgba(244,235,217,0.56)"), "Apollo Dark code muted must be bundled");
      assert.ok(cssResult.css.includes("--spur-code-accent:#c4532b"), "Apollo Light code keyword Terracotta must be bundled");
      assert.ok(cssResult.css.includes("--spur-code-teal:#2b677a"), "Apollo Light code type Teal must be bundled");
      assert.ok(cssResult.css.includes("--spur-code-ochre:#a97a22"), "Apollo Light code number Ochre must be bundled");
      assert.ok(cssResult.css.includes("--spur-code-success:#16794f"), "Apollo Light code string Emerald must be bundled");
      assert.ok(cssResult.css.includes("--spur-code-danger:#c42b3a"), "Apollo Light code danger Crimson must be bundled");
      assert.ok(cssResult.css.includes("--spur-code-muted:rgba(23,27,32,0.56)"), "Apollo Light code muted must be bundled");
      assert.ok(
        cssResult.css.includes(".spur-code .spur-tone-accent{color:var(--spur-code-accent,var(--spur-accent))}"),
        "scoped .spur-code syntax tone selector must be preserved",
      );
      assert.ok(cssResult.css.includes("calc(100vw - 2rem)"), "calc() operator whitespace must be preserved");
      assert.ok(cssResult.css.includes("rgb(244 235 217 / 0.64)"), "rgb() space syntax must be preserved");
      assert.ok(cssResult.rawBytes < unminifiedBytes, "minified CSS must be smaller than combined sources");
      assert.ok(cssResult.gzipBytes > 0 && cssResult.gzipBytes < cssResult.rawBytes);
      assert.equal(cssResult.rawBytes, Buffer.byteLength(cssResult.css, "utf8"));
      assert.equal(cssResult.gzipBytes, zlib.gzipSync(Buffer.from(cssResult.css, "utf8"), { level: 9 }).length);

      // Security: reject external URLs and path traversal in CSS @import
      const tmp = makeTempDir();
      try {
        fs.writeFileSync(path.join(tmp, "apollo.css"), '@import url("https://evil.example/a.css");\n');
        assert.throws(() => bundleApolloCss(tmp), /local relative path/i);
        fs.writeFileSync(path.join(tmp, "apollo.css"), '@import "../escape.css";\n');
        assert.throws(() => bundleApolloCss(tmp), /not found|escapes runtimeDir/i);
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    },
  },
  {
    name: "bundleRuntimeJs emits a valid single-file ES module that boots, renders, clicks, and updates state in JSON mode",
    async fn() {
      assert.ok(jsResult.moduleCount >= 25, `expected full runtime module graph, got ${jsResult.moduleCount}`);
      assert.ok(jsResult.rawBytes > 0 && jsResult.gzipBytes > 0 && jsResult.gzipBytes < jsResult.rawBytes);
      assert.ok(jsResult.js.includes('import("./gpu.mjs")'), "lazy spur-gpu dynamic import preserved");
      assert.ok(jsResult.js.includes('import("./island_gfx.mjs")'), "lazy spur-gfx dynamic import preserved");
      assert.ok(!jsResult.js.includes("node:fs"), "Node-only modules must never enter browser bundle");
      assert.ok(!jsResult.js.includes("createDevServer"), "dev_server.mjs must never enter browser bundle");

      const tmp = makeTempDir();
      try {
        const bundlePath = path.join(tmp, "spur-ui.min.mjs");
        fs.writeFileSync(bundlePath, jsResult.js, "utf8");
        const mod = await import(pathToFileURL(bundlePath).href);
        assert.equal(typeof mod.mountSpurApp, "function");
        assert.equal(mod.mountSalApp, mod.mountSpurApp);
        assert.equal(typeof mod.readViewport, "function");
        assert.equal(typeof mod.createViewportWatcher, "function");
        assert.equal(typeof mod.normalizeEvent, "function");
        assert.equal(typeof mod.parseFrame, "function");

        const { doc, root } = mount();
        const win = makeFakeWin(doc);
        const render = (n) => JSON.stringify({
          v: 1,
          title: `Count ${n}`,
          state: String(n),
          tree: {
            k: "col",
            c: [
              { k: "heading", level: 1, text: `Count: ${n}` },
              { k: "button", id: "inc", text: "Increment" },
            ],
          },
        });
        const spur = {
          spurAppInit: () => render(0),
          spurAppEvent: (state, rawEv) => {
            const ev = JSON.parse(rawEv);
            const cur = Number(state || "0");
            return render(ev.kind === "click" && ev.id === "inc" ? cur + 1 : cur);
          },
        };

        // Deliberately omit `dom` and `router` seams so the bundled single-file runtime executes both!
        const app = await mod.mountSpurApp({ root, spur, win, doc });
        assert.equal(app.transport, "json");
        assert.equal(app.appState, "0");
        assert.equal(doc.title, "Count 0");
        assert.equal(root.firstChild.childNodes[0].textContent, "Count: 0");

        const btn = root.firstChild.childNodes[1];
        fire(btn, "click");
        assert.equal(app.appState, "1");
        assert.equal(doc.title, "Count 1");
        assert.equal(root.firstChild.childNodes[0].textContent, "Count: 1");

        fire(btn, "click");
        assert.equal(app.appState, "2");
        assert.equal(doc.title, "Count 2");
        assert.equal(root.firstChild.childNodes[0].textContent, "Count: 2");
        app.destroy();
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    },
  },
  {
    name: "bundleRuntimeJs single-file ES module boots, renders, clicks, and updates state in binary SPBF/SPBP patch mode",
    async fn() {
      const tmp = makeTempDir();
      try {
        const bundlePath = path.join(tmp, "spur-ui.bin-test.min.mjs");
        fs.writeFileSync(bundlePath, jsResult.js, "utf8");
        const mod = await import(pathToFileURL(bundlePath).href);

        const { doc, root } = mount();
        const win = makeFakeWin(doc);
        const spur = {
          spurAppInitBin() {
            const patchBytes = encodeSpbp([
              { op: OP.CREATE_NODE, nodeId: 0, kindId: KIND_ID.col },
              { op: OP.CREATE_NODE, nodeId: 1, kindId: KIND_ID.heading, text: "BinCount: 0", level: 1 },
              { op: OP.CREATE_NODE, nodeId: 2, kindId: KIND_ID.button, id: "bin-inc", text: "+1" },
              { op: OP.APPEND_CHILD, parentId: 0, childId: 1 },
              { op: OP.APPEND_CHILD, parentId: 0, childId: 2 },
              { op: OP.SET_ROOT, rootId: 0 },
            ]);
            return encodeSpbf({ title: "Bin 0", hasState: true, state: "0", patchBytes });
          },
          spurAppEventBin(state, rawEv) {
            const ev = JSON.parse(rawEv);
            const next = ev.kind === "click" && ev.id === "bin-inc" ? Number(state || "0") + 1 : Number(state || "0");
            const patchBytes = encodeSpbp([
              { op: OP.SET_TEXT, nodeId: 1, text: `BinCount: ${next}` },
            ]);
            return encodeSpbf({ title: `Bin ${next}`, hasState: true, state: String(next), patchBytes });
          },
        };

        const app = await mod.mountSpurApp({ root, spur, win, doc });
        assert.equal(app.transport, "binary");
        assert.equal(app.appState, "0");
        assert.equal(doc.title, "Bin 0");
        assert.equal(root.firstChild.childNodes[0].textContent, "BinCount: 0");

        const btn = root.firstChild.childNodes[1];
        fire(btn, "click");
        assert.equal(app.appState, "1");
        assert.equal(doc.title, "Bin 1");
        assert.equal(root.firstChild.childNodes[0].textContent, "BinCount: 1");

        fire(btn, "click");
        assert.equal(app.appState, "2");
        assert.equal(doc.title, "Bin 2");
        assert.equal(root.firstChild.childNodes[0].textContent, "BinCount: 2");
        app.destroy();
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    },
  },
  {
    name: "stageWebDist({ bundle: true, gzip: true }) emits bundled runtime + lazy GPU/GFX chunks + .gz siblings, wires HTML, and lazy chunks import cleanly in Node",
    async fn() {
      const cliOpts = parseArgs(["build", "--stage-only", "--bundle", "--gzip", "-o", "dist"]);
      assert.equal(cliOpts.bundle, true);
      assert.equal(cliOpts.gzip, true);
      assert.equal(cliOpts.hashAssets, false);
      const defaultOpts = parseArgs(["build", "--stage-only"]);
      assert.equal(defaultOpts.bundle, false);
      assert.equal(defaultOpts.gzip, false);
      assert.equal(defaultOpts.hashAssets, false);

      const bundledHtml = renderIndexHtml({ title: "Bundled", bundle: true });
      assert.match(bundledHtml, /<link rel="stylesheet" href="\.\/spur-ui-web\/spur-ui\.min\.css">/);
      assert.match(bundledHtml, /<link rel="modulepreload" href="\.\/spur-ui-web\/spur-ui\.min\.mjs">/);
      assert.match(bundledHtml, /import \{ mountSpurApp \} from "\.\/spur-ui-web\/spur-ui\.min\.mjs";/);
      assert.ok(!bundledHtml.includes("apollo.css"));
      assert.ok(!bundledHtml.includes("./spur-ui-web/app.mjs"));

      const tmp = makeTempDir();
      try {
        const outDir = path.join(tmp, "dist-bundled");
        const fakeWasm = path.join(tmp, "app.wasm");
        const fakeLoader = path.join(tmp, "app.wasm.mjs");
        fs.writeFileSync(fakeWasm, Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]));
        fs.writeFileSync(fakeLoader, "export async function instantiateSpur() { return {}; }\n");

        const routes = new Map([
          ["/", { title: "Home", html: "<h1>Home</h1>", css: "" }],
          ["/docs", { title: "Docs", html: "<h1>Docs</h1>", css: "" }],
        ]);

        const staged = stageWebDist({
          outDir,
          title: "Bundled App",
          wasmPath: fakeWasm,
          loaderPath: fakeLoader,
          prerenderRoutes: routes,
          bundle: true,
          gzip: true,
        });

        const expectedRuntimeFiles = [
          "gpu.min.mjs",
          "island_gfx.min.mjs",
          "spur-ui.min.css",
          "spur-ui.min.mjs",
        ];
        assert.equal(staged.hashAssets, false);
        assert.deepEqual(staged.runtimeFiles, expectedRuntimeFiles);
        assert.deepEqual(staged.manifest.runtime.files, expectedRuntimeFiles);
        assert.ok(staged.bundleStats.js.rawBytes > 0 && staged.bundleStats.css.rawBytes > 0);
        assert.ok(staged.bundleStats.js.gzipBytes < 45 * 1024, `spur-ui.min.mjs gzip should stay lean, got ${staged.bundleStats.js.gzipBytes}`);
        assert.ok(staged.bundleStats.lazyChunks["gpu.min.mjs"].moduleCount >= 6);
        assert.equal(staged.bundleStats.lazyChunks["island_gfx.min.mjs"].moduleCount, 1);

        const runtimeEntries = fs.readdirSync(path.join(outDir, "spur-ui-web")).sort();
        assert.deepEqual(runtimeEntries, [
          "gpu.min.mjs",
          "gpu.min.mjs.gz",
          "island_gfx.min.mjs",
          "island_gfx.min.mjs.gz",
          "spur-ui.min.css",
          "spur-ui.min.css.gz",
          "spur-ui.min.mjs",
          "spur-ui.min.mjs.gz",
        ]);

        // Verify spur-ui.min.mjs rewrites lazy dynamic imports to staged lazy chunks (zero 404s)
        const mainBundleSrc = fs.readFileSync(path.join(outDir, "spur-ui-web", "spur-ui.min.mjs"), "utf8");
        assert.ok(mainBundleSrc.includes('import("./gpu.min.mjs")'), "main bundle must import ./gpu.min.mjs");
        assert.ok(mainBundleSrc.includes('import("./island_gfx.min.mjs")'), "main bundle must import ./island_gfx.min.mjs");
        assert.ok(!mainBundleSrc.includes('import("./gpu.mjs")'), "unbundled ./gpu.mjs import must be rewritten");
        assert.ok(!mainBundleSrc.includes('import("./island_gfx.mjs")'), "unbundled ./island_gfx.mjs import must be rewritten");

        // Actually import bundled main + lazy GPU/GFX chunks in Node
        const gpuMod = await import(pathToFileURL(path.join(outDir, "spur-ui-web", "gpu.min.mjs")).href);
        assert.equal(typeof gpuMod.mountSpurGpu, "function");
        assert.equal(gpuMod.mountSalGpu, gpuMod.mountSpurGpu);
        assert.equal(typeof gpuMod.readGpuProps, "function");
        assert.equal(typeof gpuMod.ACT, "object");

        const gfxMod = await import(pathToFileURL(path.join(outDir, "spur-ui-web", "island_gfx.min.mjs")).href);
        assert.equal(typeof gfxMod.mountSpurGfx, "function");
        assert.equal(typeof gfxMod.createSpurGfxIsland, "function");

        // Exercise built-in lazy spur-gfx island through the staged spur-ui.min.mjs bundle
        const mainMod = await import(pathToFileURL(path.join(outDir, "spur-ui-web", "spur-ui.min.mjs")).href);
        const { doc, root } = mount();
        const win = makeFakeWin(doc);
        const app = await mainMod.mountSpurApp({
          root,
          win,
          doc,
          spur: {
            spurAppInit: () => JSON.stringify({
              v: 1,
              title: "Gfx Island",
              tree: {
                k: "island",
                island: "spur-gfx",
                chunk: JSON.stringify({ width: 320, height: 180 }),
              },
            }),
            spurAppEvent: () => "",
          },
        });
        // Wait for async lazy island import to resolve and mount canvas
        await new Promise((r) => setTimeout(r, 30));
        const islandEl = root.firstChild;
        assert.ok(islandEl, "island host element rendered");
        assert.ok(
          islandEl.childNodes.some((c) => c.tagName === "CANVAS"),
          "lazy spur-gfx chunk resolved from spur-ui.min.mjs and mounted <canvas>",
        );
        app.destroy();

        const indexHtml = fs.readFileSync(path.join(outDir, "index.html"), "utf8");
        const fallbackHtml = fs.readFileSync(path.join(outDir, "404.html"), "utf8");
        const docsHtml = fs.readFileSync(path.join(outDir, "docs", "index.html"), "utf8");
        assert.equal(fallbackHtml, indexHtml);
        for (const html of [indexHtml, docsHtml]) {
          assert.match(html, /href="\.\/spur-ui-web\/spur-ui\.min\.css"/);
          assert.match(html, /href="\.\/spur-ui-web\/spur-ui\.min\.mjs"/);
          assert.match(html, /import \{ mountSpurApp \} from "\.\/spur-ui-web\/spur-ui\.min\.mjs";/);
        }

        // Verify all .gz siblings exist and decompress byte-identically to their originals
        const expectedGz = [
          "app.wasm",
          "app.wasm.mjs",
          "docs/index.html",
          "index.html",
          "spur-ui-web/gpu.min.mjs",
          "spur-ui-web/island_gfx.min.mjs",
          "spur-ui-web/spur-ui.min.css",
          "spur-ui-web/spur-ui.min.mjs",
        ];
        assert.deepEqual(staged.gzipFiles, expectedGz.map((f) => `${f}.gz`));
        for (const rel of expectedGz) {
          const orig = fs.readFileSync(path.join(outDir, rel));
          const gz = fs.readFileSync(path.join(outDir, `${rel}.gz`));
          assert.deepEqual(zlib.gunzipSync(gz), orig, `${rel}.gz must round-trip cleanly`);
        }

        // Verify bundle without gzip writes only the 4 bundled files in spur-ui-web/
        const outNoGz = path.join(tmp, "dist-no-gz");
        stageWebDist({ outDir: outNoGz, title: "Bundled Only", bundle: true, gzip: false });
        assert.deepEqual(
          fs.readdirSync(path.join(outNoGz, "spur-ui-web")).sort(),
          expectedRuntimeFiles,
        );
        assert.equal(fs.existsSync(path.join(outNoGz, "index.html.gz")), false);
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    },
  },
  {
    name: "bundleRuntimeWithLazyChunks supports custom filenameFor fingerprinting with cascading import rewrites",
    async fn() {
      const pack = bundleRuntimeWithLazyChunks(RUNTIME_DIR, {
        filenameFor: (logicalName) => logicalName.replace(".min.mjs", ".deadbeef.min.mjs"),
      });
      assert.equal(pack.chunks.length, 2);
      assert.deepEqual(
        pack.chunks.map((c) => c.fileName),
        ["gpu.deadbeef.min.mjs", "island_gfx.deadbeef.min.mjs"],
      );
      assert.ok(pack.main.js.includes('import("./gpu.deadbeef.min.mjs")'));
      assert.ok(pack.main.js.includes('import("./island_gfx.deadbeef.min.mjs")'));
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

console.log(
  `\nBundle sizes:\n` +
  `  spur-ui.min.mjs: ${(jsResult.rawBytes / 1024).toFixed(2)} KB raw (${jsResult.rawBytes} B) / ${(jsResult.gzipBytes / 1024).toFixed(2)} KB gzip (${jsResult.gzipBytes} B) [${jsResult.moduleCount} modules]\n` +
  `  spur-ui.min.css: ${(cssResult.rawBytes / 1024).toFixed(2)} KB raw (${cssResult.rawBytes} B) / ${(cssResult.gzipBytes / 1024).toFixed(2)} KB gzip (${cssResult.gzipBytes} B) [${cssResult.sourceCount} sheets]`,
);
console.log(`\n${cases.length - failed}/${cases.length} passed`);
if (failed) process.exitCode = 1;
