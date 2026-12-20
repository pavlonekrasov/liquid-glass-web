// Spec-faithful light-DOM custom-element environment for Node unit tests of `./elements`.
// Implements what custom elements and the L2 controllers touch: `customElements` (define, get,
// upgrade, whenDefined), `HTMLElement` subclassing, `connectedCallback` / `disconnectedCallback` /
// `attributeChangedCallback`, text + element `childNodes`, `outerHTML`, `MutationObserver`
// (`childList` and `attributes`), `CustomEvent` bubbling, and the same resource counters used by
// `fake-dom.mjs` so G-F3 lifecycle checks run at unit level too.

const SVG_NS = "http://www.w3.org/2000/svg";
const HTML_NS = "http://www.w3.org/1999/xhtml";

const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

function escapeHtml(text) {
  return String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeAttr(text) {
  return String(text).replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

function camelToKebab(prop) {
  return prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
}

class MockStyle {
  #props = new Map();
  #owner;

  constructor(owner) {
    this.#owner = owner;
  }

  get length() {
    return this.#props.size;
  }

  item(index) {
    return [...this.#props.keys()][index] ?? "";
  }

  setProperty(name, value) {
    const k = String(name);
    if (value === "" || value === null || value === undefined) {
      this.#props.delete(k);
    } else {
      this.#props.set(k, String(value));
    }
    this.#syncAttr();
  }

  removeProperty(name) {
    const k = String(name);
    const old = this.#props.get(k) ?? "";
    this.#props.delete(k);
    this.#syncAttr();
    return old;
  }

  getPropertyValue(name) {
    return this.#props.get(String(name)) ?? "";
  }

  getPropertyPriority() {
    return "";
  }

  get cssText() {
    return [...this.#props.entries()].map(([k, v]) => `${k}: ${v};`).join(" ");
  }

  set cssText(raw) {
    this.#props.clear();
    for (const part of String(raw ?? "").split(";")) {
      const idx = part.indexOf(":");
      if (idx < 0) continue;
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      if (k && v) this.#props.set(k, v);
    }
    this.#syncAttr();
  }

  _loadFromAttribute(raw) {
    this.#props.clear();
    for (const part of String(raw ?? "").split(";")) {
      const idx = part.indexOf(":");
      if (idx < 0) continue;
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      if (k && v) this.#props.set(k, v);
    }
  }

  #syncAttr() {
    const text = this.cssText;
    this.#owner._setStyleAttrFromStyle(text);
  }
}

function wrapStyle(style) {
  return new Proxy(style, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && /^\d+$/.test(prop)) {
        return target.item(Number(prop));
      }
      if (prop in target) {
        const val = Reflect.get(target, prop, target);
        return typeof val === "function" ? val.bind(target) : val;
      }
      if (typeof prop === "string") {
        return target.getPropertyValue(camelToKebab(prop));
      }
      return Reflect.get(target, prop, receiver);
    },
    set(target, prop, value) {
      if (prop === "cssText") {
        target.cssText = value;
        return true;
      }
      if (typeof prop === "string") {
        target.setProperty(camelToKebab(prop), value);
        return true;
      }
      return false;
    },
  });
}

class MockEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.bubbles = Boolean(init.bubbles);
    this.cancelable = Boolean(init.cancelable);
    this.composed = Boolean(init.composed);
    this.defaultPrevented = false;
    this.target = null;
    this.currentTarget = null;
    this._stopped = false;
    Object.assign(this, init);
  }

  preventDefault() {
    if (this.cancelable) this.defaultPrevented = true;
  }

  stopPropagation() {
    this._stopped = true;
  }
}

class MockCustomEvent extends MockEvent {
  constructor(type, init = {}) {
    super(type, init);
    this.detail = init.detail ?? null;
  }
}

class MockNode {
  constructor(nodeType) {
    this.nodeType = nodeType;
    this.parentNode = null;
  }

  get parentElement() {
    return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null;
  }

  get isConnected() {
    if (this._isDocumentRoot) return true;
    for (let n = this.parentNode; n; n = n.parentNode) {
      if (n._isDocumentRoot) return true;
    }
    return false;
  }

