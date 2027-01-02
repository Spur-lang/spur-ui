#!/usr/bin/env node
// Zero-dependency ES2022 CLI and staging library for Spur UI Web SPA bundles.
// Commands:
//   build  Compile a Spur app (optional) and atomically stage a static web SPA bundle.
//   dev    Serve a staged web bundle locally with SSE live-reload on file changes.
//   init   Scaffold a clean starter Spur UI application (`app.spur`).

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createDevServer } from "./dev_server.mjs";
import { bundleApolloCss, bundleRuntimeWithLazyChunks } from "./bundle_runtime.mjs";
import { isSafeColor } from "./dom_custom_style.mjs";
import { prerenderWasmRoutes } from "./ssr.mjs";

const PACKAGE_DIR = path.dirname(fileURLToPath(import.meta.url));
const PREVIOUS_BUNDLE_MARKER = "web-manifest.json";
const NODE_ONLY_FILES = new Set(["cli.mjs", "dev_server.mjs", "ssr.mjs", "bundle_runtime.mjs"]);
let stagingSeq = 0;

export const RESERVED_OUTPUTS = Object.freeze([
  "index.html",
  "404.html",
  "_redirects",
  "web-manifest.json",
  "app.wasm",
  "app.wasm.mjs",
  "spur-ui-web",
  "chunks",
  "shaders",
]);

const RESERVED_SET = new Set(RESERVED_OUTPUTS);
const STYLESHEET_EXTS = new Set([".css"]);
const FAVICON_EXTS = new Set([".svg", ".png", ".ico", ".webp"]);
const COMPOUND_HASH_EXTS = [".wasm.mjs", ".min.mjs", ".min.css", ".min.js"];
const PRESET_RE = /^[a-z0-9-]{1,32}$/;

/** Return deterministic 8-char lowercase hex SHA-256 content hash. */
export function contentHash8(data) {
  return crypto.createHash("sha256").update(data).digest("hex").slice(0, 8);
}

/** Insert an 8-char content hash before the file's extension (preserving compound extensions like `.wasm.mjs` and `.min.mjs`). */
export function fingerprintFilename(filename, hash) {
  const slashIdx = filename.lastIndexOf("/");
  const dir = slashIdx >= 0 ? filename.slice(0, slashIdx + 1) : "";
  const base = slashIdx >= 0 ? filename.slice(slashIdx + 1) : filename;
  const lower = base.toLowerCase();
  for (const ext of COMPOUND_HASH_EXTS) {
    if (lower.endsWith(ext) && base.length > ext.length) {
      const stem = base.slice(0, base.length - ext.length);
      const origExt = base.slice(base.length - ext.length);
      return `${dir}${stem}.${hash}${origExt}`;
    }
  }
  const dotIdx = base.lastIndexOf(".");
  if (dotIdx <= 0) return `${dir}${base}.${hash}`;
  return `${dir}${base.slice(0, dotIdx)}.${hash}${base.slice(dotIdx)}`;
}

