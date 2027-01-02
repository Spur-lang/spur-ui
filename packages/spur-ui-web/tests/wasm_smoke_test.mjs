// Live end-to-end WASM smoke tests for spur-ui + spur-ui-web (zero external dependencies).
// Compiles real Spur example apps with `spur3 build --target wasm`, stages a full SPA bundle
// via `stageWebDist`, boots them through `mountSpurApp` on the in-memory DOM shim, exercises
// real interactive DOM clicks, scoped `sx` CSS rules, SVG icons, theme tokens, and asserts
// zero leaked WASM heap blocks (`spur_live_blocks() === 0n`).
//
// Run: node packages/spur-ui-web/tests/wasm_smoke_test.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { mountSpurApp } from "../app.mjs";
import { detectSpurAppEntries, stageWebDist } from "../cli.mjs";
import { prerenderWasmRoutes } from "../ssr.mjs";
import { FakeNode, fire, mount } from "./dom_shim.mjs";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, "..", "..", "..");
const SRC_UI_DIR = path.join(REPO_ROOT, "src", "ui");
const EXAMPLES_DIR = path.join(REPO_ROOT, "examples");

function resolveSpur3Bin() {
  const candidates = [
    process.env.SPUR3_BIN,
    process.env.SPUR3_SEED,
    "/Users/brytoncooper/spur-workspace/spur/build/spur3",
    path.resolve(REPO_ROOT, "..", "spur", "build", "spur3"),
  ].filter((c) => typeof c === "string" && c.trim().length > 0);

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }

  const probe = spawnSync("spur3", ["--version"], { encoding: "utf8" });
  if (!probe.error && probe.status === 0) return "spur3";

  throw new Error(
    `Could not locate spur3 binary. Checked SPUR3_BIN, SPUR3_SEED, local workspace build, and PATH.`,
  );
}

function detectWasmOptWave(spur3Bin) {
  const probe = spawnSync(
    spur3Bin,
    ["build", "--target", "wasm", "--wasm-opt", "--no-wasm-opt"],
    { cwd: os.tmpdir(), encoding: "utf8" },
  );
  const combined = `${probe.stdout ?? ""}\n${probe.stderr ?? ""}`;
  return /conflicting flags:\s*--wasm-opt and --no-wasm-opt/.test(combined);
}

function resolveStdlibDir() {
  const candidates = [
    process.env.SPUR_STDLIB,
    path.resolve(REPO_ROOT, "..", "spur", "stdlib"),
  ].filter((c) => typeof c === "string" && c.trim().length > 0);

  for (const candidate of candidates) {
    const resolved = path.resolve(candidate);
    if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
      return resolved;
    }
  }

  throw new Error(
    `Could not locate Spur stdlib directory. Set SPUR_STDLIB or clone spur beside spur-ui.`,
  );
}

function collectUiLibFiles() {
  const files = fs
    .readdirSync(SRC_UI_DIR)
    .filter((name) => name.endsWith(".spur") && !name.endsWith("_tests.spur"))
    .sort()
    .map((name) => path.join(SRC_UI_DIR, name));
  assert.ok(files.length > 0, `Expected non-test .spur library files in ${SRC_UI_DIR}`);
  return files;
}

