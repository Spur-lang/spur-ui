// Zero-dependency ES2022 local development server for Spur UI Web SPA bundles.
// Serves static assets with strict MIME types and path containment, falls back
// extensionless SPA routes to `index.html`, and provides SSE live-reload at `/__spur_reload`.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";

export const RELOAD_ENDPOINT = "/__spur_reload";

export const MIME_TYPES = Object.freeze({
  ".html": "text/html; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".wasm": "application/wasm",
  ".json": "application/json; charset=utf-8",
  ".wgsl": "text/plain; charset=utf-8",
  ".glsl": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
});

const LIVE_RELOAD_SNIPPET = `\n<script>\n(() => {\n  const es = new EventSource("${RELOAD_ENDPOINT}");\n  es.addEventListener("reload", () => window.location.reload());\n})();\n</script>\n`;

function isContained(realRoot, targetPath) {
  return targetPath === realRoot || targetPath.startsWith(realRoot + path.sep);
}

function hasTraversalSegment(urlPath) {
  const segments = urlPath.split("/");
  for (const seg of segments) {
    if (seg === "..") return true;
  }
  return false;
}

function injectLiveReload(htmlText) {
  const closingBody = /<\/body>/i;
  if (closingBody.test(htmlText)) {
    return htmlText.replace(closingBody, `${LIVE_RELOAD_SNIPPET}</body>`);
  }
  return htmlText + LIVE_RELOAD_SNIPPET;
}

function sendText(res, statusCode, message, method) {
  const body = Buffer.from(message, "utf8");
  res.writeHead(statusCode, {
    "Content-Type": "text/plain; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "no-store",
  });
  if (method === "HEAD") {
    res.end();
  } else {
    res.end(body);
  }
}

function isRegularFileContained(realRoot, candidate) {
  try {
    const stat = fs.statSync(candidate);
    if (!stat.isFile()) return { ok: false, forbidden: false };
    const realTarget = fs.realpathSync(candidate);
    if (!isContained(realRoot, realTarget)) return { ok: false, forbidden: true };
    return { ok: true, forbidden: false, realPath: realTarget };
  } catch {
    return { ok: false, forbidden: false };
  }
}

function serveFile(res, filePath, method, injectReload) {
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
  let payload;
  if (injectReload && ext === ".html") {
    const html = fs.readFileSync(filePath, "utf8");
    payload = Buffer.from(injectLiveReload(html), "utf8");
  } else {
    payload = fs.readFileSync(filePath);
  }
  res.writeHead(200, {
    "Content-Type": contentType,
    "Content-Length": payload.length,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  if (method === "HEAD") {
    res.end();
  } else {
    res.end(payload);
  }
}

/**
 * Start a local Spur UI Web dev server.
 * @param {object} options
 * @param {string} options.rootDir - Directory containing the staged web bundle.
 * @param {number} [options.port=4173] - TCP port (pass `0` for an ephemeral port).
 * @param {string} [options.host="127.0.0.1"] - Bind host.
 * @param {boolean} [options.liveReload=true] - Enable `/__spur_reload` SSE endpoint and HTML injection.
 */
export async function createDevServer({
  rootDir,
  port = 4173,
  host = "127.0.0.1",
  liveReload = true,
} = {}) {
  if (typeof rootDir !== "string" || rootDir.trim() === "") {
    throw new Error("createDevServer requires a non-empty rootDir");
  }
  const realRoot = fs.realpathSync(rootDir);
  if (!fs.statSync(realRoot).isDirectory()) {
    throw new Error(`rootDir is not a directory: ${rootDir}`);
  }

  const sseClients = new Set();

  const server = http.createServer((req, res) => {
    const method = (req.method || "GET").toUpperCase();
    if (method !== "GET" && method !== "HEAD") {
      sendText(res, 405, "Method Not Allowed\n", method);
      return;
    }

    const rawUrl = req.url || "/";
    const rawPath = rawUrl.split(/[?#]/, 1)[0];

    if (liveReload && rawPath === RELOAD_ENDPOINT && method === "GET") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        "Connection": "keep-alive",
      });
      res.write(": connected\n\n");
      sseClients.add(res);
      const cleanup = () => {
        sseClients.delete(res);
      };
      req.on("close", cleanup);
      res.on("close", cleanup);
      return;
    }

    // Inspect raw path before decoding to catch literal `..`, `\`, or NUL bytes.
    if (rawPath.includes("\0") || rawPath.includes("\\") || hasTraversalSegment(rawPath)) {
      sendText(res, 403, "Forbidden\n", method);
      return;
    }

    let decodedPath;
    try {
      decodedPath = decodeURIComponent(rawPath);
    } catch {
      sendText(res, 400, "Bad Request\n", method);
      return;
    }

    if (decodedPath.includes("\0") || decodedPath.includes("\\") || hasTraversalSegment(decodedPath)) {
      sendText(res, 403, "Forbidden\n", method);
      return;
    }

    const relPath = decodedPath.replace(/^\/+/, "");
    const resolved = path.resolve(realRoot, relPath);
    if (!isContained(realRoot, resolved)) {
      sendText(res, 403, "Forbidden\n", method);
      return;
    }

    // Check direct file or directory index.html.
    let candidate = resolved;
    try {
      if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
        candidate = path.join(resolved, "index.html");
      }
    } catch {
      // Fall through to lookup / SPA fallback.
    }

    const direct = isRegularFileContained(realRoot, candidate);
    if (direct.forbidden) {
      sendText(res, 403, "Forbidden\n", method);
      return;
    }
    if (direct.ok) {
      const isIndex = path.basename(direct.realPath).toLowerCase() === "index.html";
      serveFile(res, direct.realPath, method, liveReload && isIndex);
      return;
    }

    // SPA fallback: extensionless paths resolve to root `index.html`; missing files with extensions 404.
    const lastSeg = decodedPath.split("/").filter(Boolean).pop() ?? "";
    if (path.extname(lastSeg) === "") {
      const fallbackPath = path.join(realRoot, "index.html");
      const fallback = isRegularFileContained(realRoot, fallbackPath);
      if (fallback.ok) {
        serveFile(res, fallback.realPath, method, liveReload);
        return;
      }
    }

    sendText(res, 404, "Not Found\n", method);
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : port;
  const displayHost = host.includes(":") ? `[${host}]` : host;
  const url = `http://${displayHost}:${actualPort}`;

  function notifyReload(reason = "change") {
    const frame = `event: reload\ndata: ${JSON.stringify({ reason })}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(frame);
      } catch {
        sseClients.delete(client);
      }
    }
  }

  async function close() {
    for (const client of sseClients) {
      try {
        client.end();
      } catch {
        // ignore already closed sockets
      }
    }
    sseClients.clear();
    if (typeof server.closeAllConnections === "function") {
      server.closeAllConnections();
    }
    await new Promise((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }

  return { server, url, host, port: actualPort, notifyReload, close };
}