function serializeInlineJson(value) {
  return JSON.stringify(value)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

function normalizeAssetMap(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("assetMap must be a plain object mapping logical asset names to relative paths");
  }
  const sorted = {};
  for (const key of Object.keys(raw).sort()) {
    const val = raw[key];
    if (typeof val !== "string" || val.length === 0 || hasControlChars(val)) {
      throw new Error(`invalid assetMap value for \`${key}\``);
    }
    sorted[key] = val;
  }
  return sorted;
}
const RGB_RE = /^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/;
const NAMESPACE_LINE_RE = /^\s*namespace\s+([A-Za-z_][A-Za-z0-9_]*(?:(?:::|\.)[A-Za-z_][A-Za-z0-9_]*)*)\b/;
const ENTRY_FN_LINE_RE = /^\s*function\s+(spurAppInit|spurAppEvent|spurAppInitBin|spurAppEventBin|salAppInit|salAppEvent)\s*\(/;

/**
 * Inspect Spur source text and return fully-qualified `--entry` names for
 * exported Spur UI application entrypoints (`spurAppInit`, `spurAppEvent`,
 * `spurAppInitBin`, `spurAppEventBin`, `salAppInit`, `salAppEvent`).
 */
export function detectSpurAppEntries(sourceText) {
  if (typeof sourceText !== "string" || sourceText.length === 0) return [];
  const entries = [];
  const seen = new Set();
  let currentNs = "";
  for (const rawLine of sourceText.split(/\r?\n/)) {
    const nsMatch = NAMESPACE_LINE_RE.exec(rawLine);
    if (nsMatch) {
      currentNs = nsMatch[1].replaceAll(".", "::");
      continue;
    }
    const fnMatch = ENTRY_FN_LINE_RE.exec(rawLine);
    if (fnMatch) {
      const fqName = currentNs ? `${currentNs}::${fnMatch[1]}` : fnMatch[1];
      if (!seen.has(fqName)) {
        seen.add(fqName);
        entries.push(fqName);
      }
    }
  }
  return entries;
}

function hasControlChars(str) {
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

export function escapeHtmlText(raw) {
  return String(raw)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function isReservedOutputName(name) {
  return RESERVED_SET.has(String(name).toLowerCase());
}

export function validateBasePath(raw) {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 256) {
    throw new Error(`base path must be between 1 and 256 characters: ${raw}`);
  }
  if (!raw.startsWith("/") || !raw.endsWith("/")) {
    throw new Error(`base path must start and end with \`/\`: ${raw}`);
  }
  if (raw.startsWith("//")) {
    throw new Error(`base path cannot start with \`//\`: ${raw}`);
  }
  if (hasControlChars(raw) || /[\s"'`<>\\]/.test(raw)) {
    throw new Error(`base path contains disallowed characters: ${raw}`);
  }
  return raw;
}

export function validateRelativeAssetPath(raw) {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    throw new Error("asset path cannot be empty");
  }
  if (raw.startsWith("/")) {
    throw new Error(`asset path must be relative (leading \`/\` is not allowed): ${raw}`);
  }
  if (raw.includes("\\")) {
    throw new Error(`asset path must use forward slashes (\`\\\` is not allowed): ${raw}`);
  }
  if (hasControlChars(raw)) {
    throw new Error("asset path cannot contain control characters");
  }
  const parts = raw.split("/");
  const normal = [];
  for (const seg of parts) {
    if (seg === "..") {
      throw new Error(`asset path cannot contain parent traversal \`..\`: ${raw}`);
    }
    if (seg !== "" && seg !== ".") {
      normal.push(seg);
    }
  }
  if (normal.length === 0) {
    throw new Error(`asset path must name a file or directory: ${raw}`);
  }
  if (isReservedOutputName(normal[0])) {
    throw new Error(`asset path collides with reserved output \`${normal[0].toLowerCase()}\`: ${raw}`);
  }
  return normal.join("/");
}

function validateLinkPath(raw, allowedExts, label) {
  const normalized = validateRelativeAssetPath(raw);
  if (/[\s"'`<>#?%]/.test(raw)) {
    throw new Error(`${label} contains disallowed URL or HTML characters: ${raw}`);
  }
  const ext = path.extname(normalized).toLowerCase();
  if (allowedExts && !allowedExts.has(ext)) {
    throw new Error(`${label} has unsupported extension \`${ext}\`: ${raw}`);
  }
  return normalized;
}

function faviconMimeType(relPath) {
  const ext = path.extname(relPath).toLowerCase();
  if (ext === ".svg") return "image/svg+xml";
  if (ext === ".png") return "image/png";
  if (ext === ".webp") return "image/webp";
  return "image/x-icon";
}

function escapeStyleText(raw) {
  return String(raw).replaceAll("</", "<\\/");
}

export function validatePreset(raw) {
  if (raw === "" || raw === undefined || raw === null) return "";
  if (typeof raw !== "string" || !PRESET_RE.test(raw)) {
    throw new Error(`preset must match /^[a-z0-9-]{1,32}$/: ${raw}`);
  }
  return raw;
}

export function validateThemeColor(raw) {
  if (raw === "" || raw === undefined || raw === null) return "";
  if (typeof raw !== "string" || raw.length > 64) {
    throw new Error(`themeColor must be a valid hex or rgb/rgba color: ${raw}`);
  }
  if (isSafeColor(raw) && !raw.startsWith("var(")) return raw;
  const m = RGB_RE.exec(raw);
  if (m) {
    const r = Number(m[1]), g = Number(m[2]), b = Number(m[3]);
    if (r >= 0 && r <= 255 && g >= 0 && g <= 255 && b >= 0 && b <= 255) return raw;
  }
  throw new Error(`themeColor must be a valid hex or rgb/rgba color: ${raw}`);
}

function normalizePrerenderRoute(rawRoute) {
  if (typeof rawRoute !== "string" || rawRoute.length === 0 || rawRoute.length > 256) {
    throw new Error(`prerender route must be a non-empty string up to 256 characters: ${rawRoute}`);
  }
  if (!rawRoute.startsWith("/")) {
    throw new Error(`prerender route must start with \`/\`: ${rawRoute}`);
  }
  if (hasControlChars(rawRoute) || /[\s"'`<>\\?#]/.test(rawRoute)) {
    throw new Error(`prerender route contains disallowed characters: ${rawRoute}`);
  }
  const trimmed = rawRoute.replace(/^\/+|\/+$/g, "");
  if (trimmed === "") {
    return { route: "/", relPath: "" };
  }
  const segs = trimmed.split("/");
  for (const seg of segs) {
    if (seg === "" || seg === "." || seg === "..") {
      throw new Error(`prerender route contains invalid path segment \`${seg}\`: ${rawRoute}`);
    }
  }
  if (isReservedOutputName(segs[0])) {
    throw new Error(`prerender route collides with reserved output \`${segs[0].toLowerCase()}\`: ${rawRoute}`);
  }
  return { route: `/${segs.join("/")}`, relPath: `${segs.join("/")}/index.html` };
}

export function renderIndexHtml({
  title = "Spur App",
  base = "/",
  description = "",
  favicon = "",
  fullscreen = false,
  stylesheets = [],
  prerenderHtml = "",
  prerenderCss = "",
  preset = "",
  themeColor = "",
  headHtml = "",
  bundle = false,
  hashAssets = false,
  assetMap = null,
} = {}) {
  const validPreset = validatePreset(preset);
  const validThemeColor = validateThemeColor(themeColor);
  if (typeof headHtml !== "string") {
    throw new Error("headHtml must be a string");
  }
  const normalizedAssetMap = normalizeAssetMap(assetMap);
  const resolveMappedHref = (logicalKey, fallbackHref) => {
    const mapped = normalizedAssetMap?.[logicalKey];
    if (typeof mapped !== "string" || mapped.length === 0) return fallbackHref;
    return mapped.startsWith("./") || mapped.startsWith("/") ? mapped : `./${mapped}`;
  };
  const runtimeCssKey = bundle ? "spur-ui.min.css" : "apollo.css";
  const runtimeJsKey = bundle ? "spur-ui.min.mjs" : "app.mjs";
  const runtimeCssHref = resolveMappedHref(
    runtimeCssKey,
    bundle ? "./spur-ui-web/spur-ui.min.css" : "./spur-ui-web/apollo.css",
  );
  const runtimeJsHref = resolveMappedHref(
    runtimeJsKey,
    bundle ? "./spur-ui-web/spur-ui.min.mjs" : "./spur-ui-web/app.mjs",
  );
  const wasmHref = resolveMappedHref("app.wasm", "./app.wasm");
  const loaderHref = resolveMappedHref("app.wasm.mjs", "./app.wasm.mjs");
  const htmlTag = validPreset
    ? `<html lang="en" data-spur-preset="${escapeHtmlText(validPreset)}">`
    : '<html lang="en">';
  const themeColorLine = validThemeColor
    ? `<meta name="theme-color" content="${escapeHtmlText(validThemeColor)}">\n`
    : "";
  const descLine = description
    ? `<meta name="description" content="${escapeHtmlText(description)}">\n`
    : "";
  const iconLine = favicon
    ? `<link rel="icon" type="${faviconMimeType(favicon)}" href="./${escapeHtmlText(favicon)}">\n`
    : "";
  const extraSheets = stylesheets
    .map((sheet) => `<link rel="stylesheet" href="./${escapeHtmlText(sheet)}">\n`)
    .join("");
  const ssrCss = typeof prerenderCss === "string" ? prerenderCss : "";
  const ssrStyleLine = ssrCss.length > 0
    ? `<style data-spur-ssr-sheet="1">${escapeStyleText(ssrCss)}</style>\n`
    : "";
  const assetsScriptLine = hashAssets
    ? `<script>window.__SPUR_ASSETS__=${serializeInlineJson(normalizedAssetMap ?? {})};</script>\n`
    : "";
  const extraHead = headHtml.length > 0
    ? (headHtml.endsWith("\n") ? headHtml : `${headHtml}\n`)
    : "";
  const viewport = fullscreen
    ? "width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover"
    : "width=device-width, initial-scale=1";
  const bodyTag = fullscreen ? '<body class="spur-gpu-fullscreen">' : "<body>";
  const ssrInner = typeof prerenderHtml === "string" ? prerenderHtml : "";
  const appMount = ssrInner.length > 0
    ? `<div id="app" class="spur-root" data-spur-ssr="1">${ssrInner}</div>`
    : '<div id="app" class="spur-root"></div>';
  return `<!doctype html>
${htmlTag}
<head>
<meta charset="utf-8">
<base href="${escapeHtmlText(base)}">
<meta name="viewport" content="${viewport}">
${themeColorLine}${descLine}<title>${escapeHtmlText(title)}</title>
${iconLine}<link rel="stylesheet" href="${escapeHtmlText(runtimeCssHref)}">
${extraSheets}${ssrStyleLine}<link rel="modulepreload" href="${escapeHtmlText(runtimeJsHref)}">
<link rel="modulepreload" href="${escapeHtmlText(loaderHref)}">
${assetsScriptLine}${extraHead}</head>
${bodyTag}
${appMount}
<script type="module">
import { mountSpurApp } from ${serializeInlineJson(runtimeJsHref)};
mountSpurApp({
  root: "#app",
  wasmUrl: new URL(${serializeInlineJson(wasmHref)}, document.baseURI).href,
  bridgeUrl: new URL(${serializeInlineJson(loaderHref)}, document.baseURI).href,
  manifestUrl: new URL("./web-manifest.json", document.baseURI).href,
}).catch((err) => console.error("[spur-ui-web]", err));
</script>
</body>
</html>
`;
}

export function renderRedirects(base = "/") {
  return `${base}* ${base}index.html 200\n`;
}

export function renderWebManifestJson({
  title = "Spur App",
  base = "/",
  appWasm = "app.wasm",
  appLoader = "app.wasm.mjs",
  appWasmBytes = 0,
  appLoaderBytes = 0,
  appEntries = [],
  chunks = {},
  shaders = {},
  assets = [],
  hashAssets = false,
  assetMap = null,
  runtimeSource = "packages/spur-ui-web",
  runtimeFiles = [],
  stylesheets = [],
  favicon = null,
} = {}) {
  const normalizedAssetMap = normalizeAssetMap(assetMap);
  const doc = {
    format: 1,
    title,
    base,
    app: {
      wasm: appWasm,
      loader: appLoader,
      wasm_bytes: appWasmBytes,
      loader_bytes: appLoaderBytes,
      entries: appEntries,
    },
    chunks,
    shaders,
    assets,
    ...(hashAssets ? { hash_assets: true, asset_map: normalizedAssetMap ?? {} } : {}),
    runtime: {
      source: runtimeSource,
      files: runtimeFiles,
    },
    stylesheets,
    favicon: favicon || null,
    fallback: ["_redirects", "404.html"],
  };
  return `${JSON.stringify(doc, null, 2)}\n`;
}

function copyAssetTree(srcPath, destRoot, relPrefix, outAssetList) {
  const stat = fs.lstatSync(srcPath);
  if (stat.isSymbolicLink()) {
    throw new Error(`symbolic links are not allowed in web assets: ${srcPath}`);
  }
  if (stat.isFile()) {
    const destPath = path.join(destRoot, relPrefix);
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    fs.copyFileSync(srcPath, destPath);
    outAssetList.push(relPrefix.split(path.sep).join("/"));
    return;
  }
  if (stat.isDirectory()) {
    const entries = fs.readdirSync(srcPath).sort();
    for (const entry of entries) {
      if (entry.includes("\\")) {
        throw new Error(`disallowed backslash in asset filename: ${entry}`);
      }
      copyAssetTree(
        path.join(srcPath, entry),
        destRoot,
        path.join(relPrefix, entry),
        outAssetList,
      );
    }
    return;
  }
  throw new Error(`asset must be a regular file or directory: ${srcPath}`);
}

function copyRuntimeFiles(runtimeDir, stagingDir, { hashAssets = false } = {}) {
  const destDir = path.join(stagingDir, "spur-ui-web");
  fs.mkdirSync(destDir, { recursive: true });
  const entries = fs.readdirSync(runtimeDir).sort();
  const seenFolded = new Set();
  const copied = [];
  const assetMapEntries = {};
  for (const name of entries) {
    if (name.startsWith(".") || NODE_ONLY_FILES.has(name)) continue;
    const ext = path.extname(name).toLowerCase();
    if (ext !== ".mjs" && ext !== ".css") continue;
    const src = path.join(runtimeDir, name);
    const stat = fs.lstatSync(src);
    if (!stat.isFile()) {
      throw new Error(`runtime file must be a regular file (no symlinks or dirs): ${name}`);
    }
    const folded = name.toLowerCase();
    if (seenFolded.has(folded)) {
      throw new Error(`runtime files collide case-insensitively: ${name}`);
    }
    seenFolded.add(folded);
    let outName = name;
    if (hashAssets && name === "apollo.css") {
      const buf = fs.readFileSync(src);
      outName = fingerprintFilename("apollo.css", contentHash8(buf));
      fs.writeFileSync(path.join(destDir, outName), buf);
      assetMapEntries["apollo.css"] = `./spur-ui-web/${outName}`;
    } else {
      fs.copyFileSync(src, path.join(destDir, outName));
      if (hashAssets && name === "app.mjs") {
        assetMapEntries["app.mjs"] = `./spur-ui-web/${outName}`;
      }
    }
    copied.push(outName);
  }
  copied.sort();
  return { runtimeFiles: copied, assetMapEntries };
}

function writeBundledRuntimeFiles(runtimeDir, stagingDir, { hashAssets = false } = {}) {
  const destDir = path.join(stagingDir, "spur-ui-web");
  fs.mkdirSync(destDir, { recursive: true });
  const cssBundle = bundleApolloCss(runtimeDir);
  const cssFileName = hashAssets
    ? fingerprintFilename("spur-ui.min.css", contentHash8(cssBundle.css))
    : "spur-ui.min.css";
  fs.writeFileSync(path.join(destDir, cssFileName), cssBundle.css, "utf8");

  const jsPack = bundleRuntimeWithLazyChunks(runtimeDir, {
    filenameFor: hashAssets
      ? (logicalName, code) => fingerprintFilename(logicalName, contentHash8(code))
      : null,
  });
  const jsBundle = jsPack.main;
  const jsFileName = hashAssets
    ? fingerprintFilename("spur-ui.min.mjs", contentHash8(jsBundle.js))
    : "spur-ui.min.mjs";
  fs.writeFileSync(path.join(destDir, jsFileName), jsBundle.js, "utf8");

  const runtimeFiles = [cssFileName, jsFileName];
  const assetMapEntries = {
    "spur-ui.min.css": `./spur-ui-web/${cssFileName}`,
    "spur-ui.min.mjs": `./spur-ui-web/${jsFileName}`,
  };
  const lazyChunks = {};
  for (const chunk of jsPack.chunks) {
    fs.writeFileSync(path.join(destDir, chunk.fileName), chunk.js, "utf8");
    runtimeFiles.push(chunk.fileName);
    assetMapEntries[chunk.logicalName] = `./spur-ui-web/${chunk.fileName}`;
    lazyChunks[chunk.logicalName] = {
      file: chunk.fileName,
      rawBytes: chunk.rawBytes,
      gzipBytes: chunk.gzipBytes,
      moduleCount: chunk.moduleCount,
    };
  }
  runtimeFiles.sort();

  return {
    runtimeFiles,
    assetMapEntries,
    bundleStats: {
      css: {
        rawBytes: cssBundle.rawBytes,
        gzipBytes: cssBundle.gzipBytes,
        sourceCount: cssBundle.sourceCount,
      },
      js: {
        rawBytes: jsBundle.rawBytes,
        gzipBytes: jsBundle.gzipBytes,
        moduleCount: jsBundle.moduleCount,
      },
      lazyChunks,
    },
  };
}

function writeGzipSibling(stagingDir, relPath, outList) {
  const absPath = path.join(stagingDir, relPath);
  const gzBuf = zlib.gzipSync(fs.readFileSync(absPath), { level: 9 });
  const gzRel = `${relPath}.gz`;
  fs.writeFileSync(path.join(stagingDir, gzRel), gzBuf);
  outList.push(gzRel.split(path.sep).join("/"));
}

function freshSibling(parentDir, kind) {
  for (let i = 0; i < 64; i += 1) {
    stagingSeq += 1;
    const candidate = path.join(parentDir, `.spur-web-${kind}-${process.pid}-${stagingSeq}`);
    if (!fs.existsSync(candidate)) return candidate;
  }
  throw new Error(`cannot allocate sibling ${kind} directory in ${parentDir}`);
}

function ensureOutDirSafe(outPath) {
  let exists = false;
  try {
    const stat = fs.lstatSync(outPath);
    if (!stat.isDirectory()) {
      throw new Error(`output path exists and is not a directory: ${outPath}`);
    }
    exists = true;
  } catch (err) {
    if (err?.code !== "ENOENT") throw err;
  }
  if (exists) {
    const entries = fs.readdirSync(outPath);
    if (entries.length > 0) {
      const marker = path.join(outPath, PREVIOUS_BUNDLE_MARKER);
      const hasMarker = fs.existsSync(marker) && fs.lstatSync(marker).isFile();
      if (!hasMarker) {
        throw new Error(
          `output directory \`${outPath}\` is not empty and holds no \`${PREVIOUS_BUNDLE_MARKER}\`; refusing to overwrite`,
        );
      }
    }
  }
  return exists;
}

/**
 * Atomically stage and commit a Spur UI Web SPA bundle into `outDir`.
 */
export function stageWebDist({
  outDir,
  title = "Spur App",
  base = "/",
  description = "",
  favicon = "",
  fullscreen = false,
  wasmPath = "",
  loaderPath = "",
  runtimeDir = PACKAGE_DIR,
  assets = [],
  stylesheets = [],
  appEntries = [],
  prerenderHtml = "",
  prerenderCss = "",
  prerenderRoutes = null,
  preset = "",
  themeColor = "",
  headHtml = "",
  bundle = false,
  gzip = false,
  hashAssets = false,
} = {}) {
  if (typeof outDir !== "string" || outDir.trim() === "") {
    throw new Error("stageWebDist requires outDir");
  }
  if (typeof title !== "string" || title.trim().length === 0 || title.length > 256 || hasControlChars(title)) {
    throw new Error("title must be a non-empty string up to 256 characters without control characters");
  }
  validateBasePath(base);
  if (typeof description !== "string" || description.length > 320 || hasControlChars(description)) {
    throw new Error("description must be at most 320 characters without control characters");
  }
  const validPreset = validatePreset(preset);
  const validThemeColor = validateThemeColor(themeColor);
  if (typeof headHtml !== "string") {
    throw new Error("headHtml must be a string");
  }
  if (typeof prerenderHtml !== "string") {
    throw new Error("prerenderHtml must be a string");
  }
  if (typeof prerenderCss !== "string") {
    throw new Error("prerenderCss must be a string");
  }

  // Validate prerenderRoutes upfront before touching disk.
  let rootRouteEntry = null;
  const extraRoutePages = [];
  if (prerenderRoutes !== null && prerenderRoutes !== undefined) {
    const entries = prerenderRoutes instanceof Map
      ? Array.from(prerenderRoutes.entries())
      : (typeof prerenderRoutes === "object" && !Array.isArray(prerenderRoutes)
        ? Object.entries(prerenderRoutes)
        : null);
    if (entries === null) {
      throw new Error("prerenderRoutes must be a Map or plain object");
    }
    const seenRoutes = new Set();
    for (const [rawRoute, payload] of entries) {
      const { route, relPath } = normalizePrerenderRoute(rawRoute);
      if (seenRoutes.has(route.toLowerCase())) {
        throw new Error(`duplicate prerender route: ${route}`);
      }
      seenRoutes.add(route.toLowerCase());
      const entry = {
        route,
        relPath,
        title: typeof payload?.title === "string" && payload.title.length > 0 ? payload.title : title,
        html: typeof payload?.html === "string" ? payload.html : "",
        css: typeof payload?.css === "string" ? payload.css : "",
      };
      if (route === "/") rootRouteEntry = entry;
      else extraRoutePages.push(entry);
    }
  }

  const normalizedFavicon = favicon ? validateLinkPath(favicon, FAVICON_EXTS, "favicon") : "";
  const normalizedSheets = [];
  const seenSheets = new Set();
  for (const sheet of stylesheets) {
    const rel = typeof sheet === "string" ? sheet : sheet?.dest ?? sheet?.path;
    const norm = validateLinkPath(rel, STYLESHEET_EXTS, "stylesheet");
    if (seenSheets.has(norm.toLowerCase())) {
      throw new Error(`duplicate stylesheet: ${rel}`);
    }
    seenSheets.add(norm.toLowerCase());
    normalizedSheets.push(norm);
  }

  // Validate all asset entries upfront before touching disk.
  const plannedAssets = [];
  const seenAssetDests = new Set();
  for (const item of assets) {
    let destRel;
    let srcPath = null;
    let content = null;
    if (typeof item === "string") {
      destRel = validateRelativeAssetPath(item);
      srcPath = path.resolve(item);
    } else if (item && typeof item === "object") {
      destRel = validateRelativeAssetPath(item.dest ?? item.path ?? "");
      if (typeof item.src === "string") {
        srcPath = path.resolve(item.src);
      } else if (item.content !== undefined) {
        content = item.content;
      } else {
        throw new Error(`asset entry for \`${destRel}\` requires \`src\` or \`content\``);
      }
    } else {
      throw new Error("asset entry must be a path string or `{ dest, src | content }` object");
    }
    const folded = destRel.toLowerCase();
    if (seenAssetDests.has(folded)) {
      throw new Error(`duplicate asset destination: ${destRel}`);
    }
    seenAssetDests.add(folded);
    plannedAssets.push({ destRel, srcPath, content });
  }

  const absOut = path.resolve(outDir);
  const parentDir = path.dirname(absOut);
  fs.mkdirSync(parentDir, { recursive: true });
  const outExists = ensureOutDirSafe(absOut);

  const absRuntime = path.resolve(runtimeDir);
  if (!fs.existsSync(absRuntime) || !fs.statSync(absRuntime).isDirectory()) {
    throw new Error(`runtimeDir does not exist or is not a directory: ${runtimeDir}`);
  }
  const realRuntime = fs.realpathSync(absRuntime);
  if (realRuntime === absOut || realRuntime.startsWith(absOut + path.sep)) {
    throw new Error(`outDir \`${absOut}\` cannot contain runtimeDir \`${realRuntime}\``);
  }

  const stagingDir = freshSibling(parentDir, "staging");
  fs.mkdirSync(stagingDir);

  let committed = false;
  try {
    const useBundle = Boolean(bundle);
    const useGzip = Boolean(gzip);
    const useHashAssets = Boolean(hashAssets);
    let runtimeFiles;
    let bundleStats = null;
    const rawAssetMap = {};
    if (useBundle) {
      const bundled = writeBundledRuntimeFiles(realRuntime, stagingDir, { hashAssets: useHashAssets });
      runtimeFiles = bundled.runtimeFiles;
      bundleStats = bundled.bundleStats;
      if (useHashAssets) Object.assign(rawAssetMap, bundled.assetMapEntries);
    } else {
      const copied = copyRuntimeFiles(realRuntime, stagingDir, { hashAssets: useHashAssets });
      runtimeFiles = copied.runtimeFiles;
      if (useHashAssets) Object.assign(rawAssetMap, copied.assetMapEntries);
    }

    let appWasmFile = "app.wasm";
    let appLoaderFile = "app.wasm.mjs";
    let appWasmBytes = 0;
    let appLoaderBytes = 0;
    let hasWasm = false;
    let hasLoader = false;
    if (wasmPath) {
      const absWasm = path.resolve(wasmPath);
      const wasmBuf = fs.readFileSync(absWasm);
      if (useHashAssets) {
        appWasmFile = fingerprintFilename("app.wasm", contentHash8(wasmBuf));
        rawAssetMap["app.wasm"] = `./${appWasmFile}`;
      }
      fs.writeFileSync(path.join(stagingDir, appWasmFile), wasmBuf);
      appWasmBytes = wasmBuf.length;
      hasWasm = true;
      const effectiveLoader = loaderPath || (fs.existsSync(`${absWasm}.mjs`) ? `${absWasm}.mjs` : "");
      if (effectiveLoader) {
        const loaderBuf = fs.readFileSync(path.resolve(effectiveLoader));
        if (useHashAssets) {
          appLoaderFile = fingerprintFilename("app.wasm.mjs", contentHash8(loaderBuf));
          rawAssetMap["app.wasm.mjs"] = `./${appLoaderFile}`;
        }
        fs.writeFileSync(path.join(stagingDir, appLoaderFile), loaderBuf);
        appLoaderBytes = loaderBuf.length;
        hasLoader = true;
      }
    } else if (loaderPath) {
      const loaderBuf = fs.readFileSync(path.resolve(loaderPath));
      if (useHashAssets) {
        appLoaderFile = fingerprintFilename("app.wasm.mjs", contentHash8(loaderBuf));
        rawAssetMap["app.wasm.mjs"] = `./${appLoaderFile}`;
      }
      fs.writeFileSync(path.join(stagingDir, appLoaderFile), loaderBuf);
      appLoaderBytes = loaderBuf.length;
      hasLoader = true;
    }

    const assetMap = useHashAssets ? normalizeAssetMap(rawAssetMap) : null;

    const copiedAssets = [];
    for (const asset of plannedAssets) {
      if (asset.srcPath !== null) {
        copyAssetTree(asset.srcPath, stagingDir, asset.destRel, copiedAssets);
      } else {
        const destPath = path.join(stagingDir, asset.destRel);
        fs.mkdirSync(path.dirname(destPath), { recursive: true });
        fs.writeFileSync(destPath, asset.content);
        copiedAssets.push(asset.destRel);
      }
    }
    copiedAssets.sort();

    const rootTitle = rootRouteEntry ? rootRouteEntry.title : title;
    const rootHtml = prerenderHtml.length > 0 ? prerenderHtml : (rootRouteEntry?.html ?? "");
    const rootCss = prerenderCss.length > 0 ? prerenderCss : (rootRouteEntry?.css ?? "");

    const indexHtml = renderIndexHtml({
      title: rootTitle,
      base,
      description,
      favicon: normalizedFavicon,
      fullscreen: Boolean(fullscreen),
      stylesheets: normalizedSheets,
      prerenderHtml: rootHtml,
      prerenderCss: rootCss,
      preset: validPreset,
      themeColor: validThemeColor,
      headHtml,
      bundle: useBundle,
      hashAssets: useHashAssets,
      assetMap,
    });
    fs.writeFileSync(path.join(stagingDir, "index.html"), indexHtml, "utf8");
    fs.writeFileSync(path.join(stagingDir, "404.html"), indexHtml, "utf8");
    fs.writeFileSync(path.join(stagingDir, "_redirects"), renderRedirects(base), "utf8");

    const prerenderedRoutes = rootRouteEntry ? ["/"] : [];
    for (const page of extraRoutePages) {
      const routeHtml = renderIndexHtml({
        title: page.title,
        base,
        description,
        favicon: normalizedFavicon,
        fullscreen: Boolean(fullscreen),
        stylesheets: normalizedSheets,
        prerenderHtml: page.html,
        prerenderCss: page.css,
        preset: validPreset,
        themeColor: validThemeColor,
        headHtml,
        bundle: useBundle,
        hashAssets: useHashAssets,
        assetMap,
      });
      const destPath = path.join(stagingDir, page.relPath);
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      fs.writeFileSync(destPath, routeHtml, "utf8");
      prerenderedRoutes.push(page.route);
    }

    const gzipFiles = [];
    if (useGzip) {
      writeGzipSibling(stagingDir, "index.html", gzipFiles);
      if (hasWasm) writeGzipSibling(stagingDir, appWasmFile, gzipFiles);
      if (hasLoader) writeGzipSibling(stagingDir, appLoaderFile, gzipFiles);
      for (const file of runtimeFiles) {
        writeGzipSibling(stagingDir, path.join("spur-ui-web", file), gzipFiles);
      }
      for (const page of extraRoutePages) {
        writeGzipSibling(stagingDir, page.relPath, gzipFiles);
      }
      gzipFiles.sort();
    }

    const manifestJson = renderWebManifestJson({
      title,
      base,
      appWasm: appWasmFile,
      appLoader: appLoaderFile,
      appWasmBytes,
      appLoaderBytes,
      appEntries,
      assets: copiedAssets,
      hashAssets: useHashAssets,
      assetMap,
      runtimeSource: "packages/spur-ui-web",
      runtimeFiles,
      stylesheets: normalizedSheets,
      favicon: normalizedFavicon || null,
    });
    fs.writeFileSync(path.join(stagingDir, "web-manifest.json"), manifestJson, "utf8");

    // Atomic swap into `absOut`.
    if (!outExists) {
      fs.renameSync(stagingDir, absOut);
      committed = true;
    } else {
      const previousDir = freshSibling(parentDir, "previous");
      fs.renameSync(absOut, previousDir);
      try {
        fs.renameSync(stagingDir, absOut);
        committed = true;
      } catch (err) {
        try {
          fs.renameSync(previousDir, absOut);
        } catch {
          // Best-effort rollback
        }
        throw err;
      }
      fs.rmSync(previousDir, { recursive: true, force: true });
    }

    return {
      outDir: absOut,
      runtimeFiles,
      assets: copiedAssets,
      prerenderedRoutes,
      bundleStats,
      gzipFiles,
      manifest: JSON.parse(manifestJson),
      hashAssets: useHashAssets,
      assetMap,
    };
  } finally {
    if (!committed) {
      fs.rmSync(stagingDir, { recursive: true, force: true });
    }
  }
}

/**
 * Scaffold a clean starter Spur UI application (`app.spur`) in `targetDir`.
 */
export function scaffoldApp(targetDir, { title = "Spur Starter App" } = {}) {
  if (typeof targetDir !== "string" || targetDir.trim() === "") {
    throw new Error("scaffoldApp requires a target directory");
  }
  const absDir = path.resolve(targetDir);
  fs.mkdirSync(absDir, { recursive: true });
  const safeTitle = String(title).replaceAll("\\", "\\\\").replaceAll('"', '\\"');
  const appPath = path.join(absDir, "app.spur");
  const source = `namespace starter::web_app
  use spur::ui
  use spur::ui::app
  use spur::ui::kit
  use stdlib::text

  private function renderPage(count: Int) returns String effects [alloc]
  do
    var page = pageNew("${safeTitle}")
    pageWithState(edit page, formatInt64(count))

    let titleNode = heading(edit page.tree, 1, "${safeTitle}", styleText(defaultStyle(), TextSize::Xl2, FontWeight::Bold))
    let subtitle = leadText(edit page.tree, "Count: " + formatInt64(count))
    let incBtn = primaryButton(edit page.tree, "btn-inc", "Increment")
    let resetBtn = ghostButton(edit page.tree, "btn-reset", "Reset")

    var actionList: List<Int> = listNew()
    listPush(edit actionList, incBtn)
    listPush(edit actionList, resetBtn)
    let actions = hstack(edit page.tree, Space::Sm, actionList)

    var cardItems: List<Int> = listNew()
    listPush(edit cardItems, titleNode)
    listPush(edit cardItems, subtitle)
    listPush(edit cardItems, actions)
    let panel = card(edit page.tree, "", cardItems)

    var shellItems: List<Int> = listNew()
    listPush(edit shellItems, panel)
    let root = pageShell(edit page.tree, MaxWidth::Md, shellItems)
    return pageEncode(take page, root)
  end

  private function parseCount(raw: String) returns Int
  do
    let length = stringLength(raw)
    if length == 0
      return 0
    end
    var total = 0
    for i in 0..length
      let byte = stringByteAt(raw, i)
      if byte < 48 or byte > 57
        return 0
      end
      total = total * 10 + (byte - 48)
    end
    return total
  end

  function spurAppInit(path: String) returns String effects [alloc]
  do
    let _ = path
    return renderPage(0)
  end

  function spurAppEvent(state: String, eventJson: String) returns String effects [alloc]
  do
    var count = parseCount(state)
    match decodeEvent(eventJson)
      case Ok(ev)
        if isClick(ev, "btn-inc")
          count = count + 1
        else if isClick(ev, "btn-reset")
          count = 0
        end
      case Err(_)
        let _ = 0
    end
    return renderPage(count)
  end
end
`;
  fs.writeFileSync(appPath, source, "utf8");
  return { dir: absDir, appFile: appPath };
}

export function parseArgs(argv) {
  const args = Array.isArray(argv) ? argv : [];
  const opts = {
    command: "",
    positionals: [],
    outDir: "dist",
    entry: "",
    appEntries: [],
    treeShake: true,
    wasmOpt: null,
    title: "Spur App",
    base: "/",
    description: "",
    favicon: "",
    fullscreen: false,
    preset: "",
    themeColor: "",
    headHtml: "",
    wasmPath: "",
    loaderPath: "",
    runtimeDir: PACKAGE_DIR,
    assets: [],
    stylesheets: [],
    prerenderHtml: "",
    prerender: false,
    routes: [],
    bundle: false,
    gzip: false,
    hashAssets: false,
    stageOnly: false,
    spurBin: process.env.SPUR_BIN || "spur3",
    stdlib: process.env.SPUR_STDLIB || "",
    port: 4173,
    host: "127.0.0.1",
    liveReload: true,
    help: false,
  };

  let i = 0;
  while (i < args.length) {
    const token = args[i];
    if (!opts.command && !token.startsWith("-")) {
      opts.command = token;
      i += 1;
      continue;
    }
    const nextVal = (flag) => {
      if (i + 1 >= args.length) throw new Error(`missing value for ${flag}`);
      i += 2;
      return args[i - 1];
    };
    switch (token) {
      case "-h":
      case "--help":
        opts.help = true;
        i += 1;
        break;
      case "-o":
      case "--out":
        opts.outDir = nextVal(token);
        break;
      case "--entry": {
        const val = nextVal(token);
        if (val.includes("::") || (!val.endsWith(".spur") && !val.includes("/") && !val.includes("\\"))) {
          opts.appEntries.push(val);
        } else {
          opts.entry = val;
        }
        break;
      }
      case "--no-tree-shake":
        opts.treeShake = false;
        i += 1;
        break;
      case "--wasm-opt":
        if (opts.wasmOpt === false) {
          throw new Error("conflicting flags: --wasm-opt and --no-wasm-opt");
        }
        opts.wasmOpt = true;
        i += 1;
        break;
      case "--no-wasm-opt":
        if (opts.wasmOpt === true) {
          throw new Error("conflicting flags: --wasm-opt and --no-wasm-opt");
        }
        opts.wasmOpt = false;
        i += 1;
        break;
      case "--title":
        opts.title = nextVal(token);
        break;
      case "--base":
        opts.base = nextVal(token);
        break;
      case "--description":
        opts.description = nextVal(token);
        break;
      case "--favicon":
        opts.favicon = nextVal(token);
        break;
      case "--fullscreen":
        opts.fullscreen = true;
        i += 1;
        break;
      case "--preset":
        opts.preset = nextVal(token);
        break;
      case "--theme-color":
        opts.themeColor = nextVal(token);
        break;
      case "--head-html":
        opts.headHtml = nextVal(token);
        break;
      case "--wasm":
        opts.wasmPath = nextVal(token);
        break;
      case "--loader":
        opts.loaderPath = nextVal(token);
        break;
      case "--runtime-dir":
        opts.runtimeDir = nextVal(token);
        break;
      case "--asset":
        opts.assets.push(nextVal(token));
        break;
      case "--stylesheet":
        opts.stylesheets.push(nextVal(token));
        break;
      case "--prerender-html":
        opts.prerenderHtml = nextVal(token);
        break;
      case "--prerender":
        opts.prerender = true;
        i += 1;
        break;
      case "--routes": {
        const raw = nextVal(token);
        for (const part of raw.split(",")) {
          const trimmed = part.trim();
          if (trimmed.length > 0) opts.routes.push(trimmed);
        }
        break;
      }
      case "--bundle":
        opts.bundle = true;
        i += 1;
        break;
      case "--gzip":
        opts.gzip = true;
        i += 1;
        break;
      case "--hash":
        opts.hashAssets = true;
        i += 1;
        break;
      case "--stage-only":
        opts.stageOnly = true;
        i += 1;
        break;
      case "--spur-bin":
        opts.spurBin = nextVal(token);
        break;
      case "--stdlib":
        opts.stdlib = nextVal(token);
        break;
      case "--port":
        opts.port = Number(nextVal(token));
        if (!Number.isInteger(opts.port) || opts.port < 0 || opts.port > 65535) {
          throw new Error(`invalid --port value`);
        }
        break;
      case "--host":
        opts.host = nextVal(token);
        break;
      case "--no-reload":
        opts.liveReload = false;
        i += 1;
        break;
      default:
        if (token.startsWith("-")) {
          throw new Error(`unknown option: ${token}`);
        }
        opts.positionals.push(token);
        i += 1;
        break;
    }
  }
  return opts;
}

function usageText() {
  return `Usage: spur-ui-web <command> [options]

Commands:
  build   Compile a Spur entry to WASM (unless --stage-only/--wasm) and stage a web SPA bundle
  dev     Start a zero-dependency local dev server with SPA fallback and SSE live-reload
  init    Scaffold a clean starter Spur UI app (<dir>/app.spur)

Common options:
  -o, --out DIR        Output or served directory (default: dist)
  --entry FILE.spur    Spur source entry for \`build\`
  --entry NS::FN       WASM tree-shaking entrypoint name (repeatable; auto-detected by default)
  --no-tree-shake      Disable automatic \`--release --size --entry ...\` call-graph tree-shaking
  --wasm-opt           Require Binaryen \`wasm-opt -Oz\` post-pass via spur3 (fails if missing)
  --no-wasm-opt        Skip automatic Binaryen \`wasm-opt -Oz\` post-pass in spur3
  --title TITLE        Page <title> (default: Spur App)
  --base PATH          <base href> path starting/ending with / (default: /)
  --description TEXT   Optional <meta name="description">
  --favicon PATH       Optional favicon path (.svg/.png/.ico/.webp)
  --fullscreen         Enable fullscreen GPU shell
  --preset NAME        Optional CSS preset for <html data-spur-preset="..."> (e.g. apollo)
  --theme-color COLOR  Optional <meta name="theme-color"> hex/rgb color
  --head-html FILE     Optional HTML snippet file injected before </head>
  --wasm PATH          Prebuilt app.wasm path
  --loader PATH        Prebuilt app.wasm.mjs path
  --runtime-dir DIR    Override packages/spur-ui-web runtime directory
  --asset PATH         Additional static asset file or directory (repeatable)
  --stylesheet PATH    Additional .css stylesheet path (repeatable)
  --prerender-html F   HTML fragment file to inject inside #app (data-spur-ssr=1)
  --prerender          Automatically prerender compiled WASM routes into Zero-FOUC HTML+CSS
  --routes LIST        Comma-separated routes for --prerender (default: /)
  --bundle             Bundle & minify runtime (spur-ui.min.mjs, spur-ui.min.css, and lazy GPU/GFX chunks)
  --gzip               Emit level-9 pre-compressed .gz siblings for instant CDN serving
  --hash               Emit 8-char SHA-256 content-hashed asset filenames, manifest map, and window.__SPUR_ASSETS__
  --stage-only         Skip invoking spur3 compiler during \`build\`
  --spur-bin PATH      Path to spur3 binary (default: spur3)
  --stdlib DIR         Path to Spur stdlib directory
  --port PORT          Dev server port (default: 4173)
  --host HOST          Dev server host (default: 127.0.0.1)
  --no-reload          Disable SSE live-reload in \`dev\`
  -h, --help           Show this help message
`;
}

async function runCli(argv) {
  const opts = parseArgs(argv);
  if (opts.help || !opts.command) {
    process.stdout.write(usageText());
    return;
  }

  if (opts.command === "init") {
    const dir = opts.positionals[0] || ".";
    const res = scaffoldApp(dir, { title: opts.title === "Spur App" ? "Spur Starter App" : opts.title });
    console.log(`Scaffolded Spur UI app -> ${res.appFile}`);
    return;
  }

  if (opts.command === "build") {
    let wasmPath = opts.wasmPath;
    let loaderPath = opts.loaderPath;
    let resolvedEntries = [...opts.appEntries];
    let tempCompileDir = null;
    try {
      if (!opts.stageOnly && !wasmPath) {
        const entry = opts.entry || opts.positionals[0];
        if (!entry) {
          throw new Error("build requires --entry FILE.spur, --wasm PATH, or --stage-only");
        }
        if (opts.treeShake && resolvedEntries.length === 0 && fs.existsSync(entry)) {
          resolvedEntries = detectSpurAppEntries(fs.readFileSync(entry, "utf8"));
        }
        const absOut = path.resolve(opts.outDir);
        fs.mkdirSync(path.dirname(absOut), { recursive: true });
        tempCompileDir = freshSibling(path.dirname(absOut), "compile");
        fs.mkdirSync(tempCompileDir);
        const targetWasm = path.join(tempCompileDir, "app.wasm");
        const spurArgs = ["build", "--target", "wasm"];
        if (opts.treeShake) {
          spurArgs.push("--release", "--size");
          for (const fnEntry of resolvedEntries) {
            spurArgs.push("--entry", fnEntry);
          }
        }
        if (opts.wasmOpt === true) spurArgs.push("--wasm-opt");
        else if (opts.wasmOpt === false) spurArgs.push("--no-wasm-opt");
        if (opts.stdlib) spurArgs.push(`--stdlib=${opts.stdlib}`);
        spurArgs.push("-o", targetWasm, entry);
        const result = spawnSync(opts.spurBin, spurArgs, { stdio: "inherit" });
        if (result.error) {
          throw new Error(`failed to launch ${opts.spurBin}: ${result.error.message}`);
        }
        if (result.status !== 0) {
          throw new Error(`${opts.spurBin} exited with status ${result.status}`);
        }
        wasmPath = targetWasm;
        if (fs.existsSync(`${targetWasm}.mjs`)) {
          loaderPath = `${targetWasm}.mjs`;
        }
      }
      const prerenderHtml = opts.prerenderHtml
        ? fs.readFileSync(path.resolve(opts.prerenderHtml), "utf8")
        : "";
      const headHtml = opts.headHtml
        ? fs.readFileSync(path.resolve(opts.headHtml), "utf8")
        : "";
      let prerenderRoutes = null;
      if (opts.prerender) {
        const absWasm = wasmPath ? path.resolve(wasmPath) : "";
        const resolvedLoader = loaderPath
          ? path.resolve(loaderPath)
          : (absWasm && fs.existsSync(`${absWasm}.mjs`) ? `${absWasm}.mjs` : "");
        if (!absWasm || !resolvedLoader || !fs.existsSync(absWasm) || !fs.existsSync(resolvedLoader)) {
          throw new Error("--prerender requires compiled app.wasm and app.wasm.mjs");
        }
        const routeList = opts.routes.length > 0 ? opts.routes : ["/"];
        prerenderRoutes = await prerenderWasmRoutes({
          wasmPath: absWasm,
          loaderPath: resolvedLoader,
          routes: routeList,
        });
      }
      const staged = stageWebDist({
        outDir: opts.outDir,
        title: opts.title,
        base: opts.base,
        description: opts.description,
        favicon: opts.favicon,
        fullscreen: opts.fullscreen,
        preset: opts.preset,
        themeColor: opts.themeColor,
        headHtml,
        wasmPath,
        loaderPath,
        appEntries: resolvedEntries,
        runtimeDir: opts.runtimeDir,
        assets: opts.assets,
        stylesheets: opts.stylesheets,
        prerenderHtml,
        prerenderRoutes,
        bundle: opts.bundle,
        gzip: opts.gzip,
        hashAssets: opts.hashAssets,
      });
      let sizeSuffix = "";
      if (staged.bundleStats) {
        const { js, css } = staged.bundleStats;
        sizeSuffix += `, spur-ui.min.mjs: ${(js.rawBytes / 1024).toFixed(1)} KB raw / ${(js.gzipBytes / 1024).toFixed(1)} KB gzip`;
        sizeSuffix += `, spur-ui.min.css: ${(css.rawBytes / 1024).toFixed(1)} KB raw / ${(css.gzipBytes / 1024).toFixed(1)} KB gzip`;
      }
      if (staged.manifest.app.wasm_bytes > 0) {
        const wasmBytes = fs.readFileSync(path.join(staged.outDir, staged.manifest.app.wasm));
        const rawKb = (wasmBytes.length / 1024).toFixed(1);
        const gzipBytes = zlib.gzipSync(wasmBytes, { level: 9 }).length;
        const gzipKb = (gzipBytes / 1024).toFixed(1);
        sizeSuffix += `, ${staged.manifest.app.wasm}: ${rawKb} KB raw / ${gzipKb} KB gzip`;
      }
      if (staged.manifest.app.loader_bytes > 0) {
        const loaderBytes = fs.readFileSync(path.join(staged.outDir, staged.manifest.app.loader));
        const rawKb = (loaderBytes.length / 1024).toFixed(1);
        const gzipBytes = zlib.gzipSync(loaderBytes, { level: 9 }).length;
        const gzipKb = (gzipBytes / 1024).toFixed(1);
        sizeSuffix += `, ${staged.manifest.app.loader}: ${rawKb} KB raw / ${gzipKb} KB gzip`;
      }
      if (staged.gzipFiles.length > 0) {
        sizeSuffix += `, ${staged.gzipFiles.length} .gz file(s)`;
      }
      console.log(
        `Built Spur web bundle -> ${staged.outDir} (${staged.runtimeFiles.length} runtime file(s), ${staged.assets.length} asset(s)${sizeSuffix})`,
      );
    } finally {
      if (tempCompileDir) {
        fs.rmSync(tempCompileDir, { recursive: true, force: true });
      }
    }
    return;
  }

  if (opts.command === "dev") {
    const serveDir = opts.positionals[0] || opts.outDir;
    const dev = await createDevServer({
      rootDir: serveDir,
      port: opts.port,
      host: opts.host,
      liveReload: opts.liveReload,
    });
    console.log(`Spur UI dev server listening at ${dev.url} (root: ${path.resolve(serveDir)})`);

    let watcher = null;
    let debounceTimer = null;
    if (opts.liveReload) {
      const trigger = () => {
        if (debounceTimer) clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
          dev.notifyReload("fs-change");
        }, 80);
      };
      try {
        watcher = fs.watch(serveDir, { recursive: true }, trigger);
      } catch {
        watcher = fs.watch(serveDir, trigger);
      }
    }

    const shutdown = async () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      if (watcher) watcher.close();
      await dev.close();
      process.exit(0);
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
    return;
  }

  throw new Error(`unknown command: ${opts.command}\n\n${usageText()}`);
}

const isDirectRun = (() => {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(process.argv[1]);
  } catch {
    return false;
  }
})();

if (isDirectRun) {
  runCli(process.argv.slice(2)).catch((err) => {
    console.error(`error: ${err?.message ?? err}`);
    process.exitCode = 1;
  });
}