  get nextSibling() {
    if (!this.parentNode) return null;
    const siblings = this.parentNode.childNodes;
    const idx = siblings.indexOf(this);
    return idx >= 0 && idx + 1 < siblings.length ? siblings[idx + 1] : null;
  }

  remove() {
    if (!this.parentNode) return;
    this.parentNode.removeChild(this);
  }
}

class MockText extends MockNode {
  constructor(data = "") {
    super(3);
    this.data = String(data);
  }

  get textContent() {
    return this.data;
  }

  set textContent(v) {
    this.data = String(v ?? "");
  }
}

function noopContext(canvas) {
  const target = {
    canvas,
    getImageData: (_x, _y, w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h * 4)), width: w, height: h }),
    createImageData: (w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h * 4)), width: w, height: h }),
    measureText: () => ({ width: 0 }),
  };
  return new Proxy(target, {
    get(t, prop) {
      if (prop in t) return t[prop];
      return () => undefined;
    },
    set(t, prop, value) {
      t[prop] = value;
      return true;
    },
  });
}

function selectorMatches(el, sel) {
  const s = sel.trim();
  if (s === "*") return true;
  if (s.startsWith(":scope > ")) {
    // Handled at querySelector level.
    return selectorMatches(el, s.slice(":scope > ".length));
  }
  if (s.includes(",")) return s.split(",").some((part) => selectorMatches(el, part));
  // Simple compound selector: optional tag, optional .class*, optional [attr] or [attr="val"]
  let rest = s;
  const tagM = /^([a-zA-Z][a-zA-Z0-9-]*)/.exec(rest);
  if (tagM) {
    if (el.localName.toLowerCase() !== tagM[1].toLowerCase()) return false;
    rest = rest.slice(tagM[0].length);
  }
  const classRe = /\.([a-zA-Z0-9_-]+)/g;
  let cm;
  while ((cm = classRe.exec(rest)) !== null) {
    if (!el.classList.contains(cm[1])) return false;
  }
  const attrRe = /\[([^\s=\]]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]+)))?\]/g;
  let am;
  while ((am = attrRe.exec(rest)) !== null) {
    const name = am[1];
    const expected = am[2] ?? am[3] ?? am[4];
    if (!el.hasAttribute(name)) return false;
    if (expected !== undefined && el.getAttribute(name) !== expected) return false;
  }
  return true;
}

