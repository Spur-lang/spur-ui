// File picker (`pick_file`) and blob download (`download_blob`) commands for `cmds.mjs`.
// Zero dependencies, strict ES2022. Fails closed on unsupported environments, invalid filenames,
// user cancel, or files exceeding `MAX_FILE_BYTES`.

import { CONTROL_RE, reply, safeGet } from "./cmds_util.mjs";

export const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_FILENAME_LEN = 255;
const MAX_ACCEPT_LEN = 512;
const MAX_MIME_LEN = 128;
const KINDS = new Set(["pick_file", "download_blob"]);

/** Validate a download filename: non-empty, no `/`, `\`, `..`, control chars, or surrounding whitespace. */
export function sanitizeFilename(raw) {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_FILENAME_LEN) return null;
  if (raw.trim() !== raw || raw === "." || CONTROL_RE.test(raw)) return null;
  if (raw.includes("/") || raw.includes("\\") || raw.includes("..")) return null;
  return raw;
}

function sanitizeAccept(raw) {
  if (raw === undefined || raw === null || raw === "") return "";
  if (typeof raw !== "string" || raw.length > MAX_ACCEPT_LEN || CONTROL_RE.test(raw)) return null;
  return raw;
}

function sanitizeMime(raw) {
  if (raw === undefined || raw === null || raw === "") return "application/octet-stream";
  if (typeof raw !== "string" || raw.length > MAX_MIME_LEN || CONTROL_RE.test(raw)) return null;
  return raw;
}

function utf8ByteLength(text) {
  return new TextEncoder().encode(text).byteLength;
}

async function readFileText(file, maxBytes) {
  if (!file) return null;
  if (typeof file === "string") return utf8ByteLength(file) <= maxBytes ? file : null;
  if (typeof file !== "object") return null;
  if (Number.isFinite(file.size) && file.size > maxBytes) return null;
  if (typeof file.arrayBuffer === "function") {
    const buf = await file.arrayBuffer();
    if (!buf || buf.byteLength > maxBytes) return null;
    return new TextDecoder("utf-8").decode(buf);
  }
  if (typeof file.text === "function") {
    const text = await file.text();
    if (typeof text !== "string" || utf8ByteLength(text) > maxBytes) return null;
    return text;
  }
  if (typeof file.content === "string") {
    return utf8ByteLength(file.content) <= maxBytes ? file.content : null;
  }
  return null;
}

/**
 * `opts`: `{ win, doc, filePicker, blobDownloader, maxFileBytes, BlobImpl, URLImpl }`.
 * - `filePicker({ accept, maxBytes, id })` may return a string, `{ text() }`, `{ arrayBuffer() }`,
 *   `{ content, size? }`, or `null` (cancelled).
 * - `blobDownloader({ filename, mime, content, id })` may return `false` to indicate failure.
 */
export function createFiles(opts = {}) {
  const { win, doc, filePicker, blobDownloader, maxFileBytes = MAX_FILE_BYTES } = opts;
  const pending = new Set();

  async function pickFile(cmd) {
    const id = cmd.id;
    const accept = sanitizeAccept(cmd.accept);
    if (accept === null) return reply("file", id, "", false);

    if (typeof filePicker === "function") {
      try {
        const picked = await filePicker({ accept, maxBytes: maxFileBytes, id });
        const text = await readFileText(picked, maxFileBytes);
        return text === null ? reply("file", id, "", false) : reply("file", id, text, true);
      } catch {
        return reply("file", id, "", false);
      }
    }

    if (!doc || typeof doc.createElement !== "function") return reply("file", id, "", false);
    const input = safeGet(() => doc.createElement("input"));
    if (!input || typeof input.click !== "function" || typeof input.addEventListener !== "function") {
      return reply("file", id, "", false);
    }
    safeGet(() => input.setAttribute?.("type", "file"));
    if (accept !== "") safeGet(() => input.setAttribute?.("accept", accept));

    return new Promise((resolve) => {
      let settled = false;
      const cleanup = () => {
        pending.delete(cancelPending);
        safeGet(() => input.removeEventListener?.("change", onChange));
        safeGet(() => input.removeEventListener?.("cancel", onCancel));
      };
      const finish = (ev) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(ev);
      };
      const cancelPending = () => finish(reply("file", id, "", false));
      const onCancel = () => finish(reply("file", id, "", false));
      const onChange = async () => {
        try {
          const text = await readFileText(input.files?.[0], maxFileBytes);
          finish(text === null ? reply("file", id, "", false) : reply("file", id, text, true));
        } catch {
          finish(reply("file", id, "", false));
        }
      };
      pending.add(cancelPending);
      input.addEventListener("change", onChange);
      input.addEventListener("cancel", onCancel);
      try {
        input.click();
      } catch {
        finish(reply("file", id, "", false));
      }
    });
  }

  async function downloadBlob(cmd) {
    const id = cmd.id;
    const filename = sanitizeFilename(cmd.filename);
    const mime = sanitizeMime(cmd.mime);
    const content = typeof cmd.content === "string" ? cmd.content : null;
    if (!filename || !mime || content === null) return reply("file", id, "", false);

    if (typeof blobDownloader === "function") {
      try {
        const res = await blobDownloader({ filename, mime, content, id });
        return res === false ? reply("file", id, "", false) : reply("file", id, "", true);
      } catch {
        return reply("file", id, "", false);
      }
    }

    const BlobCtor = opts.BlobImpl ?? safeGet(() => win?.Blob) ?? globalThis.Blob;
    const UrlApi = opts.URLImpl ?? safeGet(() => win?.URL) ?? globalThis.URL;
    if (
      !doc || typeof doc.createElement !== "function" || typeof BlobCtor !== "function" ||
      typeof UrlApi?.createObjectURL !== "function" || typeof UrlApi?.revokeObjectURL !== "function"
    ) {
      return reply("file", id, "", false);
    }

    let href = null;
    try {
      const blob = new BlobCtor([content], { type: mime });
      href = UrlApi.createObjectURL(blob);
      const a = doc.createElement("a");
      if (!a || typeof a.click !== "function") return reply("file", id, "", false);
      a.setAttribute("href", href);
      a.setAttribute("download", filename);
      a.click();
      return reply("file", id, "", true);
    } catch {
      return reply("file", id, "", false);
    } finally {
      if (href !== null) safeGet(() => UrlApi.revokeObjectURL(href));
    }
  }

  function run(cmd) {
    if (cmd.k === "pick_file") return pickFile(cmd);
    if (cmd.k === "download_blob") return downloadBlob(cmd);
    return null;
  }

  function dispose() {
    for (const cancel of [...pending]) safeGet(cancel);
    pending.clear();
  }

  return { kinds: KINDS, run, dispose };
}
