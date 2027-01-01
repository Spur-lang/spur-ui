// Zero-dependency single-file CSS & ESM bundler/minifier for `packages/spur-ui-web`.
// Node ES2022 only (uses `node:fs`, `node:path`, `node:zlib`).

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const NODE_ONLY_FILES = new Set([
  "cli.mjs",
  "dev_server.mjs",
  "ssr.mjs",
  "bundle_runtime.mjs",
]);

export const DEFAULT_LAZY_EXTERNALS = Object.freeze([
  "./gpu.mjs",
  "./island_gfx.mjs",
]);

const REGEX_PREV_KEYWORDS = new Set([
  "return",
  "case",
  "throw",
  "typeof",
  "void",
  "delete",
  "in",
  "instanceof",
  "new",
  "of",
  "yield",
  "await",
  "else",
  "do",
]);

const CONTROL_PAREN_KEYWORDS = new Set(["if", "while", "for", "with"]);

const STMT_START_KEYWORDS = new Set([
  "const",
  "let",
  "var",
  "function",
  "class",
  "export",
  "import",
  "if",
  "for",
  "while",
  "do",
  "switch",
  "try",
  "return",
  "throw",
  "break",
  "continue",
]);

const CONTINUATION_PUNCT = new Set([
  "=", "+", "-", "*", "/", "%", "**", "&", "|", "^", "&&", "||", "??",
  "==", "===", "!=", "!==", "<", "<=", ">", ">=", "<<", ">>", ">>>",
  "?", ":", "=>", ".", "?.", ",",
]);

const MULTI_CHAR_PUNCTS = [
  ">>>=",
  "===", "!==", ">>>", "<<=", ">>=", "**=", "&&=", "||=", "??=", "...",
  "<=", ">=", "==", "!=", "=>", "++", "--", "<<", ">>", "&&", "||", "??",
  "?.", "**", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=",
];