/** Installs a custom-element-capable counted DOM on `globalThis`. */
export function installElementsDom({
  userAgent = "Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
  chromium = true,
  dpr = 2,
} = {}) {
  const counts = { glContexts: 0, canvases: 0 };
  const resizeObservers = new Set();
  const mutationObservers = new Set();
  const rafs = new Map();
  let nextRaf = 1;
  const timeouts = new Map();
  let nextTimeout = 1;
  const listeners = { window: new Map(), document: new Map() };
  const media = new Map();
  const mediaMatches = new Map();

  let pendingMutationRecords = [];
  let mutationFlushScheduled = false;

  function notifyMutation(target, record) {
    const matched = [];
    for (const mo of mutationObservers) {
      for (const [obsTarget, opts] of mo._observed) {
        const direct = obsTarget === target;
        const descendant = opts.subtree && isDescendant(obsTarget, target);
        if (!direct && !descendant) continue;
        if (record.type === "childList" && opts.childList) {
          matched.push({ mo, record });
        } else if (record.type === "attributes" && opts.attributes) {
          if (!opts.attributeFilter || opts.attributeFilter.includes(record.attributeName)) {
            matched.push({ mo, record });
          }
        }
      }
    }
    if (matched.length === 0) return;
    pendingMutationRecords.push(...matched);
    if (!mutationFlushScheduled) {
      mutationFlushScheduled = true;
      queueMicrotask(flushMutations);
    }
  }

  function flushMutations() {
    mutationFlushScheduled = false;
    const batch = pendingMutationRecords;
    pendingMutationRecords = [];
    const byObserver = new Map();
    for (const { mo, record } of batch) {
      if (!byObserver.has(mo)) byObserver.set(mo, []);
      byObserver.get(mo).push(record);
    }
    for (const [mo, recs] of byObserver) {
      if (mo._observed.size > 0) mo.callback(recs, mo);
    }
  }

  function isDescendant(ancestor, node) {
    for (let p = node.parentNode; p; p = p.parentNode) {
      if (p === ancestor) return true;
    }
    return false;
  }

  function walkSubtree(node, fn) {
    fn(node);
    if (node.childNodes) {
      for (const child of [...node.childNodes]) {
        walkSubtree(child, fn);
      }
    }
  }

  function notifyConnected(node) {
    walkSubtree(node, (n) => {
      if (n.nodeType === 1 && n._upgraded && typeof n.connectedCallback === "function") {
        n.connectedCallback();
      }
    });
  }

  function notifyDisconnected(node) {
    walkSubtree(node, (n) => {
      if (n.nodeType === 1 && n._upgraded && typeof n.disconnectedCallback === "function") {
        n.disconnectedCallback();
      }
    });
  }

  // Track which tag is currently being constructed via `new Ctor()` or upgraded (HTML spec § 4.13.4).
  let constructingTag = null;
  const upgradeStack = [];
  const ctorToTag = new WeakMap();

  class MockElement extends MockNode {
    constructor(tagName, namespaceURI = HTML_NS) {
      super(1);
      if (upgradeStack.length > 0) {
        const existing = upgradeStack.pop();
        Object.setPrototypeOf(existing, new.target.prototype);
        return existing;
      }
      const resolvedTag = tagName ?? constructingTag ?? ctorToTag.get(new.target) ?? "div";
      this.localName = resolvedTag.toLowerCase();
      this.tagName = namespaceURI === SVG_NS ? resolvedTag : resolvedTag.toUpperCase();
      this.namespaceURI = namespaceURI;
      this._attrs = new Map();
      this._rawStyle = new MockStyle(this);
      this.style = wrapStyle(this._rawStyle);
      this.childNodes = [];
      this._listeners = new Map();
      this.box = { x: 0, y: 0, width: 0, height: 0, radius: 0 };
      this._isDocumentRoot = false;
      this._upgraded = ctorToTag.has(new.target);
    }

    get children() {
      return this.childNodes.filter((n) => n.nodeType === 1);
    }

    get firstChild() {
      return this.childNodes[0] ?? null;
    }

    get firstElementChild() {
      return this.childNodes.find((n) => n.nodeType === 1) ?? null;
    }

    get lastElementChild() {
      for (let i = this.childNodes.length - 1; i >= 0; i--) {
        if (this.childNodes[i].nodeType === 1) return this.childNodes[i];
      }
      return null;
    }

    get id() {
      return this.getAttribute("id") ?? "";
    }

    set id(v) {
      this.setAttribute("id", String(v));
    }

    get className() {
      return this.getAttribute("class") ?? "";
    }

    set className(v) {
      if (v === "" || v === null || v === undefined) this.removeAttribute("class");
      else this.setAttribute("class", String(v));
    }

    get hidden() {
      return this.hasAttribute("hidden");
    }

    set hidden(v) {
      if (v) this.setAttribute("hidden", "");
      else this.removeAttribute("hidden");
    }

    get classList() {
      const list = () => this.className.split(/\s+/).filter(Boolean);
      return {
        contains: (c) => list().includes(c),
        add: (...cs) => {
          this.className = [...new Set([...list(), ...cs])].join(" ");
        },
        remove: (...cs) => {
          this.className = list()
            .filter((c) => !cs.includes(c))
            .join(" ");
        },
        toggle: (c, force) => {
          const has = list().includes(c);
          const next = force === undefined ? !has : Boolean(force);
          if (next) this.classList.add(c);
          else this.classList.remove(c);
          return next;
        },
      };
    }

    get textContent() {
      return this.childNodes.map((n) => n.textContent).join("");
    }

    set textContent(v) {
      for (const child of [...this.childNodes]) this.removeChild(child);
      const s = String(v ?? "");
      if (s.length > 0) this.appendChild(new MockText(s));
    }

    get innerHTML() {
      return this.childNodes
        .map((n) => (n.nodeType === 3 ? escapeHtml(n.data) : n.outerHTML))
        .join("");
    }

    get outerHTML() {
      const tag = this.namespaceURI === SVG_NS ? this.tagName : this.localName;
      const attrs = [...this._attrs.entries()]
        .map(([k, v]) => ` ${k}="${escapeAttr(v)}"`)
        .join("");
      if (this.namespaceURI === HTML_NS && VOID_TAGS.has(tag)) {
        return `<${tag}${attrs}>`;
      }
      return `<${tag}${attrs}>${this.innerHTML}</${tag}>`;
    }

    _setStyleAttrFromStyle(cssText) {
      const old = this._attrs.has("style") ? this._attrs.get("style") : null;
      if (!cssText) {
        if (old !== null) {
          this._attrs.delete("style");
          this._notifyAttr("style", old, null);
        }
      } else if (old !== cssText) {
        this._attrs.set("style", cssText);
        this._notifyAttr("style", old, cssText);
      }
    }

    _notifyAttr(name, oldVal, newVal) {
      notifyMutation(this, { type: "attributes", target: this, attributeName: name, oldValue: oldVal });
      if (this._upgraded && typeof this.attributeChangedCallback === "function") {
        const obs = this.constructor.observedAttributes;
        if (Array.isArray(obs) && obs.includes(name)) {
          this.attributeChangedCallback(name, oldVal, newVal);
        }
      }
    }

    setAttribute(name, value) {
      const k = String(name);
      const next = String(value);
      const old = this._attrs.has(k) ? this._attrs.get(k) : null;
      this._attrs.set(k, next);
      if (k === "style") this._rawStyle._loadFromAttribute(next);
      if (old !== next) this._notifyAttr(k, old, next);
    }

    getAttribute(name) {
      const k = String(name);
      return this._attrs.has(k) ? this._attrs.get(k) : null;
    }

    hasAttribute(name) {
      return this._attrs.has(String(name));
    }

    removeAttribute(name) {
      const k = String(name);
      if (!this._attrs.has(k)) return;
      const old = this._attrs.get(k);
      this._attrs.delete(k);
      if (k === "style") this._rawStyle._loadFromAttribute("");
      this._notifyAttr(k, old, null);
    }

    insertBefore(rawNode, refNode) {
      const node = typeof rawNode === "string" ? new MockText(rawNode) : rawNode;
      if (node.parentNode) node.parentNode.removeChild(node);
      const wasConnected = this.isConnected;
      node.parentNode = this;
      if (refNode && this.childNodes.includes(refNode)) {
        this.childNodes.splice(this.childNodes.indexOf(refNode), 0, node);
      } else {
        this.childNodes.push(node);
      }
      notifyMutation(this, { type: "childList", target: this, addedNodes: [node], removedNodes: [] });
      if (wasConnected) {
        // Auto-upgrade any custom elements defined in the registry before connectedCallback fires.
        walkSubtree(node, (n) => {
          if (n.nodeType === 1 && !n._upgraded && customElements.get(n.localName)) {
            upgradeElement(n, customElements.get(n.localName));
          }
        });
        notifyConnected(node);
      }
      return node;
    }

    appendChild(node) {
      return this.insertBefore(node, null);
    }

    removeChild(node) {
      const idx = this.childNodes.indexOf(node);
      if (idx < 0) return node;
      const wasConnected = this.isConnected;
      this.childNodes.splice(idx, 1);
      node.parentNode = null;
      notifyMutation(this, { type: "childList", target: this, addedNodes: [], removedNodes: [node] });
      if (wasConnected) notifyDisconnected(node);
      return node;
    }

    append(...nodes) {
      for (const n of nodes) this.appendChild(n);
    }

    prepend(...nodes) {
      const first = this.childNodes[0] ?? null;
      for (const n of nodes) this.insertBefore(n, first);
    }

    replaceWith(node) {
      const parent = this.parentNode;
      if (!parent) return;
      parent.insertBefore(node, this);
      parent.removeChild(this);
    }

    closest(selector) {
      if (selectorMatches(this, selector)) return this;
      for (let cur = this.parentElement; cur; cur = cur.parentElement) {
        if (selectorMatches(cur, selector)) return cur;
      }
      return null;
    }

    matches(selector) {
      return selectorMatches(this, selector);
    }

    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null;
    }

    querySelectorAll(selector) {
      const results = [];
      const scopeChild = selector.trim().startsWith(":scope > ");
      if (scopeChild) {
        const sub = selector.trim().slice(":scope > ".length);
        for (const c of this.children) {
          if (selectorMatches(c, sub)) results.push(c);
        }
        return results;
      }
      const visit = (parent) => {
        for (const c of parent.children) {
          if (selectorMatches(c, selector)) results.push(c);
          visit(c);
        }
      };
      visit(this);
      return results;
    }

    addEventListener(type, fn, options) {
      const cap = typeof options === "boolean" ? options : Boolean(options?.capture);
      const key = `${type}|${cap}`;
      if (!this._listeners.has(key)) this._listeners.set(key, new Set());
      this._listeners.get(key).add(fn);
    }

    removeEventListener(type, fn, options) {
      const cap = typeof options === "boolean" ? options : Boolean(options?.capture);
      this._listeners.get(`${type}|${cap}`)?.delete(fn);
    }

    dispatchEvent(event) {
      event.target = this;
      const chain = [this];
      for (let cur = this.parentElement; cur; cur = cur.parentElement) chain.push(cur);
      for (const node of chain) {
        event.currentTarget = node;
        const set = node._listeners.get(`${event.type}|false`);
        if (set) {
          for (const fn of [...set]) fn.call(node, event);
        }
        if (event._stopped || !event.bubbles) break;
      }
      return !event.defaultPrevented;
    }

    get offsetWidth() {
      return this.box.width;
    }

    get offsetHeight() {
      return this.box.height;
    }

    get clientWidth() {
      return this.box.width;
    }

    get clientHeight() {
      return this.box.height;
    }

    get clientLeft() {
      return 0;
    }

    get clientTop() {
      return 0;
    }

    getBoundingClientRect() {
      const { x, y, width, height } = this.box;
      return { x, y, left: x, top: y, width, height, right: x + width, bottom: y + height };
    }
  }

  class MockCanvas extends MockElement {
    constructor() {
      super("canvas", HTML_NS);
      this.width = 300;
      this.height = 150;
      this.context2d = null;
      counts.canvases += 1;
    }

    getContext(type) {
      if (type === "2d") {
        this.context2d ??= noopContext(this);
        return this.context2d;
      }
      if (type === "webgl" || type === "webgl2" || type === "experimental-webgl") counts.glContexts += 1;
      return null;
    }

    toDataURL() {
      return `data:image/png;base64,${this.width}x${this.height}`;
    }
  }

  const registryMap = new Map();
  const whenDefinedWaiters = new Map();

  function upgradeElement(el, Ctor) {
    if (el._upgraded) return;
    // HTML Custom Elements upgrade: construct `Ctor` against the existing element so ES class field
    // initializers run on `el`, just as Chrome, WebKit and Firefox do.
    upgradeStack.push(el);
    try {
      new Ctor();
    } catch (err) {
      if (upgradeStack[upgradeStack.length - 1] === el) upgradeStack.pop();
      throw err;
    }
    el._upgraded = true;
    // Replay observed attributes before connectedCallback, matching the HTML Custom Elements spec.
    const obs = Ctor.observedAttributes;
    if (Array.isArray(obs) && typeof el.attributeChangedCallback === "function") {
      for (const name of obs) {
        if (el.hasAttribute(name)) {
          el.attributeChangedCallback(name, null, el.getAttribute(name));
        }
      }
    }
    if (el.isConnected && typeof el.connectedCallback === "function") {
      el.connectedCallback();
    }
  }

  const customElements = {
    define(name, Ctor) {
      const tag = String(name).toLowerCase();
      if (registryMap.has(tag)) {
        throw new Error(`DOMException: the name "${tag}" has already been used with this registry`);
      }
      if (ctorToTag.has(Ctor)) {
        throw new Error(`DOMException: constructor already registered under "${ctorToTag.get(Ctor)}"`);
      }
      registryMap.set(tag, Ctor);
      ctorToTag.set(Ctor, tag);
      // Upgrade all existing connected elements in tree order (HTML spec § 4.13.4).
      walkSubtree(documentElement, (n) => {
        if (n.nodeType === 1 && n.localName === tag && !n._upgraded) {
          upgradeElement(n, Ctor);
        }
      });
      const waiters = whenDefinedWaiters.get(tag);
      if (waiters) {
        whenDefinedWaiters.delete(tag);
        for (const resolve of waiters) resolve(Ctor);
      }
    },
    get(name) {
      return registryMap.get(String(name).toLowerCase());
    },
    upgrade(root) {
      walkSubtree(root, (n) => {
        if (n.nodeType === 1 && !n._upgraded) {
          const Ctor = registryMap.get(n.localName);
          if (Ctor) upgradeElement(n, Ctor);
        }
      });
    },
    whenDefined(name) {
      const tag = String(name).toLowerCase();
      const existing = registryMap.get(tag);
      if (existing) return Promise.resolve(existing);
      return new Promise((resolve) => {
        if (!whenDefinedWaiters.has(tag)) whenDefinedWaiters.set(tag, []);
        whenDefinedWaiters.get(tag).push(resolve);
      });
    },
  };

  const listenerKey = (type, options) =>
    `${type}|${typeof options === "boolean" ? options : Boolean(options?.capture)}`;
  const target = (map) => ({
    addEventListener(type, fn, options) {
      const key = listenerKey(type, options);
      if (!map.has(key)) map.set(key, new Set());
      map.get(key).add(fn);
    },
    removeEventListener(type, fn, options) {
      map.get(listenerKey(type, options))?.delete(fn);
    },
  });

  const documentElement = new MockElement("html", HTML_NS);
  documentElement._isDocumentRoot = true;
  if (chromium) documentElement.setAttribute("data-lg-refract", "");
  const head = new MockElement("head", HTML_NS);
  const body = new MockElement("body", HTML_NS);
  documentElement.append(head, body);

  const document = {
    ...target(listeners.document),
    documentElement,
    head,
    body,
    hidden: false,
    visibilityState: "visible",
    createElement(tag) {
      const lower = String(tag).toLowerCase();
      if (lower === "canvas") return new MockCanvas();
      const Ctor = registryMap.get(lower);
      if (Ctor) {
        constructingTag = lower;
        try {
          return new Ctor();
        } finally {
          constructingTag = null;
        }
      }
      return new MockElement(lower, HTML_NS);
    },
    createElementNS(ns, tag) {
      return new MockElement(tag, ns);
    },
    createTextNode(text) {
      return new MockText(text);
    },
    querySelector: (sel) => documentElement.querySelector(sel),
    querySelectorAll: (sel) => documentElement.querySelectorAll(sel),
    elementsFromPoint: () => [],
    elementFromPoint: () => null,
  };

  const getComputedStyle = (el) => ({
    borderTopLeftRadius: el.style.borderTopLeftRadius || el.style.borderRadius || `${el.box.radius}px`,
    opacity: el.style.opacity || "1",
    transform: el.style.transform || "none",
    getPropertyValue: (name) => el.style.getPropertyValue(name),
  });

  const matchMedia = (query) => {
    if (!media.has(query)) media.set(query, new Set());
    const set = media.get(query);
    return {
      media: query,
      get matches() {
        return mediaMatches.get(query) ?? false;
      },
      addEventListener: (_type, fn) => set.add(fn),
      removeEventListener: (_type, fn) => set.delete(fn),
    };
  };

  const window = {
    ...target(listeners.window),
    devicePixelRatio: dpr,
    isSecureContext: true,
    location: { search: "", href: "http://127.0.0.1/" },
    customElements,
    matchMedia,
    getComputedStyle,
    setTimeout(callback) {
      const handle = nextTimeout++;
      timeouts.set(handle, callback);
      return handle;
    },
    clearTimeout(handle) {
      timeouts.delete(handle);
    },
  };

  class MockResizeObserver {
    constructor(callback) {
      this.callback = callback;
      this.targets = new Set();
      resizeObservers.add(this);
    }

    observe(el) {
      this.targets.add(el);
    }

    unobserve(el) {
      this.targets.delete(el);
    }

    disconnect() {
      this.targets.clear();
    }
  }

  class MockMutationObserver {
    constructor(callback) {
      this.callback = callback;
      this._observed = new Map();
      mutationObservers.add(this);
    }

    observe(el, opts = {}) {
      this._observed.set(el, opts);
    }

    disconnect() {
      this._observed.clear();
    }

    takeRecords() {
      return [];
    }
  }

  class MockImageData {
    constructor(data, width, height) {
      this.data = data;
      this.width = width;
      this.height = height;
    }
  }

  const globals = {
    window,
    document,
    customElements,
    navigator: { userAgent, hardwareConcurrency: 4, maxTouchPoints: 0 },
    getComputedStyle,
    matchMedia,
    ResizeObserver: MockResizeObserver,
    MutationObserver: MockMutationObserver,
    ImageData: MockImageData,
    Node: MockNode,
    Element: MockElement,
    HTMLElement: MockElement,
    SVGElement: MockElement,
    HTMLCanvasElement: MockCanvas,
    Event: MockEvent,
    CustomEvent: MockCustomEvent,
    requestAnimationFrame(callback) {
      const handle = nextRaf++;
      rafs.set(handle, callback);
      return handle;
    },
    cancelAnimationFrame(handle) {
      rafs.delete(handle);
    },
  };
  const saved = new Map();
  for (const [name, value] of Object.entries(globals)) {
    saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  }

  const sumSets = (sets) => [...sets].reduce((n, s) => n + s.size, 0);

  return {
    window,
    document,
    customElements,
    setUserAgent(next, { chromiumAttr } = {}) {
      globalThis.navigator.userAgent = next;
      if (chromiumAttr) documentElement.setAttribute("data-lg-refract", "");
      else documentElement.removeAttribute("data-lg-refract");
    },
    setMedia(query, matches) {
      mediaMatches.set(query, matches);
      for (const fn of media.get(query) ?? []) fn({ matches, media: query });
    },
    frames(n = 1) {
      for (let i = 0; i < n; i++) {
        const batch = [...rafs];
        rafs.clear();
        const now = performance.now();
        for (const [, callback] of batch) callback(now);
      }
    },
    timers() {
      const batch = [...timeouts];
      timeouts.clear();
      for (const [, callback] of batch) callback();
    },
    settle() {
      return new Promise((resolve) => setImmediate(resolve));
    },
    clearBody() {
      for (const c of [...body.childNodes]) body.removeChild(c);
    },
    resources() {
      const liveRo = [...resizeObservers].filter((o) => o.targets.size > 0).length;
      const liveMo = [...mutationObservers].filter((o) => o._observed.size > 0).length;
      const listenerTotal = (map) =>
        Object.fromEntries(
          [...map]
            .filter(([, fns]) => fns.size > 0)
            .map(([key, fns]) => [key, fns.size])
            .sort(([a], [b]) => a.localeCompare(b)),
        );
      return {
        resizeObservers: liveRo,
        resizeTargets: sumSets([...resizeObservers].map((o) => o.targets)),
        mutationObservers: liveMo,
        mutationTargets: sumSets([...mutationObservers].map((o) => o._observed)),
        rafHandles: rafs.size,
        timeouts: timeouts.size,
        windowListeners: listenerTotal(listeners.window),
        documentListeners: listenerTotal(listeners.document),
        mediaListeners: sumSets(media.values()),
        glContexts: counts.glContexts,
      };
    },
    restore() {
      for (const [name, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else delete globalThis[name];
      }
    },
  };
}