function buildWasm({ spur3Bin, stdlibDir, libFiles, entryFile, outWasmPath }) {
  const sourceText = fs.readFileSync(entryFile, "utf8");
  const entries = detectSpurAppEntries(sourceText);
  assert.ok(entries.length > 0, `Expected detectSpurAppEntries to find entrypoints in ${entryFile}`);

  const args = [
    "build",
    "--target",
    "wasm",
    "--release",
    "--size",
    `--stdlib=${stdlibDir}`,
    ...entries.flatMap((name) => ["--entry", name]),
    "-o",
    outWasmPath,
    ...libFiles,
    entryFile,
  ];
  const result = spawnSync(spur3Bin, args, {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  if (result.error) {
    throw new Error(`Failed to execute ${spur3Bin}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const detail = [result.stdout, result.stderr].filter(Boolean).join("\n").trim();
    throw new Error(
      `spur3 build --target wasm failed for ${path.basename(entryFile)} (exit ${result.status}):\n${detail}`,
    );
  }
  const loaderPath = `${outWasmPath}.mjs`;
  assert.ok(fs.existsSync(outWasmPath), `Expected WASM artifact: ${outWasmPath}`);
  const wasmBuf = fs.readFileSync(outWasmPath);
  assert.ok(wasmBuf.length > 0, `Expected non-empty WASM artifact: ${outWasmPath}`);
  assert.ok(fs.existsSync(loaderPath), `Expected JS bridge artifact: ${loaderPath}`);
  const loaderBuf = fs.readFileSync(loaderPath);
  assert.ok(loaderBuf.length > 0, `Expected non-empty JS bridge artifact: ${loaderPath}`);
  const rawBytes = wasmBuf.length;
  const gzipBytes = zlib.gzipSync(wasmBuf, { level: 9 }).length;
  const loaderRawBytes = loaderBuf.length;
  const loaderGzipBytes = zlib.gzipSync(loaderBuf, { level: 9 }).length;
  return { wasmPath: outWasmPath, loaderPath, rawBytes, gzipBytes, loaderRawBytes, loaderGzipBytes, entries };
}

function logAndCheckSizes({
  label,
  rawBytes,
  gzipBytes,
  loaderRawBytes,
  loaderGzipBytes,
  hasWasmOptWave,
  limits,
}) {
  const rawKb = (rawBytes / 1024).toFixed(1);
  const gzipKb = (gzipBytes / 1024).toFixed(1);
  const loaderRawKb = (loaderRawBytes / 1024).toFixed(1);
  const loaderGzipKb = (loaderGzipBytes / 1024).toFixed(1);
  console.log(`  ${label}.wasm: ${rawKb} KB raw (${rawBytes} B), ${gzipKb} KB gzip (${gzipBytes} B)`);
  console.log(`  ${label}.wasm.mjs: ${loaderRawKb} KB raw (${loaderRawBytes} B), ${loaderGzipKb} KB gzip (${loaderGzipBytes} B)`);

  const maxRawKb = hasWasmOptWave ? limits.strictRawKb : limits.legacyRawKb;
  const maxGzipKb = hasWasmOptWave ? limits.strictGzipKb : limits.legacyGzipKb;
  assert.ok(
    rawBytes < maxRawKb * 1024,
    `${label}.wasm raw size ${rawKb} KB must be < ${maxRawKb} KB (tree-shaking/WASM size regression?)`,
  );
  assert.ok(
    gzipBytes < maxGzipKb * 1024,
    `${label}.wasm gzip size ${gzipKb} KB must be < ${maxGzipKb} KB (tree-shaking/WASM size regression?)`,
  );
  if (hasWasmOptWave) {
    assert.ok(
      loaderRawBytes < 15 * 1024,
      `${label}.wasm.mjs raw size ${loaderRawKb} KB must be < 15 KB (trimmed-export regression?)`,
    );
    assert.ok(
      loaderGzipBytes < 5 * 1024,
      `${label}.wasm.mjs gzip size ${loaderGzipKb} KB must be < 5 KB (trimmed-export regression?)`,
    );
  }
}

function createFakeBrowserEnv(href = "https://app.example/") {
  const { doc, root } = mount();
  doc.baseURI = href;
  const win = new FakeNode(doc);
  win.document = doc;
  win.scrollTo = () => {};
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  const setLoc = (nextHref) => {
    const u = new URL(nextHref, win.location?.href ?? href);
    win.location = {
      href: u.href,
      origin: u.origin,
      pathname: u.pathname,
      search: u.search,
      hash: u.hash,
      protocol: u.protocol,
    };
  };
  setLoc(href);
  win.history = {
    pushState: (_s, _t, u) => setLoc(u),
    replaceState: (_s, _t, u) => setLoc(u),
  };
  return { doc, root, win };
}

function createDiskLoader(fileMap) {
  const fetchImpl = async (url) => {
    const pathname = new URL(url, "https://app.example/").pathname;
    const diskPath = fileMap.get(pathname);
    if (!diskPath || !fs.existsSync(diskPath)) {
      return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) };
    }
    const buf = fs.readFileSync(diskPath);
    return {
      ok: true,
      status: 200,
      arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
    };
  };
  const importImpl = async (url) => {
    const pathname = new URL(url, "https://app.example/").pathname;
    const diskPath = fileMap.get(pathname);
    if (!diskPath) {
      throw new Error(`Unexpected module import in smoke test: ${url}`);
    }
    return import(pathToFileURL(diskPath).href);
  };
  return { fetchImpl, importImpl };
}

async function flushMicrotasks(turns = 6) {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function hasExactTextNode(node, expected) {
  if (node.childNodes.length === 0 && node.textContent === expected) return true;
  for (const child of node.childNodes) {
    if (hasExactTextNode(child, expected)) return true;
  }
  return false;
}

function assertZeroLiveBlocks(app, label) {
  const liveBlocks = app.spur?.exports?.spur_live_blocks ?? app.spur?.spur_live_blocks;
  assert.equal(typeof liveBlocks, "function", `${label}: WASM module must export spur_live_blocks`);
  const count = liveBlocks();
  assert.strictEqual(count, 0n, `${label}: expected spur_live_blocks() === 0n, got ${count}`);
}

async function runCounterSmokeTest({ spur3Bin, stdlibDir, libFiles, tmpDir, hasWasmOptWave }) {
  const entryFile = path.join(EXAMPLES_DIR, "counter_app.spur");
  const outWasmPath = path.join(tmpDir, "counter.wasm");
  const { wasmPath, loaderPath, rawBytes, gzipBytes, loaderRawBytes, loaderGzipBytes } = buildWasm({
    spur3Bin,
    stdlibDir,
    libFiles,
    entryFile,
    outWasmPath,
  });
  logAndCheckSizes({
    label: "counter_app",
    rawBytes,
    gzipBytes,
    loaderRawBytes,
    loaderGzipBytes,
    hasWasmOptWave,
    limits: { strictRawKb: 220, strictGzipKb: 45, legacyRawKb: 250, legacyGzipKb: 50 },
  });

  const distDir = path.join(tmpDir, "counter-dist");
  const staged = stageWebDist({
    outDir: distDir,
    title: "Spur Counter",
    wasmPath,
    loaderPath,
  });

  const requiredFiles = [
    "index.html",
    "404.html",
    "_redirects",
    "web-manifest.json",
    "app.wasm",
    "app.wasm.mjs",
    "spur-ui-web/app.mjs",
    "spur-ui-web/apollo.css",
  ];
  for (const rel of requiredFiles) {
    const full = path.join(distDir, rel);
    assert.ok(fs.existsSync(full), `staged bundle missing ${rel}`);
    assert.ok(fs.statSync(full).size > 0, `staged bundle file is empty: ${rel}`);
  }
  assert.equal(staged.manifest.app.wasm, "app.wasm");
  assert.equal(staged.manifest.app.loader, "app.wasm.mjs");
  assert.ok(staged.manifest.app.wasm_bytes > 0);
  assert.ok(staged.manifest.app.loader_bytes > 0);

  const { doc, root, win } = createFakeBrowserEnv("https://app.example/");
  const { fetchImpl, importImpl } = createDiskLoader(
    new Map([
      ["/app.wasm", path.join(distDir, "app.wasm")],
      ["/app.wasm.mjs", path.join(distDir, "app.wasm.mjs")],
    ]),
  );

  const errors = [];
  const app = await mountSpurApp({
    root,
    doc,
    win,
    wasmUrl: "./app.wasm",
    bridgeUrl: "./app.wasm.mjs",
    fetchImpl,
    importImpl,
    onError: (err) => errors.push(err),
  });

  try {
    await flushMicrotasks();
    assert.equal(app.trapped, false, "counter app must not trap on init");
    assert.deepEqual(errors, [], `unexpected runtime errors on init: ${errors.map(String).join("; ")}`);
    assert.equal(app.appState, "0");
    assert.ok(hasExactTextNode(root, "0"), 'initial counter DOM should display "0"');

    const incBtn = () => root.querySelector('[data-spur-id="inc"]');
    const resetBtn = () => root.querySelector('[data-spur-id="reset"]');
    assert.ok(incBtn(), 'expected button with data-spur-id="inc"');
    assert.ok(resetBtn(), 'expected button with data-spur-id="reset"');

    fire(incBtn(), "click");
    await flushMicrotasks();
    assert.equal(app.appState, "1");
    assert.ok(hasExactTextNode(root, "1"), 'after first inc click, DOM should display "1"');

    fire(incBtn(), "click");
    await flushMicrotasks();
    assert.equal(app.appState, "2");
    assert.ok(hasExactTextNode(root, "2"), 'after second inc click, DOM should display "2"');

    fire(resetBtn(), "click");
    await flushMicrotasks();
    assert.equal(app.appState, "0");
    assert.ok(hasExactTextNode(root, "0"), 'after reset click, DOM should display "0"');

    assert.equal(app.trapped, false, "counter app must not trap after clicks");
    assert.deepEqual(errors, [], `unexpected runtime errors: ${errors.map(String).join("; ")}`);
  } finally {
    app.destroy();
  }

  assertZeroLiveBlocks(app, "counter_app");
}

async function runCustomStudioSmokeTest({ spur3Bin, stdlibDir, libFiles, tmpDir, hasWasmOptWave }) {
  const entryFile = path.join(EXAMPLES_DIR, "custom_studio_app.spur");
  const outWasmPath = path.join(tmpDir, "custom_studio.wasm");
  const { wasmPath, loaderPath, rawBytes, gzipBytes, loaderRawBytes, loaderGzipBytes } = buildWasm({
    spur3Bin,
    stdlibDir,
    libFiles,
    entryFile,
    outWasmPath,
  });
  logAndCheckSizes({
    label: "custom_studio_app",
    rawBytes,
    gzipBytes,
    loaderRawBytes,
    loaderGzipBytes,
    hasWasmOptWave,
    limits: { strictRawKb: 265, strictGzipKb: 58, legacyRawKb: 300, legacyGzipKb: 65 },
  });

  const { doc, root, win } = createFakeBrowserEnv("https://app.example/");
  const { fetchImpl, importImpl } = createDiskLoader(
    new Map([
      ["/custom_studio.wasm", wasmPath],
      ["/custom_studio.wasm.mjs", loaderPath],
    ]),
  );

  const errors = [];
  const app = await mountSpurApp({
    root,
    doc,
    win,
    wasmUrl: "./custom_studio.wasm",
    bridgeUrl: "./custom_studio.wasm.mjs",
    fetchImpl,
    importImpl,
    onError: (err) => errors.push(err),
  });

  try {
    await flushMicrotasks();
    assert.equal(app.trapped, false, "custom_studio app must not trap on init");
    assert.deepEqual(errors, [], `unexpected runtime errors on init: ${errors.map(String).join("; ")}`);

    // Verify scoped .spur-x-<hash> rules inserted into managed <style> tag in <head>.
    const styleEls = doc.head.children.filter((el) => el.tagName === "STYLE");
    assert.ok(styleEls.length >= 1, "expected at least one <style> element in document.head");
    const cssText = styleEls.map((el) => el.textContent).join("\n");
    assert.match(cssText, /\.spur-x-[a-z0-9]+\{/, "expected scoped .spur-x-<hash> CSS rules in <style>");

    // Verify <svg> icons rendered in SVG namespace with path geometry.
    const svgs = root.querySelectorAll("svg");
    assert.ok(svgs.length >= 6, `expected at least 6 rendered <svg> icons, got ${svgs.length}`);
    for (const svg of svgs) {
      assert.equal(svg.namespaceURI, "http://www.w3.org/2000/svg");
      assert.ok(svg.firstChild && svg.firstChild.tagName === "PATH", "expected <path> inside <svg>");
      assert.ok(svg.firstChild.getAttribute("d"), "expected non-empty path d attribute");
    }

    // Click theme-midnight and verify :root --spur-primary updates to #6366f1.
    const midnightBtn = root.querySelector('[data-spur-id="theme-midnight"]');
    assert.ok(midnightBtn, 'expected button with data-spur-id="theme-midnight"');
    fire(midnightBtn, "click");
    await flushMicrotasks();

    assert.equal(
      doc.documentElement.style.getPropertyValue("--spur-primary"),
      "#6366f1",
      "expected :root --spur-primary to update to #6366f1 after clicking theme-midnight",
    );
    assert.equal(app.appState, "midnight|default|1");
    assert.equal(app.trapped, false, "custom_studio app must not trap after theme click");
    assert.deepEqual(errors, [], `unexpected runtime errors: ${errors.map(String).join("; ")}`);
  } finally {
    app.destroy();
  }

  assertZeroLiveBlocks(app, "custom_studio_app");
}

async function runZeroFoucSsrHydrationSmokeTest({ spur3Bin, stdlibDir, libFiles, tmpDir }) {
  const entryFile = path.join(EXAMPLES_DIR, "custom_studio_app.spur");
  const outWasmPath = path.join(tmpDir, "custom_studio_ssr.wasm");
  const { wasmPath, loaderPath } = buildWasm({
    spur3Bin,
    stdlibDir,
    libFiles,
    entryFile,
    outWasmPath,
  });

  const prerenderRoutes = await prerenderWasmRoutes({
    wasmPath,
    loaderPath,
    routes: ["/"],
  });
  const rootSsr = prerenderRoutes.get("/");
  assert.ok(rootSsr && rootSsr.html.length > 0, "expected non-empty SSR HTML for /");
  assert.ok(rootSsr.css.length > 0, "expected non-empty SSR scoped CSS for /");

  const distDir = path.join(tmpDir, "custom-studio-ssr-dist");
  const staged = stageWebDist({
    outDir: distDir,
    title: "Spur Studio SSR",
    wasmPath,
    loaderPath,
    prerenderRoutes,
  });
  assert.deepEqual(staged.prerenderedRoutes, ["/"]);

  const indexHtml = fs.readFileSync(path.join(distDir, "index.html"), "utf8");
  assert.ok(indexHtml.includes('<style data-spur-ssr-sheet="1">'), "expected SSR <style> tag in index.html");
  assert.ok(indexHtml.includes(".spur-x-"), "expected scoped .spur-x- CSS rules in index.html");
  assert.ok(indexHtml.includes('data-spur-ssr="1"'), 'expected data-spur-ssr="1" on #app in index.html');
  assert.ok(indexHtml.includes("<svg"), "expected pre-rendered <svg elements in index.html");

  // Simulate pre-rendered SSR DOM root + <style data-spur-ssr-sheet="1"> in document.head.
  const { doc, root, win } = createFakeBrowserEnv("https://app.example/");
  root.setAttribute("data-spur-ssr", "1");
  const dummySsrChild = doc.createElement("div");
  dummySsrChild.setAttribute("data-ssr-static-dummy", "1");
  dummySsrChild.textContent = "Static SSR Placeholder";
  root.appendChild(dummySsrChild);

  const ssrStyleEl = doc.createElement("style");
  ssrStyleEl.setAttribute("data-spur-ssr-sheet", "1");
  ssrStyleEl.textContent = rootSsr.css;
  doc.head.appendChild(ssrStyleEl);

  const { fetchImpl, importImpl } = createDiskLoader(
    new Map([
      ["/app.wasm", path.join(distDir, "app.wasm")],
      ["/app.wasm.mjs", path.join(distDir, "app.wasm.mjs")],
    ]),
  );

  const errors = [];
  const app = await mountSpurApp({
    root,
    doc,
    win,
    wasmUrl: "./app.wasm",
    bridgeUrl: "./app.wasm.mjs",
    fetchImpl,
    importImpl,
    onError: (err) => errors.push(err),
  });

  try {
    await flushMicrotasks();
    assert.equal(app.trapped, false, "SSR custom_studio app must not trap on hydration");
    assert.deepEqual(errors, [], `unexpected runtime errors on hydration: ${errors.map(String).join("; ")}`);
    assert.equal(root.getAttribute("data-spur-hydrated"), "1", 'expected data-spur-hydrated="1" after hydration');
    assert.equal(root.getAttribute("data-spur-ssr"), null, "expected data-spur-ssr attribute removed after hydration");
    assert.equal(root.querySelector('[data-ssr-static-dummy="1"]'), null, "expected static SSR child removed");
    assert.equal(root.children.length, 1, "expected zero duplicate SSR children after hydration");

    const remainingSsrSheets = doc.head.querySelectorAll('style[data-spur-ssr-sheet="1"]');
    assert.equal(remainingSsrSheets.length, 0, "expected <style data-spur-ssr-sheet=\"1\"> removed after first live paint");

    const liveStyleEls = doc.head.children.filter((el) => el.tagName === "STYLE");
    assert.ok(liveStyleEls.length >= 1, "expected live custom <style> element in document.head");
    assert.match(liveStyleEls.map((el) => el.textContent).join("\n"), /\.spur-x-[a-z0-9]+\{/);
    assert.ok(root.querySelectorAll("svg").length >= 6, "expected live <svg> icons rendered after hydration");
  } finally {
    app.destroy();
  }

  assertZeroLiveBlocks(app, "custom_studio_ssr");
}

async function runBinaryPatchTransportSmokeTest({ spur3Bin, stdlibDir, libFiles, tmpDir, hasWasmOptWave }) {
  const entryFile = path.join(tmpDir, "bin_counter_app.spur");
  const binAppSource = `namespace smoke::bin_counter
  use spur::ui
  use spur::ui::app
  use spur::ui::diff

  private function parseCount(state: String) returns Int
  do
    return match stdlib::text::parseInt64(state)
      case Ok(n)
        n as Int
      case Err(_)
        0
    end
  end

  private function buildCounterFrame(count: Int) returns UiFrame effects [alloc]
  do
    let countStr = stdlib::text::formatInt64(count as Int64)
    var page = pageNew("Binary Counter")
    pageWithState(edit page, countStr)
    let root = col(edit page.tree, defaultStyle())
    let label = text(edit page.tree, countStr, defaultStyle())
    let incBtn = button(edit page.tree, "inc", "+1", buttonPrimaryStyle())
    let _ = addChild(edit page.tree, root, label)
    let _ = addChild(edit page.tree, root, incBtn)
    return pageFinish(take page, root)
  end

  function spurAppInitBin(route: String) returns Bytes effects [alloc]
  do
    let _ = route
    let empty = uiTreeNew()
    let frame = buildCounterFrame(0)
    return encodeBinaryFrame(empty, -1, frame)
  end

  function spurAppEventBin(state: String, rawEvent: String) returns Bytes effects [alloc]
  do
    let prevCount = parseCount(state)
    var nextCount = prevCount
    match decodeEvent(rawEvent)
      case Ok(ev)
        if isClick(ev, "inc")
          nextCount = prevCount + 1
        end
      case Err(_)
        let _ = 0
    end
    let prevFrame = buildCounterFrame(prevCount)
    let nextFrame = buildCounterFrame(nextCount)
    return encodeBinaryFrame(prevFrame.tree, prevFrame.root, nextFrame)
  end
end
`;
  fs.writeFileSync(entryFile, binAppSource, "utf8");

  const outWasmPath = path.join(tmpDir, "bin_counter.wasm");
  const { wasmPath, loaderPath, rawBytes, gzipBytes, loaderRawBytes, loaderGzipBytes } = buildWasm({
    spur3Bin,
    stdlibDir,
    libFiles,
    entryFile,
    outWasmPath,
  });
  logAndCheckSizes({
    label: "bin_counter_app",
    rawBytes,
    gzipBytes,
    loaderRawBytes,
    loaderGzipBytes,
    hasWasmOptWave,
    limits: { strictRawKb: 230, strictGzipKb: 48, legacyRawKb: 260, legacyGzipKb: 55 },
  });

  const { doc, root, win } = createFakeBrowserEnv("https://app.example/");
  const { fetchImpl, importImpl } = createDiskLoader(
    new Map([
      ["/bin_counter.wasm", wasmPath],
      ["/bin_counter.wasm.mjs", loaderPath],
    ]),
  );

  const errors = [];
  const app = await mountSpurApp({
    root,
    doc,
    win,
    wasmUrl: "./bin_counter.wasm",
    bridgeUrl: "./bin_counter.wasm.mjs",
    fetchImpl,
    importImpl,
    onError: (err) => errors.push(err),
  });

  try {
    await flushMicrotasks();
    assert.equal(app.transport, "binary", "mountSpurApp must auto-select binary transport for spurAppInitBin/spurAppEventBin");
    assert.equal(app.trapped, false, "binary counter app must not trap on init");
    assert.deepEqual(errors, [], `unexpected runtime errors on binary init: ${errors.map(String).join("; ")}`);
    assert.equal(app.appState, "0");
    assert.ok(hasExactTextNode(root, "0"), 'initial binary counter DOM should display "0"');

    const incBtn = () => root.querySelector('[data-spur-id="inc"]');
    assert.ok(incBtn(), 'expected button with data-spur-id="inc"');

    fire(incBtn(), "click");
    await flushMicrotasks();
    assert.equal(app.appState, "1");
    assert.ok(hasExactTextNode(root, "1"), 'after first inc click, binary DOM should display "1"');

    fire(incBtn(), "click");
    await flushMicrotasks();
    assert.equal(app.appState, "2");
    assert.ok(hasExactTextNode(root, "2"), 'after second inc click, binary DOM should display "2"');

    assert.equal(app.trapped, false, "binary counter app must not trap after clicks");
    assert.deepEqual(errors, [], `unexpected runtime errors on binary clicks: ${errors.map(String).join("; ")}`);
  } finally {
    app.destroy();
  }

  assertZeroLiveBlocks(app, "binary_counter_app");
}

async function runCounterLiteSmokeTest({ spur3Bin, stdlibDir, libFiles, tmpDir, hasWasmOptWave }) {
  const entryFile = path.join(tmpDir, "counter_lite_app.spur");
  const liteAppSource = `namespace smoke::counter_lite
  use spur::ui
  use spur::ui::app

  private function parseCount(state: String) returns Int
  do
    return match stdlib::text::parseInt64(state)
      case Ok(n)
        n as Int
      case Err(_)
        0
    end
  end

  private function render(count: Int) returns String effects [alloc]
  do
    let countStr = stdlib::text::formatInt64(count as Int64)
    var page = pageNew("Spur Counter Lite")
    pageWithState(edit page, countStr)
    let root = col(edit page.tree, defaultStyle())
    let label = text(edit page.tree, countStr, defaultStyle())
    let incBtn = button(edit page.tree, "inc", "+1", buttonPrimaryStyle())
    let _ = addChild(edit page.tree, root, label)
    let _ = addChild(edit page.tree, root, incBtn)
    return pageEncodeLite(take page, root)
  end

  function spurAppInit(route: String) returns String effects [alloc]
  do
    let _ = route
    return render(0)
  end

  function spurAppEvent(state: String, rawEvent: String) returns String effects [alloc]
  do
    var count = parseCount(state)
    match decodeEventLite(rawEvent)
      case Ok(ev)
        if isClick(ev, "inc")
          count = count + 1
        end
      case Err(_)
        let _ = 0
    end
    return render(count)
  end
end
`;
  fs.writeFileSync(entryFile, liteAppSource, "utf8");

  const outWasmPath = path.join(tmpDir, "counter_lite.wasm");
  const { wasmPath, loaderPath, rawBytes, gzipBytes, loaderRawBytes, loaderGzipBytes } = buildWasm({
    spur3Bin,
    stdlibDir,
    libFiles,
    entryFile,
    outWasmPath,
  });
  logAndCheckSizes({
    label: "counter_lite_app",
    rawBytes,
    gzipBytes,
    loaderRawBytes,
    loaderGzipBytes,
    hasWasmOptWave,
    limits: { strictRawKb: 80, strictGzipKb: 24, legacyRawKb: 160, legacyGzipKb: 42 },
  });

  const { doc, root, win } = createFakeBrowserEnv("https://app.example/");
  const { fetchImpl, importImpl } = createDiskLoader(
    new Map([
      ["/counter_lite.wasm", wasmPath],
      ["/counter_lite.wasm.mjs", loaderPath],
    ]),
  );

  const errors = [];
  const app = await mountSpurApp({
    root,
    doc,
    win,
    wasmUrl: "./counter_lite.wasm",
    bridgeUrl: "./counter_lite.wasm.mjs",
    fetchImpl,
    importImpl,
    onError: (err) => errors.push(err),
  });

  try {
    await flushMicrotasks();
    assert.equal(app.trapped, false, "counter_lite app must not trap on init");
    assert.deepEqual(errors, [], `unexpected runtime errors on lite init: ${errors.map(String).join("; ")}`);
    assert.equal(app.appState, "0");
    assert.ok(hasExactTextNode(root, "0"), 'initial counter_lite DOM should display "0"');

    const incBtn = () => root.querySelector('[data-spur-id="inc"]');
    assert.ok(incBtn(), 'expected button with data-spur-id="inc"');

    fire(incBtn(), "click");
    await flushMicrotasks();
    assert.equal(app.appState, "1");
    assert.ok(hasExactTextNode(root, "1"), 'after first inc click, counter_lite DOM should display "1"');

    fire(incBtn(), "click");
    await flushMicrotasks();
    assert.equal(app.appState, "2");
    assert.ok(hasExactTextNode(root, "2"), 'after second inc click, counter_lite DOM should display "2"');

    assert.equal(app.trapped, false, "counter_lite app must not trap after clicks");
    assert.deepEqual(errors, [], `unexpected runtime errors on lite clicks: ${errors.map(String).join("; ")}`);
  } finally {
    app.destroy();
  }

  assertZeroLiveBlocks(app, "counter_lite_app");
}

const spur3Bin = resolveSpur3Bin();
const stdlibDir = resolveStdlibDir();
const libFiles = collectUiLibFiles();
const hasWasmOptWave = detectWasmOptWave(spur3Bin);
console.log(
  hasWasmOptWave
    ? "spur3 mode: trimmed-export / --wasm-opt wave (enforcing strict .wasm and .wasm.mjs bounds)"
    : "spur3 mode: legacy seed-v1 (pre-wasm-opt wave; enforcing CI-safe .wasm bounds)",
);

const tests = [
  ["examples/counter_app.spur WASM + stageWebDist + mountSpurApp", runCounterSmokeTest],
  ["examples/custom_studio_app.spur WASM + mountSpurApp", runCustomStudioSmokeTest],
  ["examples/custom_studio_app.spur Zero-FOUC SSR prerender + hydration", runZeroFoucSsrHydrationSmokeTest],
  ["SPURBP01 + SPBF live binary patch transport (spurAppInitBin/spurAppEventBin)", runBinaryPatchTransportSmokeTest],
  ["Zero-stdlib::json lite codec app (pageEncodeLite + decodeEventLite)", runCounterLiteSmokeTest],
];

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "spur-wasm-smoke-"));
let failed = 0;
try {
  for (const [name, fn] of tests) {
    try {
      await fn({ spur3Bin, stdlibDir, libFiles, tmpDir, hasWasmOptWave });
      console.log(`PASS ${name}`);
    } catch (err) {
      failed += 1;
      console.error(`FAIL ${name}\n${err?.stack ?? err}`);
    }
  }
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

const passed = tests.length - failed;
console.log(`\nWASM smoke tests: ${passed}/${tests.length} passed`);
if (failed > 0) process.exit(1);
