// pick_file and download_blob command cases (injected mocks + fake DOM).
import assert from "node:assert/strict";
import { createCommandRunner, MAX_FILE_BYTES, replyKindOf, sanitizeFilename } from "../cmds.mjs";
import { win } from "./cmds_mocks.mjs";

export const cases = [];
const test = (name, fn) => cases.push({ name, fn });

test("replyKindOf maps pick_file and download_blob to file; sanitizeFilename rejects traversal/control", () => {
  assert.equal(replyKindOf({ k: "pick_file", id: "p" }), "file");
  assert.equal(replyKindOf({ k: "download_blob", id: "d" }), "file");
  assert.equal(MAX_FILE_BYTES, 4 * 1024 * 1024);
  assert.equal(sanitizeFilename("notes.json"), "notes.json");
  assert.equal(sanitizeFilename("report-2026_v1.csv"), "report-2026_v1.csv");
  for (const bad of ["", ".", "..", "../secret", "a/b.txt", "a\\b.txt", "a..b", "a\u0000b", "a\nb", " lead", "trail ", "x".repeat(256), 42, null]) {
    assert.equal(sanitizeFilename(bad), null, JSON.stringify(bad));
  }
});

test("pick_file with mock filePicker: success, accept forwarding, cancel, oversize, error", async () => {
  const seen = [];
  const r = createCommandRunner({
    win: win(),
    maxFileBytes: 8,
    filePicker: async (opts) => {
      seen.push(opts);
      if (opts.id === "ok") return "hello!";
      if (opts.id === "utf8-over") return "ééééé"; // 10 UTF-8 bytes > 8
      if (opts.id === "size-over") return { size: 9, text: async () => "small" };
      if (opts.id === "cancel") return null;
      if (opts.id === "err") throw new Error("boom");
      return { text: async () => "from-f" };
    },
  });
  assert.deepEqual(
    await r.run({ k: "pick_file", id: "ok", accept: ".json,application/json" }),
    { kind: "file", id: "ok", value: "hello!", checked: false, ok: true, status: 0 },
  );
  assert.equal(seen[0].accept, ".json,application/json");
  assert.equal((await r.run({ k: "pick_file", id: "utf8-over", accept: ".txt" })).ok, false);
  assert.equal((await r.run({ k: "pick_file", id: "size-over", accept: ".txt" })).ok, false);
  assert.equal((await r.run({ k: "pick_file", id: "cancel", accept: "" })).ok, false);
  assert.equal((await r.run({ k: "pick_file", id: "err", accept: "" })).ok, false);
  assert.equal((await r.run({ k: "pick_file", id: "bad-accept", accept: ".txt\n" })).ok, false);
  assert.equal((await r.run({ k: "pick_file", id: "fileobj" })).value, "from-f");
});

test("pick_file browser DOM <input type=file>: change, cancel, oversize, unsupported, dispose", async () => {
  const created = [];
  function makeDoc(behavior) {
    return {
      createElement(tag) {
        const attrs = new Map();
        const ls = new Map();
        const input = {
          tag, attrs, files: [],
          setAttribute: (k, v) => attrs.set(k, v),
          getAttribute: (k) => attrs.get(k) ?? null,
          addEventListener: (t, fn) => ls.set(t, [...(ls.get(t) ?? []), fn]),
          removeEventListener: (t, fn) => ls.set(t, (ls.get(t) ?? []).filter((f) => f !== fn)),
          fire: (t) => { for (const fn of [...(ls.get(t) ?? [])]) fn(); },
          click() { behavior(input); },
        };
        created.push(input);
        return input;
      },
    };
  }
  const rOk = createCommandRunner({
    win: win(),
    doc: makeDoc((inp) => {
      inp.files = [{ size: 5, arrayBuffer: async () => new TextEncoder().encode("hello").buffer }];
      queueMicrotask(() => inp.fire("change"));
    }),
  });
  const res = await rOk.run({ k: "pick_file", id: "f1", accept: ".txt" });
  assert.deepEqual(res, { kind: "file", id: "f1", value: "hello", checked: false, ok: true, status: 0 });
  assert.equal(created[0].getAttribute("type"), "file");
  assert.equal(created[0].getAttribute("accept"), ".txt");

  const rCancel = createCommandRunner({
    win: win(),
    doc: makeDoc((inp) => { queueMicrotask(() => inp.fire("cancel")); }),
  });
  assert.equal((await rCancel.run({ k: "pick_file", id: "f2", accept: "" })).ok, false);

  const rBig = createCommandRunner({
    win: win(),
    maxFileBytes: 4,
    doc: makeDoc((inp) => {
      inp.files = [{ size: 10, arrayBuffer: async () => new TextEncoder().encode("0123456789").buffer }];
      queueMicrotask(() => inp.fire("change"));
    }),
  });
  assert.equal((await rBig.run({ k: "pick_file", id: "f3" })).ok, false);

  const rDispose = createCommandRunner({ win: win(), doc: makeDoc(() => {}) });
  const pending = rDispose.run({ k: "pick_file", id: "f4" });
  rDispose.dispose();
  assert.equal((await pending).ok, false, "dispose fails closed on open picker");

  const rUnsupported = createCommandRunner({ win: win(), doc: null });
  assert.equal((await rUnsupported.run({ k: "pick_file", id: "f5" })).ok, false);
});

