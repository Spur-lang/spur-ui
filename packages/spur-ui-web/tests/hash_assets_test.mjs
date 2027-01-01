// Self-contained Node test suite for content-hashed asset emission (`hashAssets` / `--hash`).
// Run: node packages/spur-ui-web/tests/hash_assets_test.mjs

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  contentHash8,
  fingerprintFilename,
  parseArgs,
  renderIndexHtml,
  stageWebDist,
} from "../cli.mjs";

function makeTempDir(prefix = "spur-hash-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function extractSpurAssetsFromHtml(html) {
  const m = /<script>window\.__SPUR_ASSETS__=(\{[\s\S]*?\});<\/script>/.exec(html);
  assert.ok(m, "expected window.__SPUR_ASSETS__ inline script in HTML");
  return JSON.parse(m[1]);
}

function listFilesRecursive(dir, base = dir) {
  const out = [];
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    const stat = fs.statSync(full);
    if (stat.isDirectory()) out.push(...listFilesRecursive(full, base));
    else out.push(path.relative(base, full).split(path.sep).join("/"));
  }
  return out;
}

const cases = [
  {
    name: "parseArgs handles --hash flag and contentHash8/fingerprintFilename handle compound extensions",
    async fn() {
      assert.equal(parseArgs(["build", "--stage-only"]).hashAssets, false);
      assert.equal(parseArgs(["build", "--stage-only", "--hash"]).hashAssets, true);
      assert.equal(parseArgs(["build", "--stage-only", "--bundle", "--hash", "--gzip"]).hashAssets, true);

      const h = contentHash8("hello spur");
      assert.match(h, /^[0-9a-f]{8}$/);
      assert.equal(h, contentHash8(Buffer.from("hello spur", "utf8")));

      assert.equal(fingerprintFilename("app.wasm", "a1b2c3d4"), "app.a1b2c3d4.wasm");
      assert.equal(fingerprintFilename("app.wasm.mjs", "deadbeef"), "app.deadbeef.wasm.mjs");
      assert.equal(fingerprintFilename("spur-ui.min.mjs", "12345678"), "spur-ui.12345678.min.mjs");
      assert.equal(fingerprintFilename("spur-ui.min.css", "87654321"), "spur-ui.87654321.min.css");
      assert.equal(fingerprintFilename("gpu.min.mjs", "abcdef01"), "gpu.abcdef01.min.mjs");
      assert.equal(fingerprintFilename("island_gfx.min.mjs", "01234567"), "island_gfx.01234567.min.mjs");
      assert.equal(fingerprintFilename("apollo.css", "fedcba98"), "apollo.fedcba98.css");
    },
  },
  {
    name: "stageWebDist({ bundle: true, hashAssets: true, gzip: true }) fingerprints all artifacts, wires HTML + manifest + window.__SPUR_ASSETS__, and lazy chunks import cleanly",
    async fn() {
      const tmp = makeTempDir();
      try {
        const outDir = path.join(tmp, "dist-hashed");
        const fakeWasm = path.join(tmp, "app.wasm");
        const fakeLoader = path.join(tmp, "app.wasm.mjs");
        const wasmBytes = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0xde, 0xad]);
        const loaderSrc = "export async function instantiateSpur() { return { ok: true }; }\n";
        fs.writeFileSync(fakeWasm, wasmBytes);
        fs.writeFileSync(fakeLoader, loaderSrc, "utf8");

        const routes = new Map([
          ["/", { title: "Home", html: "<h1>Home</h1>", css: "" }],
          ["/docs", { title: "Docs", html: "<h1>Docs</h1>", css: "" }],
        ]);
        const customHead = '<script type="module" src="./site_boot.mjs"></script>';

        const staged = stageWebDist({
          outDir,
          title: "Hashed App",
          wasmPath: fakeWasm,
          loaderPath: fakeLoader,
          prerenderRoutes: routes,
          headHtml: customHead,
          bundle: true,
          gzip: true,
          hashAssets: true,
        });

        assert.equal(staged.hashAssets, true);
        assert.ok(staged.assetMap && typeof staged.assetMap === "object");

        const wasmHash = contentHash8(wasmBytes);
        const loaderHash = contentHash8(loaderSrc);
        const expectedWasm = `app.${wasmHash}.wasm`;
        const expectedLoader = `app.${loaderHash}.wasm.mjs`;

        assert.equal(staged.manifest.hash_assets, true);
        assert.equal(staged.manifest.app.wasm, expectedWasm);
        assert.equal(staged.manifest.app.loader, expectedLoader);
        assert.equal(staged.assetMap["app.wasm"], `./${expectedWasm}`);
        assert.equal(staged.assetMap["app.wasm.mjs"], `./${expectedLoader}`);

        // Verify all expected logical keys exist and match actual file hashes on disk
        for (const logical of [
          "app.wasm",
          "app.wasm.mjs",
          "gpu.min.mjs",
          "island_gfx.min.mjs",
          "spur-ui.min.css",
          "spur-ui.min.mjs",
        ]) {
          const rel = staged.assetMap[logical];
          assert.ok(typeof rel === "string" && rel.startsWith("./"), `missing hashed path for ${logical}`);
          const abs = path.join(outDir, rel);
          assert.ok(fs.existsSync(abs), `fingerprinted file missing on disk: ${rel}`);
          const actualHash = contentHash8(fs.readFileSync(abs));
          assert.ok(rel.includes(`.${actualHash}.`), `${rel} filename hash must match SHA-256 ${actualHash}`);
        }

        // Unhashed root app.wasm / app.wasm.mjs should NOT be left behind
        assert.equal(fs.existsSync(path.join(outDir, "app.wasm")), false);
        assert.equal(fs.existsSync(path.join(outDir, "app.wasm.mjs")), false);

        // Verify web-manifest.json on disk matches staged.manifest and staged.assetMap
        const diskManifest = JSON.parse(fs.readFileSync(path.join(outDir, "web-manifest.json"), "utf8"));
        assert.deepEqual(diskManifest, staged.manifest);
        assert.deepEqual(diskManifest.asset_map, staged.assetMap);

        // Verify index.html, 404.html, and /docs/index.html all reference fingerprinted assets + window.__SPUR_ASSETS__
        const indexHtml = fs.readFileSync(path.join(outDir, "index.html"), "utf8");
        const fallbackHtml = fs.readFileSync(path.join(outDir, "404.html"), "utf8");
        const docsHtml = fs.readFileSync(path.join(outDir, "docs", "index.html"), "utf8");
        assert.equal(fallbackHtml, indexHtml, "404.html must be byte-identical to index.html");

        const cssHref = staged.assetMap["spur-ui.min.css"];
        const jsHref = staged.assetMap["spur-ui.min.mjs"];
        const wasmHref = staged.assetMap["app.wasm"];
        const loaderHref = staged.assetMap["app.wasm.mjs"];

        for (const html of [indexHtml, docsHtml]) {
          assert.ok(html.includes(`<link rel="stylesheet" href="${cssHref}">`), "stylesheet href rewritten");
          assert.ok(html.includes(`<link rel="modulepreload" href="${jsHref}">`), "runtime modulepreload rewritten");
          assert.ok(html.includes(`<link rel="modulepreload" href="${loaderHref}">`), "loader modulepreload rewritten");
          assert.ok(html.includes(`import { mountSpurApp } from "${jsHref}";`), "boot import rewritten");
          assert.ok(html.includes(`wasmUrl: new URL("${wasmHref}", document.baseURI).href`), "wasmUrl rewritten");
          assert.ok(html.includes(`bridgeUrl: new URL("${loaderHref}", document.baseURI).href`), "bridgeUrl rewritten");

          const inlineAssets = extractSpurAssetsFromHtml(html);
          assert.deepEqual(inlineAssets, staged.assetMap);

          // window.__SPUR_ASSETS__ must be injected BEFORE custom headHtml scripts
          const assetsIdx = html.indexOf("window.__SPUR_ASSETS__=");
          const customIdx = html.indexOf(customHead);
          assert.ok(assetsIdx > 0 && customIdx > assetsIdx, "window.__SPUR_ASSETS__ must precede headHtml");
        }

        // Verify hashed spur-ui.<h>.min.mjs imports the exact fingerprinted lazy GPU/GFX chunks and all import cleanly in Node
        const mainJsPath = path.join(outDir, jsHref);
        const mainJsSrc = fs.readFileSync(mainJsPath, "utf8");
        const gpuBase = path.basename(staged.assetMap["gpu.min.mjs"]);
        const gfxBase = path.basename(staged.assetMap["island_gfx.min.mjs"]);
        assert.ok(mainJsSrc.includes(`import("./${gpuBase}")`), "hashed main bundle must import hashed gpu chunk");
        assert.ok(mainJsSrc.includes(`import("./${gfxBase}")`), "hashed main bundle must import hashed island_gfx chunk");

        const [mainMod, gpuMod, gfxMod] = await Promise.all([
          import(pathToFileURL(mainJsPath).href),
          import(pathToFileURL(path.join(outDir, staged.assetMap["gpu.min.mjs"])).href),
          import(pathToFileURL(path.join(outDir, staged.assetMap["island_gfx.min.mjs"])).href),
        ]);
        assert.equal(typeof mainMod.mountSpurApp, "function");
        assert.equal(typeof gpuMod.mountSpurGpu, "function");
        assert.equal(typeof gfxMod.mountSpurGfx, "function");

        // Verify .gz siblings exist for fingerprinted wasm, loader, and runtime files
        for (const rel of [
          expectedWasm,
          expectedLoader,
          cssHref.slice(2),
          jsHref.slice(2),
          staged.assetMap["gpu.min.mjs"].slice(2),
          staged.assetMap["island_gfx.min.mjs"].slice(2),
        ]) {
          const orig = fs.readFileSync(path.join(outDir, rel));
          const gz = fs.readFileSync(path.join(outDir, `${rel}.gz`));
          assert.deepEqual(zlib.gunzipSync(gz), orig, `${rel}.gz must match original bytes`);
        }
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    },
  },
  {
    name: "stageWebDist({ bundle: false, hashAssets: true }) fingerprints unbundled apollo.<h>.css, app.<h>.wasm, and app.<h>.wasm.mjs",
    async fn() {
      const tmp = makeTempDir();
      try {
        const outDir = path.join(tmp, "dist-unbundled-hashed");
        const fakeWasm = path.join(tmp, "app.wasm");
        const fakeLoader = path.join(tmp, "app.wasm.mjs");
        fs.writeFileSync(fakeWasm, Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]));
        fs.writeFileSync(fakeLoader, "export async function instantiateSpur() { return {}; }\n");

        const staged = stageWebDist({
          outDir,
          title: "Unbundled Hashed",
          wasmPath: fakeWasm,
          loaderPath: fakeLoader,
          bundle: false,
          hashAssets: true,
        });

        assert.equal(staged.hashAssets, true);
        const apolloHref = staged.assetMap["apollo.css"];
        assert.match(apolloHref, /^\.\/spur-ui-web\/apollo\.[0-9a-f]{8}\.css$/);
        assert.ok(fs.existsSync(path.join(outDir, apolloHref)));
        assert.equal(fs.existsSync(path.join(outDir, "spur-ui-web", "apollo.css")), false);

        const indexHtml = fs.readFileSync(path.join(outDir, "index.html"), "utf8");
        assert.ok(indexHtml.includes(`<link rel="stylesheet" href="${apolloHref}">`));
        assert.ok(indexHtml.includes(`wasmUrl: new URL("${staged.assetMap["app.wasm"]}", document.baseURI).href`));
        assert.deepEqual(extractSpurAssetsFromHtml(indexHtml), staged.assetMap);
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    },
  },
  {
    name: "reproducibility: two stageWebDist({ bundle: true, hashAssets: true }) runs on identical inputs yield byte-identical filenames, manifest, and HTML",
    async fn() {
      const tmp = makeTempDir();
      try {
        const fakeWasm = path.join(tmp, "app.wasm");
        const fakeLoader = path.join(tmp, "app.wasm.mjs");
        fs.writeFileSync(fakeWasm, Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x42]));
        fs.writeFileSync(fakeLoader, "export async function instantiateSpur() { return { v: 1 }; }\n");

        const outA = path.join(tmp, "dist-a");
        const outB = path.join(tmp, "dist-b");
        const opts = {
          title: "Deterministic App",
          wasmPath: fakeWasm,
          loaderPath: fakeLoader,
          bundle: true,
          hashAssets: true,
        };

        const runA = stageWebDist({ ...opts, outDir: outA });
        const runB = stageWebDist({ ...opts, outDir: outB });

        assert.deepEqual(listFilesRecursive(outA), listFilesRecursive(outB), "emitted file trees must match identically");
        assert.deepEqual(runA.runtimeFiles, runB.runtimeFiles);
        assert.deepEqual(runA.assetMap, runB.assetMap);
        assert.deepEqual(runA.manifest, runB.manifest);
        assert.equal(
          fs.readFileSync(path.join(outA, "web-manifest.json"), "utf8"),
          fs.readFileSync(path.join(outB, "web-manifest.json"), "utf8"),
        );
        assert.equal(
          fs.readFileSync(path.join(outA, "index.html"), "utf8"),
          fs.readFileSync(path.join(outB, "index.html"), "utf8"),
        );

        // Mutating WASM changes app.<h>.wasm while keeping unchanged runtime asset hashes stable
        fs.writeFileSync(fakeWasm, Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x99]));
        const outC = path.join(tmp, "dist-c");
        const runC = stageWebDist({ ...opts, outDir: outC });
        assert.notEqual(runC.assetMap["app.wasm"], runA.assetMap["app.wasm"]);
        assert.equal(runC.assetMap["spur-ui.min.mjs"], runA.assetMap["spur-ui.min.mjs"]);
        assert.equal(runC.assetMap["spur-ui.min.css"], runA.assetMap["spur-ui.min.css"]);
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    },
  },
  {
    name: "renderIndexHtml defaults stay backwards-compatible and inline __SPUR_ASSETS__ escapes script breakout",
    async fn() {
      const plain = renderIndexHtml({ title: "Plain", bundle: true });
      assert.ok(!plain.includes("__SPUR_ASSETS__"));

      const safe = renderIndexHtml({
        title: "Safe",
        bundle: true,
        hashAssets: true,
        assetMap: {
          "app.wasm": "./app.12345678.wasm",
          evil: "</script><script>alert(1)</script>",
        },
      });
      assert.ok(!safe.includes("</script><script>alert(1)"));
      assert.ok(safe.includes("\\u003c/script\\u003e"));
    },
  },
  {
    name: "cli.mjs build --stage-only --bundle --hash --gzip runs end-to-end and logs fingerprinted filenames",
    async fn() {
      const tmp = makeTempDir();
      try {
        const cliPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "cli.mjs");
        const outDir = path.join(tmp, "dist-cli");
        const fakeWasm = path.join(tmp, "app.wasm");
        const fakeLoader = path.join(tmp, "app.wasm.mjs");
        fs.writeFileSync(fakeWasm, Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]));
        fs.writeFileSync(fakeLoader, "export async function instantiateSpur() { return {}; }\n");

        const res = spawnSync(
          process.execPath,
          [cliPath, "build", "--stage-only", "--bundle", "--hash", "--gzip", "--wasm", fakeWasm, "--loader", fakeLoader, "-o", outDir],
          { encoding: "utf8" },
        );
        assert.equal(res.status, 0, `cli.mjs exited ${res.status}: ${res.stderr}`);
        assert.match(res.stdout, /app\.[0-9a-f]{8}\.wasm:/);
        assert.match(res.stdout, /app\.[0-9a-f]{8}\.wasm\.mjs:/);
        assert.ok(fs.existsSync(path.join(outDir, "web-manifest.json")));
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