const CSS_IMPORT_RE = /@import\s+(?:url\(\s*(?:"([^"]+)"|'([^']+)'|([^)\s"']+))\s*\)|"([^"]+)"|'([^']+)')\s*;/g;

function isWordStart(ch) {
  if (!ch) return false;
  const c = ch.charCodeAt(0);
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36;
}

function isWordChar(ch) {
  if (!ch) return false;
  const c = ch.charCodeAt(0);
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 95 || c === 36;
}

function isDigit(ch) {
  if (!ch) return false;
  const c = ch.charCodeAt(0);
  return c >= 48 && c <= 57;
}

function ensureContainedFile(realRootDir, candidatePath, label) {
  if (!fs.existsSync(candidatePath)) {
    throw new Error(`${label} not found: ${candidatePath}`);
  }
  const realPath = fs.realpathSync(candidatePath);
  if (realPath !== realRootDir && !realPath.startsWith(realRootDir + path.sep)) {
    throw new Error(`${label} escapes runtimeDir: ${candidatePath}`);
  }
  const stat = fs.statSync(realPath);
  if (!stat.isFile()) {
    throw new Error(`${label} is not a regular file: ${candidatePath}`);
  }
  return realPath;
}

function assertLocalRelativeSpec(spec, label) {
  if (typeof spec !== "string" || spec.trim() === "") {
    throw new Error(`${label} specifier cannot be empty`);
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(spec) || spec.startsWith("//") || spec.startsWith("/")) {
    throw new Error(`${label} must be a local relative path, got: ${spec}`);
  }
  if (!spec.startsWith("./") && !spec.startsWith("../")) {
    throw new Error(`${label} must be a local relative path starting with ./ or ../, got: ${spec}`);
  }
}

/* ========================================================================== *
 * 1. Apollo CSS Bundler & Safe Minifier
 * ========================================================================== */

function stripCssComments(src) {
  let out = "";
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    if (ch === '"' || ch === "'") {
      const quote = ch;
      let j = i + 1;
      while (j < n) {
        if (src[j] === "\\") { j += 2; continue; }
        if (src[j] === quote) { j += 1; break; }
        j += 1;
      }
      out += src.slice(i, j);
      i = j;
      continue;
    }
    if (ch === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      if (end === -1) break;
      out += " ";
      i = end + 2;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/**
 * Safely minifies CSS without breaking descendant combinators (`] [`, `) .`, `* :is`),
 * `calc(...)` / `clamp(...)` operators (`+`, `-`), `rgb(r g b / a)`, `@media (`,
 * `@supports not (`, or string literals.
 */
export function minifyCss(cssText) {
  const noComments = stripCssComments(cssText);
  // Split into alternating non-string and string segments so strings remain verbatim.
  const segments = [];
  let i = 0;
  const n = noComments.length;
  let plainStart = 0;
  while (i < n) {
    const ch = noComments[i];
    if (ch === '"' || ch === "'") {
      if (i > plainStart) segments.push({ isStr: false, text: noComments.slice(plainStart, i) });
      const quote = ch;
      let j = i + 1;
      while (j < n) {
        if (noComments[j] === "\\") { j += 2; continue; }
        if (noComments[j] === quote) { j += 1; break; }
        j += 1;
      }
      segments.push({ isStr: true, text: noComments.slice(i, j) });
      i = j;
      plainStart = i;
      continue;
    }
    i += 1;
  }
  if (plainStart < n) segments.push({ isStr: false, text: noComments.slice(plainStart) });

  let out = "";
  for (const seg of segments) {
    if (seg.isStr) {
      out += seg.text;
      continue;
    }
    let s = seg.text.replace(/[\t\r\n\f ]+/g, " ");
    // Safe punctuation trims (deliberately preserves spaces before `:`, before `(`, after `)`,
    // between `]` and `[`, and around `+` / `-` for calc/clamp/descendant combinators).
    s = s.replace(/ *([{};,>~]) */g, "$1");
    s = s.replace(/: /g, ":");
    s = s.replace(/\( /g, "(");
    s = s.replace(/ \)/g, ")");
    s = s.replace(/;}/g, "}");
    out += s;
  }

  // Handle boundary whitespace between plain segments and string literals (e.g. `content: ""`).
  out = out.trim();
  return out;
}

/**
 * Flatten `apollo.css` and all local `@import` stylesheets in order and minify.
 * Returns `{ css, rawBytes, gzipBytes, sourceCount }`.
 */
export function bundleApolloCss(runtimeDir, { entry = "apollo.css" } = {}) {
  const realRoot = fs.realpathSync(path.resolve(runtimeDir));
  const entryPath = ensureContainedFile(realRoot, path.join(realRoot, entry), "CSS entry");
  const visited = new Set();
  const active = new Set();
  let sourceCount = 0;

  function loadSheet(realFile) {
    if (active.has(realFile)) {
      throw new Error(`circular CSS @import detected: ${realFile}`);
    }
    if (visited.has(realFile)) return "";
    visited.add(realFile);
    active.add(realFile);
    sourceCount += 1;

    const raw = fs.readFileSync(realFile, "utf8");
    const stripped = stripCssComments(raw);
    const dir = path.dirname(realFile);
    const expanded = stripped.replace(CSS_IMPORT_RE, (_, u1, u2, u3, s1, s2) => {
      const spec = u1 ?? u2 ?? u3 ?? s1 ?? s2 ?? "";
      assertLocalRelativeSpec(spec, "CSS @import");
      const target = ensureContainedFile(realRoot, path.resolve(dir, spec), `CSS @import ${spec}`);
      return `\n${loadSheet(target)}\n`;
    });

    active.delete(realFile);
    return expanded;
  }

  const combined = loadSheet(entryPath);
  const css = minifyCss(combined);
  const buf = Buffer.from(css, "utf8");
  const rawBytes = buf.length;
  const gzipBytes = zlib.gzipSync(buf, { level: 9 }).length;
  return { css, rawBytes, gzipBytes, sourceCount };
}

/* ========================================================================== *
 * 2. Zero-Dependency JS Lexical Scanner & Safe Minifier
 * ========================================================================== */

function canStartRegex(prevTok, parenControl) {
  if (!prevTok) return true;
  if (prevTok.type === "template_head" || prevTok.type === "template_mid") return true;
  if (prevTok.type === "ident") return REGEX_PREV_KEYWORDS.has(prevTok.value);
  if (prevTok.type === "punct") {
    const v = prevTok.value;
    if (v === "]" || v === "." || v === "?." || v === "++" || v === "--") return false;
    if (v === ")") return Boolean(parenControl);
    return true;
  }
  return false;
}

function tokenizeJs(src) {
  const tokens = [];
  const n = src.length;
  let i = 0;
  let newlineBefore = false;
  let braceDepth = 0;
  const templateBraceStack = [];
  const parenControlStack = [];
  let lastClosedParenWasControl = false;

  const prevTok = () => (tokens.length > 0 ? tokens[tokens.length - 1] : null);

  function readTemplatePart(startIdx, kindPrefix) {
    // startIdx points at opening `` ` `` or `}` continuing a template literal.
    let j = startIdx + 1;
    while (j < n) {
      const ch = src[j];
      if (ch === "\\") { j += 2; continue; }
      if (ch === "`") {
        const value = src.slice(startIdx, j + 1);
        const type = kindPrefix === "start" ? "template" : "template_tail";
        tokens.push({ type, value, newlineBefore });
        newlineBefore = false;
        return j + 1;
      }
      if (ch === "$" && src[j + 1] === "{") {
        const value = src.slice(startIdx, j + 2);
        const type = kindPrefix === "start" ? "template_head" : "template_mid";
        tokens.push({ type, value, newlineBefore });
        newlineBefore = false;
        templateBraceStack.push(braceDepth);
        braceDepth += 1;
        return j + 2;
      }
      j += 1;
    }
    throw new Error("unterminated template literal");
  }

  while (i < n) {
    const ch = src[i];

    // Whitespace
    if (ch === " " || ch === "\t" || ch === "\f" || ch === "\v" || ch === "\u00a0" || ch === "\ufeff") {
      i += 1;
      continue;
    }
    if (ch === "\n" || ch === "\r") {
      newlineBefore = true;
      i += 1;
      continue;
    }

    // Line comment
    if (ch === "/" && src[i + 1] === "/") {
      i += 2;
      while (i < n && src[i] !== "\n" && src[i] !== "\r") i += 1;
      continue;
    }

    // Hashbang
    if (i === 0 && ch === "#" && src[1] === "!") {
      i += 2;
      while (i < n && src[i] !== "\n" && src[i] !== "\r") i += 1;
      continue;
    }

    // Block comment
    if (ch === "/" && src[i + 1] === "*") {
      const end = src.indexOf("*/", i + 2);
      if (end === -1) throw new Error("unterminated block comment");
      if (src.slice(i + 2, end).includes("\n") || src.slice(i + 2, end).includes("\r")) {
        newlineBefore = true;
      }
      i = end + 2;
      continue;
    }

    // String literal
    if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (j < n) {
        if (src[j] === "\\") { j += 2; continue; }
        if (src[j] === ch) { j += 1; break; }
        j += 1;
      }
      tokens.push({ type: "string", value: src.slice(i, j), newlineBefore });
      newlineBefore = false;
      lastClosedParenWasControl = false;
      i = j;
      continue;
    }

    // Template literal start
    if (ch === "`") {
      lastClosedParenWasControl = false;
      i = readTemplatePart(i, "start");
      continue;
    }

    // Closing brace that resumes an outer template literal
    if (ch === "}" && templateBraceStack.length > 0 && braceDepth - 1 === templateBraceStack[templateBraceStack.length - 1]) {
      templateBraceStack.pop();
      braceDepth -= 1;
      lastClosedParenWasControl = false;
      i = readTemplatePart(i, "cont");
      continue;
    }

    // Regex literal vs division operator
    if (ch === "/" && canStartRegex(prevTok(), lastClosedParenWasControl)) {
      let j = i + 1;
      let inClass = false;
      while (j < n) {
        const c = src[j];
        if (c === "\\") { j += 2; continue; }
        if (c === "[") { inClass = true; j += 1; continue; }
        if (c === "]") { inClass = false; j += 1; continue; }
        if (c === "/" && !inClass) { j += 1; break; }
        if (c === "\n" || c === "\r") throw new Error("unterminated regex literal");
        j += 1;
      }
      while (j < n && isWordStart(src[j])) j += 1;
      tokens.push({ type: "regex", value: src.slice(i, j), newlineBefore });
      newlineBefore = false;
      lastClosedParenWasControl = false;
      i = j;
      continue;
    }

    // Identifier / keyword / private field
    if (isWordStart(ch) || (ch === "#" && isWordStart(src[i + 1]))) {
      let j = i + 1;
      while (j < n && isWordChar(src[j])) j += 1;
      tokens.push({ type: "ident", value: src.slice(i, j), newlineBefore });
      newlineBefore = false;
      lastClosedParenWasControl = false;
      i = j;
      continue;
    }

    // Number literal
    if (isDigit(ch) || (ch === "." && isDigit(src[i + 1]))) {
      let j = i;
      if (ch === "0" && (src[j + 1] === "x" || src[j + 1] === "X" || src[j + 1] === "b" || src[j + 1] === "B" || src[j + 1] === "o" || src[j + 1] === "O")) {
        j += 2;
        while (j < n && /[0-9a-fA-F_]/.test(src[j])) j += 1;
      } else {
        while (j < n && (isDigit(src[j]) || src[j] === "_")) j += 1;
        if (src[j] === ".") {
          j += 1;
          while (j < n && (isDigit(src[j]) || src[j] === "_")) j += 1;
        }
        if (src[j] === "e" || src[j] === "E") {
          j += 1;
          if (src[j] === "+" || src[j] === "-") j += 1;
          while (j < n && (isDigit(src[j]) || src[j] === "_")) j += 1;
        }
      }
      if (src[j] === "n") j += 1;
      tokens.push({ type: "number", value: src.slice(i, j), newlineBefore });
      newlineBefore = false;
      lastClosedParenWasControl = false;
      i = j;
      continue;
    }

    // Punctuation / operators
    let matched = "";
    for (const op of MULTI_CHAR_PUNCTS) {
      if (src.startsWith(op, i)) {
        // Avoid matching `?.` when followed by a digit (ternary `a?.5:1`).
        if (op === "?." && isDigit(src[i + 2])) continue;
        matched = op;
        break;
      }
    }
    if (!matched) matched = ch;

    const prev = prevTok();
    if (matched === "(") {
      const isCtrl = prev?.type === "ident" && CONTROL_PAREN_KEYWORDS.has(prev.value);
      parenControlStack.push(isCtrl);
      lastClosedParenWasControl = false;
    } else if (matched === ")") {
      lastClosedParenWasControl = parenControlStack.pop() ?? false;
    } else {
      lastClosedParenWasControl = false;
    }
    if (matched === "{") braceDepth += 1;
    else if (matched === "}") braceDepth -= 1;

    tokens.push({ type: "punct", value: matched, newlineBefore });
    newlineBefore = false;
    i += matched.length;
  }

  return tokens;
}

function needsSpaceBetween(prev, next) {
  if (!prev || !next) return false;
  if (prev.type === "template_head" || prev.type === "template_mid") return false;
  if (next.type === "template_mid" || next.type === "template_tail") return false;
  const a = prev.value;
  const b = next.value;
  if (!a || !b) return false;
  const last = a[a.length - 1];
  const first = b[0];
  if (isWordChar(last) && isWordChar(first)) return true;
  if (prev.type === "number" && first === "." && !a.includes(".") && !a.includes("e") && !a.includes("E")) return true;
  if (last === "+" && first === "+") return true;
  if (last === "-" && first === "-") return true;
  if (last === "/" && (first === "/" || first === "*")) return true;
  if (last === "<" && b.startsWith("!--")) return true;
  if (prev.type === "ident" && next.type === "regex") return true;
  if (prev.type === "regex" && isWordChar(first)) return true;
  return false;
}

function serializeTokens(tokens) {
  let out = "";
  let prev = null;
  for (const tok of tokens) {
    if (prev) {
      const skipNewline =
        (prev.type === "punct" && (prev.value === ";" || prev.value === "{" || prev.value === ",")) ||
        prev.type === "template_head" ||
        prev.type === "template_mid" ||
        tok.type === "template_mid" ||
        tok.type === "template_tail";
      if (tok.newlineBefore && !skipNewline) {
        out += "\n";
      } else if (needsSpaceBetween(prev, tok)) {
        out += " ";
      }
    }
    out += tok.value;
    prev = tok;
  }
  return out;
}

function parseStringLiteral(raw) {
  const quote = raw[0];
  let out = "";
  for (let i = 1; i < raw.length - 1; i += 1) {
    const ch = raw[i];
    if (ch === "\\" && i + 1 < raw.length - 1) {
      const next = raw[i + 1];
      i += 1;
      if (next === "n") out += "\n";
      else if (next === "r") out += "\r";
      else if (next === "t") out += "\t";
      else if (next === "\\" || next === quote || next === "'" || next === '"') out += next;
      else out += next;
    } else {
      out += ch;
    }
  }
  return out;
}

/* ========================================================================== *
 * 3. ESM Graph Walker & Scoped Module-Factory Bundler
 * ========================================================================== */

function toCanonicalId(realRoot, realFile) {
  const rel = path.relative(realRoot, realFile).split(path.sep).join("/");
  return `./${rel}`;
}

function resolveDep(realRoot, fromRealFile, spec) {
  assertLocalRelativeSpec(spec, "ESM import");
  const candidate = path.resolve(path.dirname(fromRealFile), spec);
  const realTarget = ensureContainedFile(realRoot, candidate, `ESM module ${spec}`);
  const baseName = path.basename(realTarget);
  if (NODE_ONLY_FILES.has(baseName)) {
    throw new Error(`refusing to bundle Node-only module: ${baseName}`);
  }
  return { realFile: realTarget, id: toCanonicalId(realRoot, realTarget) };
}

function parseNamedList(tokens, startIdx) {
  // Expects tokens[startIdx] === "{". Returns { items: [{ local, exported }], nextIdx }.
  let idx = startIdx + 1;
  const items = [];
  while (idx < tokens.length && !(tokens[idx].type === "punct" && tokens[idx].value === "}")) {
    const first = tokens[idx];
    if (first.type !== "ident" && first.type !== "string") {
      throw new Error(`unexpected token in import/export list: ${first.value}`);
    }
    const local = first.type === "string" ? parseStringLiteral(first.value) : first.value;
    let exported = local;
    idx += 1;
    if (idx < tokens.length && tokens[idx].type === "ident" && tokens[idx].value === "as") {
      idx += 1;
      const alias = tokens[idx];
      exported = alias.type === "string" ? parseStringLiteral(alias.value) : alias.value;
      idx += 1;
    }
    items.push({ local, exported });
    if (idx < tokens.length && tokens[idx].type === "punct" && tokens[idx].value === ",") {
      idx += 1;
    }
  }
  if (idx >= tokens.length || tokens[idx].value !== "}") {
    throw new Error("unterminated { ... } import/export specifier list");
  }
  return { items, nextIdx: idx + 1 };
}

function extractPatternNames(tokens, startIdx) {
  // Extracts declared identifier names from an identifier or destructuring pattern.
  const names = [];
  const tok = tokens[startIdx];
  if (!tok) return { names, nextIdx: startIdx };
  if (tok.type === "ident") {
    names.push(tok.value);
    return { names, nextIdx: startIdx + 1 };
  }
  if (tok.type === "punct" && (tok.value === "{" || tok.value === "[")) {
    const open = tok.value;
    const close = open === "{" ? "}" : "]";
    let depth = 1;
    let idx = startIdx + 1;
    while (idx < tokens.length && depth > 0) {
      const t = tokens[idx];
      if (t.type === "punct" && t.value === open) depth += 1;
      else if (t.type === "punct" && t.value === close) { depth -= 1; idx += 1; continue; }
      else if (depth === 1 && t.type === "ident") {
        const next = tokens[idx + 1];
        if (open === "{" && next?.type === "punct" && next.value === ":") {
          // Property key before `:`, actual binding follows `:`.
          idx += 2;
          const nested = extractPatternNames(tokens, idx);
          names.push(...nested.names);
          idx = nested.nextIdx;
          continue;
        }
        names.push(t.value);
      }
      idx += 1;
    }
    return { names, nextIdx: idx };
  }
  return { names, nextIdx: startIdx };
}

function scanExportedVarNames(tokens, declStartIdx) {
  // declStartIdx points right after `const` / `let` / `var`.
  const names = [];
  let idx = declStartIdx;
  while (idx < tokens.length) {
    const res = extractPatternNames(tokens, idx);
    names.push(...res.names);
    idx = res.nextIdx;
    // Skip optional `= initializer` at nested depth 0 until `,` or `;` or ASI end.
    if (idx < tokens.length && tokens[idx].type === "punct" && tokens[idx].value === "=") {
      idx += 1;
      let p = 0, b = 0, c = 0;
      while (idx < tokens.length) {
        const t = tokens[idx];
        if (p === 0 && b === 0 && c === 0) {
          if (t.type === "punct" && (t.value === ";" || t.value === ",")) break;
          if (t.newlineBefore && idx > declStartIdx) {
            const prev = tokens[idx - 1];
            const prevContinues = prev.type === "punct" && CONTINUATION_PUNCT.has(prev.value);
            if (!prevContinues && t.type === "ident" && STMT_START_KEYWORDS.has(t.value)) break;
          }
        }
        if (t.type === "punct") {
          if (t.value === "(") p += 1;
          else if (t.value === ")") p -= 1;
          else if (t.value === "[") b += 1;
          else if (t.value === "]") b -= 1;
          else if (t.value === "{") c += 1;
          else if (t.value === "}") c -= 1;
        } else if (t.type === "template_head") {
          c += 1;
        } else if (t.type === "template_tail") {
          c -= 1;
        }
        idx += 1;
      }
    }
    if (idx < tokens.length && tokens[idx].type === "punct" && tokens[idx].value === ",") {
      idx += 1;
      continue;
    }
    break;
  }
  return names;
}

function transformModule(realRoot, realFile, lazyExternalSet, lazyRewriteMap) {
  const src = fs.readFileSync(realFile, "utf8");
  const tokens = tokenizeJs(src);
  const outTokens = [];
  const deps = [];
  const depSeen = new Set();
  const usedLazyExternals = [];
  const usedLazySeen = new Set();
  const localExports = [];
  const exportedNames = [];
  const exportedSet = new Set();

  const recordDep = (dep) => {
    if (!depSeen.has(dep.id)) {
      depSeen.add(dep.id);
      deps.push(dep);
    }
  };
  const recordLazyExternal = (dep) => {
    if (!usedLazySeen.has(dep.id)) {
      usedLazySeen.add(dep.id);
      usedLazyExternals.push(dep);
    }
  };
  const recordExport = (exported, local = null) => {
    if (!exportedSet.has(exported)) {
      exportedSet.add(exported);
      exportedNames.push(exported);
    }
    if (local !== null) localExports.push({ local, exported });
  };
  const pushSnippet = (code, newlineBefore = false) => {
    const snippetToks = tokenizeJs(code);
    if (snippetToks.length > 0) snippetToks[0].newlineBefore = newlineBefore;
    outTokens.push(...snippetToks);
  };

  let braceDepth = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  let i = 0;

  while (i < tokens.length) {
    const tok = tokens[i];
    const prev = i > 0 ? tokens[i - 1] : null;
    const isPropAccess = prev?.type === "punct" && (prev.value === "." || prev.value === "?.");

    // 1. Dynamic local `import("./foo.mjs")` rewrite (at any depth)
    if (
      tok.type === "ident" &&
      tok.value === "import" &&
      !isPropAccess &&
      tokens[i + 1]?.type === "punct" &&
      tokens[i + 1].value === "(" &&
      tokens[i + 2]?.type === "string" &&
      tokens[i + 3]?.type === "punct" &&
      tokens[i + 3].value === ")"
    ) {
      const spec = parseStringLiteral(tokens[i + 2].value);
      if (spec.startsWith("./") || spec.startsWith("../")) {
        const dep = resolveDep(realRoot, realFile, spec);
        if (lazyExternalSet.has(dep.id)) {
          recordLazyExternal(dep);
          const rewritten = lazyRewriteMap?.get(dep.id);
          if (rewritten) {
            pushSnippet(`import(${JSON.stringify(rewritten)})`, tok.newlineBefore);
            i += 4;
            continue;
          }
        } else {
          recordDep(dep);
          pushSnippet(`Promise.resolve(__sr(${JSON.stringify(dep.id)}))`, tok.newlineBefore);
          i += 4;
          continue;
        }
      }
    }

    const atTopLevel = braceDepth === 0 && parenDepth === 0 && bracketDepth === 0 && !isPropAccess;

    // 2. Top-level static `import` statements
    if (
      atTopLevel &&
      tok.type === "ident" &&
      tok.value === "import" &&
      tokens[i + 1]?.value !== "(" &&
      tokens[i + 1]?.value !== "."
    ) {
      let idx = i + 1;
      // Side-effect import: `import "./foo.mjs";`
      if (tokens[idx]?.type === "string") {
        const spec = parseStringLiteral(tokens[idx].value);
        const dep = resolveDep(realRoot, realFile, spec);
        recordDep(dep);
        idx += 1;
        if (tokens[idx]?.type === "punct" && tokens[idx].value === ";") idx += 1;
        pushSnippet(`__sr(${JSON.stringify(dep.id)});`, tok.newlineBefore);
        i = idx;
        continue;
      }

      let defaultName = null;
      let nsName = null;
      let namedItems = null;

      if (tokens[idx]?.type === "ident") {
        defaultName = tokens[idx].value;
        idx += 1;
        if (tokens[idx]?.type === "punct" && tokens[idx].value === ",") idx += 1;
      }
      if (tokens[idx]?.type === "punct" && tokens[idx].value === "*") {
        idx += 1;
        if (tokens[idx]?.type !== "ident" || tokens[idx].value !== "as") {
          throw new Error(`expected \`as\` in namespace import in ${realFile}`);
        }
        idx += 1;
        nsName = tokens[idx].value;
        idx += 1;
      } else if (tokens[idx]?.type === "punct" && tokens[idx].value === "{") {
        const parsed = parseNamedList(tokens, idx);
        namedItems = parsed.items;
        idx = parsed.nextIdx;
      }

      if (tokens[idx]?.type !== "ident" || tokens[idx].value !== "from" || tokens[idx + 1]?.type !== "string") {
        throw new Error(`malformed import statement in ${realFile}`);
      }
      const spec = parseStringLiteral(tokens[idx + 1].value);
      const dep = resolveDep(realRoot, realFile, spec);
      recordDep(dep);
      idx += 2;
      if (tokens[idx]?.type === "punct" && tokens[idx].value === ";") idx += 1;

      const reqExpr = `__sr(${JSON.stringify(dep.id)})`;
      const parts = [];
      if (nsName && !defaultName) {
        parts.push(`const ${nsName}=${reqExpr};`);
      } else if (namedItems && !defaultName) {
        const destruct = namedItems.map(({ local, exported }) => (local === exported ? local : `${local}:${exported}`)).join(",");
        parts.push(`const {${destruct}}=${reqExpr};`);
      } else if (defaultName && !nsName && !namedItems) {
        parts.push(`const ${defaultName}=${reqExpr}.default;`);
      } else {
        const bindings = [];
        if (defaultName) bindings.push(`default:${defaultName}`);
        if (namedItems) {
          for (const { local, exported } of namedItems) {
            bindings.push(local === exported ? local : `${local}:${exported}`);
          }
        }
        if (nsName) {
          parts.push(`const ${nsName}=${reqExpr};`);
          if (defaultName) parts.push(`const ${defaultName}=${nsName}.default;`);
        } else {
          parts.push(`const {${bindings.join(",")}}=${reqExpr};`);
        }
      }
      pushSnippet(parts.join(""), tok.newlineBefore);
      i = idx;
      continue;
    }

    // 3. Top-level `export` statements
    if (atTopLevel && tok.type === "ident" && tok.value === "export") {
      const next = tokens[i + 1];

      // 3a. `export * from "./dep.mjs";`
      if (next?.type === "punct" && next.value === "*") {
        let idx = i + 2;
        if (tokens[idx]?.type !== "ident" || tokens[idx].value !== "from" || tokens[idx + 1]?.type !== "string") {
          throw new Error(`malformed \`export *\` in ${realFile}`);
        }
        const spec = parseStringLiteral(tokens[idx + 1].value);
        const dep = resolveDep(realRoot, realFile, spec);
        recordDep(dep);
        idx += 2;
        if (tokens[idx]?.type === "punct" && tokens[idx].value === ";") idx += 1;
        pushSnippet(`Object.assign(__se,__sr(${JSON.stringify(dep.id)}));`, tok.newlineBefore);
        i = idx;
        continue;
      }

      // 3b. `export { ... } [from "./dep.mjs"];`
      if (next?.type === "punct" && next.value === "{") {
        const parsed = parseNamedList(tokens, i + 1);
        let idx = parsed.nextIdx;
        if (tokens[idx]?.type === "ident" && tokens[idx].value === "from" && tokens[idx + 1]?.type === "string") {
          const spec = parseStringLiteral(tokens[idx + 1].value);
          const dep = resolveDep(realRoot, realFile, spec);
          recordDep(dep);
          idx += 2;
          if (tokens[idx]?.type === "punct" && tokens[idx].value === ";") idx += 1;
          const assigns = parsed.items.map(({ local, exported }) => {
            recordExport(exported);
            return `__se.${exported}=__st.${local};`;
          });
          pushSnippet(`{const __st=__sr(${JSON.stringify(dep.id)});${assigns.join("")}}`, tok.newlineBefore);
          i = idx;
          continue;
        }
        if (tokens[idx]?.type === "punct" && tokens[idx].value === ";") idx += 1;
        for (const { local, exported } of parsed.items) {
          recordExport(exported, local);
        }
        i = idx;
        continue;
      }

      // 3c. `export async function name` / `export function name` / `export class name`
      if (
        next?.type === "ident" &&
        (next.value === "function" || next.value === "class" ||
          (next.value === "async" && tokens[i + 2]?.type === "ident" && tokens[i + 2].value === "function"))
      ) {
        let nameIdx = next.value === "async" ? i + 3 : i + 2;
        if (tokens[nameIdx]?.type === "punct" && tokens[nameIdx].value === "*") nameIdx += 1;
        const declName = tokens[nameIdx]?.value;
        if (declName) recordExport(declName, declName);
        if (tok.newlineBefore && tokens[i + 1]) tokens[i + 1].newlineBefore = true;
        i += 1;
        continue;
      }

      // 3d. `export const|let|var ...`
      if (next?.type === "ident" && (next.value === "const" || next.value === "let" || next.value === "var")) {
        const names = scanExportedVarNames(tokens, i + 2);
        for (const name of names) recordExport(name, name);
        if (tok.newlineBefore && tokens[i + 1]) tokens[i + 1].newlineBefore = true;
        i += 1;
        continue;
      }

      // 3e. `export default ...`
      if (next?.type === "ident" && next.value === "default") {
        recordExport("default");
        pushSnippet("__se.default=", tok.newlineBefore);
        i += 2;
        continue;
      }
    }

    // Regular token — update nesting depth and emit.
    if (tok.type === "punct") {
      if (tok.value === "{") braceDepth += 1;
      else if (tok.value === "}") braceDepth -= 1;
      else if (tok.value === "(") parenDepth += 1;
      else if (tok.value === ")") parenDepth -= 1;
      else if (tok.value === "[") bracketDepth += 1;
      else if (tok.value === "]") bracketDepth -= 1;
    } else if (tok.type === "template_head") {
      braceDepth += 1;
    } else if (tok.type === "template_tail") {
      braceDepth -= 1;
    }

    outTokens.push(tok);
    i += 1;
  }

  let body = serializeTokens(outTokens);
  if (localExports.length > 0) {
    const tail = localExports.map(({ local, exported }) => `__se.${exported}=${local};`).join("");
    body += (body.length > 0 && !body.endsWith("\n") && !body.endsWith(";") ? "\n" : "") + tail;
  }

  return { deps, usedLazyExternals, body, exportedNames };
}

function normalizeCanonicalSpec(spec) {
  if (typeof spec !== "string" || spec.trim() === "") {
    throw new Error(`lazy external specifier cannot be empty`);
  }
  return spec.startsWith("./") ? spec : `./${spec.replace(/^\/+/, "")}`;
}

function defaultMinChunkName(canonicalId) {
  const rel = canonicalId.startsWith("./") ? canonicalId.slice(2) : canonicalId;
  if (rel.endsWith(".min.mjs")) return rel;
  if (rel.endsWith(".mjs")) return `${rel.slice(0, -4)}.min.mjs`;
  if (rel.endsWith(".js")) return `${rel.slice(0, -3)}.min.js`;
  return `${rel}.min.mjs`;
}

/**
 * Walk the local ESM graph starting from `app.mjs`, scope every module inside a
 * collision-free module-factory registry, minify comments/whitespace safely, and
 * re-export the entry module's top-level ESM bindings.
 *
 * Returns `{ js, rawBytes, gzipBytes, moduleCount, lazyExternals }`.
 */
export function bundleRuntimeJs(
  runtimeDir,
  { entry = "app.mjs", lazyExternals = DEFAULT_LAZY_EXTERNALS, lazyRewrites = null } = {},
) {
  const realRoot = fs.realpathSync(path.resolve(runtimeDir));
  const entryRealFile = ensureContainedFile(realRoot, path.join(realRoot, entry), "JS entry");
  const entryId = toCanonicalId(realRoot, entryRealFile);
  const lazyExternalSet = new Set(Array.from(lazyExternals, normalizeCanonicalSpec));
  const lazyRewriteMap = new Map();
  if (lazyRewrites instanceof Map) {
    for (const [k, v] of lazyRewrites.entries()) {
      const id = normalizeCanonicalSpec(k);
      lazyExternalSet.add(id);
      lazyRewriteMap.set(id, String(v));
    }
  } else if (lazyRewrites && typeof lazyRewrites === "object") {
    for (const [k, v] of Object.entries(lazyRewrites)) {
      const id = normalizeCanonicalSpec(k);
      lazyExternalSet.add(id);
      lazyRewriteMap.set(id, String(v));
    }
  }

  const visited = new Set();
  const ordered = [];
  const referencedLazy = new Set();
  let entryExports = [];

  function visit(realFile, id) {
    if (visited.has(id)) return;
    visited.add(id);
    const mod = transformModule(realRoot, realFile, lazyExternalSet, lazyRewriteMap);
    for (const lazyDep of mod.usedLazyExternals) {
      referencedLazy.add(lazyDep.id);
    }
    for (const dep of mod.deps) {
      visit(dep.realFile, dep.id);
    }
    ordered.push({ id, body: mod.body });
    if (id === entryId) entryExports = mod.exportedNames;
  }

  visit(entryRealFile, entryId);

  const lines = [
    "const __sm=Object.create(null),__sc=Object.create(null),__sr=(i)=>{if(__sc[i])return __sc[i];const e=Object.create(null);__sc[i]=e;__sm[i](e,__sr);return e;};",
  ];
  for (const mod of ordered) {
    lines.push(`__sm[${JSON.stringify(mod.id)}]=(__se,__sr)=>{${mod.body}\n};`);
  }
  lines.push(`const __sentry=__sr(${JSON.stringify(entryId)});`);
  const namedExports = entryExports.filter((name) => name !== "default");
  if (namedExports.length > 0) {
    lines.push(`export const {${namedExports.join(",")}}=__sentry;`);
  }
  if (entryExports.includes("default")) {
    lines.push("export default __sentry.default;");
  }

  const js = `${lines.join("\n")}\n`;
  const buf = Buffer.from(js, "utf8");
  const rawBytes = buf.length;
  const gzipBytes = zlib.gzipSync(buf, { level: 9 }).length;
  return {
    js,
    rawBytes,
    gzipBytes,
    moduleCount: ordered.length,
    lazyExternals: Array.from(referencedLazy).sort(),
  };
}

/**
 * Bundle the main runtime ESM entrypoint together with self-contained minified
 * lazy island chunks (e.g. `gpu.min.mjs`, `island_gfx.min.mjs`) and rewrite
 * dynamic `import(...)` specifiers inside the main bundle to point at the
 * emitted lazy chunk filenames.
 *
 * Optional `filenameFor(logicalName, code)` lets callers fingerprint lazy chunk
 * filenames before rewriting imports inside the main bundle so content hashes
 * cascade deterministically.
 */
export function bundleRuntimeWithLazyChunks(
  runtimeDir,
  { entry = "app.mjs", lazyExternals = DEFAULT_LAZY_EXTERNALS, filenameFor = null } = {},
) {
  const realRoot = fs.realpathSync(path.resolve(runtimeDir));
  const normalizedExternals = Array.from(new Set(Array.from(lazyExternals, normalizeCanonicalSpec))).sort();
  const builtChunks = new Map();
  const lazyRewrites = new Map();

  for (const canonicalId of normalizedExternals) {
    const relEntry = canonicalId.slice(2);
    const candidate = path.resolve(realRoot, relEntry);
    if (!fs.existsSync(candidate)) continue;
    ensureContainedFile(realRoot, candidate, `lazy chunk ${canonicalId}`);
    const chunkBundle = bundleRuntimeJs(realRoot, { entry: relEntry, lazyExternals: [] });
    const logicalName = defaultMinChunkName(canonicalId);
    const fileName = typeof filenameFor === "function"
      ? filenameFor(logicalName, chunkBundle.js)
      : logicalName;
    builtChunks.set(canonicalId, {
      id: canonicalId,
      logicalName,
      fileName,
      js: chunkBundle.js,
      rawBytes: chunkBundle.rawBytes,
      gzipBytes: chunkBundle.gzipBytes,
      moduleCount: chunkBundle.moduleCount,
    });
    lazyRewrites.set(canonicalId, `./${fileName}`);
  }

  const main = bundleRuntimeJs(realRoot, {
    entry,
    lazyExternals: normalizedExternals,
    lazyRewrites,
  });

  const chunks = [];
  for (const usedId of main.lazyExternals) {
    const chunk = builtChunks.get(usedId);
    if (chunk) chunks.push(chunk);
  }
  chunks.sort((a, b) => a.fileName.localeCompare(b.fileName));
  return { main, chunks };
}