test("download_blob with mock blobDownloader and browser Blob/URL/<a download>", async () => {
  const downloads = [];
  const r = createCommandRunner({
    win: win(),
    blobDownloader: async (d) => { downloads.push(d); return d.filename !== "fail.txt"; },
  });
  assert.deepEqual(
    await r.run({ k: "download_blob", id: "d1", filename: "data.json", mime: "application/json", content: '{"a":1}' }),
    { kind: "file", id: "d1", value: "", checked: false, ok: true, status: 0 },
  );
  assert.deepEqual(downloads[0], { filename: "data.json", mime: "application/json", content: '{"a":1}', id: "d1" });
  assert.equal((await r.run({ k: "download_blob", id: "d2", filename: "fail.txt", mime: "text/plain", content: "x" })).ok, false);
  for (const bad of ["../x.txt", "a/b.txt", "a\\b.txt", "", "x\u0001.txt"]) {
    assert.equal((await r.run({ k: "download_blob", id: "bad", filename: bad, mime: "text/plain", content: "x" })).ok, false, bad);
  }
  assert.equal((await r.run({ k: "download_blob", id: "badmime", filename: "ok.txt", mime: "text/plain\r\n", content: "x" })).ok, false);
  assert.equal((await r.run({ k: "download_blob", id: "nocontent", filename: "ok.txt", mime: "text/plain" })).ok, false);

  const clicked = [], revoked = [];
  const fakeUrl = {
    createObjectURL: (blob) => `blob:test/${blob.parts[0].length}`,
    revokeObjectURL: (u) => revoked.push(u),
  };
  class FakeBlob { constructor(parts, opts) { this.parts = parts; this.type = opts?.type; } }
  const fakeDoc = {
    createElement(tag) {
      const attrs = new Map();
      return {
        tag, attrs,
        setAttribute: (k, v) => attrs.set(k, v),
        click() {
          if (attrs.get("download") === "throw.txt") throw new Error("click failed");
          clicked.push({ tag, href: attrs.get("href"), download: attrs.get("download") });
        },
      };
    },
  };
  const rDom = createCommandRunner({ win: win(), doc: fakeDoc, BlobImpl: FakeBlob, URLImpl: fakeUrl });
  assert.equal((await rDom.run({ k: "download_blob", id: "b1", filename: "out.txt", mime: "text/plain", content: "abc" })).ok, true);
  assert.deepEqual(clicked, [{ tag: "a", href: "blob:test/3", download: "out.txt" }]);
  assert.deepEqual(revoked, ["blob:test/3"]);
  assert.equal((await rDom.run({ k: "download_blob", id: "b2", filename: "throw.txt", mime: "text/plain", content: "xy" })).ok, false);
  assert.deepEqual(revoked, ["blob:test/3", "blob:test/2"], "revokeObjectURL runs even if click throws");
});
