// Tiny in-memory DOM shim for spur-ui-web tests (zero npm deps).
export class FakeNode {
  constructor(doc) {
    this.ownerDocument = doc;
    this.parentNode = null;
    this.childNodes = [];
    this.listeners = [];
  }
  get firstChild() { return this.childNodes[0] ?? null; }
  get children() { return this.childNodes.filter((c) => c instanceof FakeEl); }
  get lastChild() { return this.childNodes.at(-1) ?? null; }
  appendChild(c) { return this.insertBefore(c, null); }
  insertBefore(c, ref) {
    if (c.parentNode) c.parentNode.removeChild(c);
    const i = ref === null ? this.childNodes.length : this.childNodes.indexOf(ref);
    if (i < 0) throw new Error("insertBefore: ref is not a child");
    this.childNodes.splice(i, 0, c);
    c.parentNode = this;
    return c;
  }
  removeChild(c) {
    const i = this.childNodes.indexOf(c);
    if (i < 0) throw new Error("removeChild: not a child");
    this.childNodes.splice(i, 1);
    c.parentNode = null;
    return c;
  }
  replaceChild(n, old) { this.insertBefore(n, old); return this.removeChild(old); }
  addEventListener(type, fn, opt) { this.listeners.push({ type, fn, capture: opt === true || opt?.capture === true }); }
  removeEventListener(type, fn, opt) {
    const capture = opt === true || opt?.capture === true;
    this.listeners = this.listeners.filter((l) => !(l.type === type && l.fn === fn && l.capture === capture));
  }
  contains(node) {
    for (let n = node; n != null; n = n.parentNode) if (n === this) return true;
    return false;
  }
  querySelectorAll(selector) {
    const parts = String(selector).split(",").map((s) => s.trim()).filter(Boolean);
    const out = [];
    const walk = (node) => {
      for (const child of node.childNodes) {
        if (child instanceof FakeEl && parts.some((p) => matchesCompound(child, p))) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
}

function matchesCompound(el, sel) {
  let rest = sel.trim();
  if (!rest) return false;
  const tagMatch = rest.match(/^[a-zA-Z][a-zA-Z0-9-]*/);
  if (tagMatch) {
    if (el.tagName !== tagMatch[0].toUpperCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }
  while (rest.length > 0) {
    if (rest.startsWith("[")) {
      const end = rest.indexOf("]");
      if (end < 0) return false;
      const expr = rest.slice(1, end).trim();
      const eq = expr.indexOf("=");
      if (eq < 0) {
        if (!el.hasAttribute(expr) && !(expr === "disabled" && el.disabled === true)) return false;
      } else {
        const name = expr.slice(0, eq).trim();
        let val = expr.slice(eq + 1).trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
          val = val.slice(1, -1);
        }
        if (el.getAttribute(name) !== val) return false;
      }
      rest = rest.slice(end + 1);
    } else if (rest.startsWith("#")) {
      const m = rest.match(/^#([A-Za-z0-9_:-]+)/);
      if (!m || el.getAttribute("id") !== m[1]) return false;
      rest = rest.slice(m[0].length);
    } else if (rest.startsWith(".")) {
      const m = rest.match(/^\.([A-Za-z0-9_-]+)/);
      if (!m || !el.className.split(/\s+/).includes(m[1])) return false;
      rest = rest.slice(m[0].length);
    } else if (rest.startsWith(":not(")) {
      const end = rest.indexOf(")");
      if (end < 0) return false;
      if (matchesCompound(el, rest.slice(5, end))) return false;
      rest = rest.slice(end + 1);
    } else {
      return false;
    }
  }
  return true;
}

export class FakeText extends FakeNode {
  constructor(doc, data) {
    super(doc);
    this.nodeType = 3;
    this._text = String(data);
  }
  get textContent() { return this._text; }
  set textContent(v) { this._text = String(v); }
}

export class FakeEl extends FakeNode {
  constructor(doc, tag, ns = null) {
    super(doc);
    this.tagName = tag.toUpperCase();
    this.namespaceURI = ns;
    this.attrs = new Map();
    this.className = "";
    this.checked = false;
    this.disabled = false;
    this._text = "";
    this._value = "";
    this.textWrites = 0;
    this.valueWrites = 0;
    this.selectionStart = 0;
    const classes = new Set();
    this.classList = { add: (c) => classes.add(c), contains: (c) => classes.has(c) };
    const styleProps = new Map();
    this.style = {
      setProperty: (k, v) => { styleProps.set(String(k), String(v)); },
      getPropertyValue: (k) => styleProps.get(String(k)) ?? "",
      removeProperty: (k) => { const prev = styleProps.get(String(k)) ?? ""; styleProps.delete(String(k)); return prev; },
      _props: styleProps,
    };
  }
  setAttribute(n, v) {
    this.attrs.set(n, String(v));
    if (n === "class") this.className = String(v);
  }
  getAttribute(n) { return this.attrs.has(n) ? this.attrs.get(n) : null; }
  hasAttribute(n) { return this.attrs.has(n); }
  removeAttribute(n) {
    this.attrs.delete(n);
    if (n === "class") this.className = "";
  }
  get value() { return this._value; }
  set value(v) { this._value = String(v); this.valueWrites += 1; this.selectionStart = this._value.length; }
  get textContent() { return this.childNodes.length ? this.childNodes.map((c) => c.textContent).join("") : this._text; }
  set textContent(v) {
    for (const c of this.childNodes) c.parentNode = null;
    this.childNodes = [];
    this._text = String(v);
    this.textWrites += 1;
  }
  get innerHTML() { throw new Error("innerHTML must never be used"); }
  set innerHTML(_v) { throw new Error("innerHTML must never be used"); }
  focus() { this.ownerDocument.activeElement = this; }
}

export class FakeDoc extends FakeNode {
  constructor() {
    super(null);
    this.ownerDocument = this;
    this.activeElement = null;
    this.documentElement = this.appendChild(this.createElement("html"));
    this.head = this.documentElement.appendChild(this.createElement("head"));
    this.body = this.documentElement.appendChild(this.createElement("body"));
  }
  createElement(tag) { return new FakeEl(this, tag); }
  createElementNS(ns, tag) { return new FakeEl(this, tag, ns); }
  createTextNode(text) { return new FakeText(this, text); }
  getElementById(id) {
    const target = String(id);
    const walk = (node) => {
      for (const child of node.childNodes) {
        if (child instanceof FakeEl && child.getAttribute("id") === target) return child;
        const found = walk(child);
        if (found !== null) return found;
      }
      return null;
    };
    return walk(this);
  }
}

export function fire(target, type, init = {}) {
  const ev = { type, target, bubbles: true, defaultPrevented: false, button: 0, ...init };
  ev.preventDefault = () => { ev.defaultPrevented = true; };
  const path = [];
  for (let n = target; n; n = n.parentNode) path.push(n);
  const call = (n, capture) => {
    for (const l of [...n.listeners]) if (l.type === type && l.capture === capture) l.fn(ev);
  };
  for (const n of [...path].reverse()) call(n, true);
  for (const n of path) {
    if (n !== target && !ev.bubbles) break;
    call(n, false);
  }
  return ev;
}

export function mount() {
  const doc = new FakeDoc();
  const root = doc.body.appendChild(doc.createElement("div"));
  return { doc, root };
}

export const tags = (el) => el.childNodes.map((c) => c.tagName.toLowerCase());
