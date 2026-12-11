// A small counted DOM for controller lifecycle tests in plain Node (G-F3 at unit level). It implements
// only what the L2 controllers and the Tier 2 mirror orchestrator touch when they attach and detach,
// and it counts every long-lived resource they could leak: ResizeObserver and MutationObserver
// targets, rAF handles, `window.setTimeout` timers, window/document/media-query listeners, GL context
// requests, SVG filters and mirror canvases. Real engines run the same gate in scripts/verify-controllers.mjs.

const SVG_NS = "http://www.w3.org/2000/svg";

class FakeStyle {
  #props = new Map();
  borderRadius = "";
  borderTopLeftRadius = "";
  opacity = "";
  transform = "";

  setProperty(name, value) {
    this.#props.set(name, String(value));
  }

  removeProperty(name) {
    const old = this.#props.get(name) ?? "";
    this.#props.delete(name);
    return old;
  }

  getPropertyValue(name) {
    return this.#props.get(name) ?? "";
  }

  /** Every custom property currently set, for snapshots. */
  custom() {
    return Object.fromEntries([...this.#props].sort(([a], [b]) => a.localeCompare(b)));
  }
}

export class FakeElement {
  constructor(tagName, namespaceURI = null) {
    this.tagName = tagName.toUpperCase();
    this.localName = tagName;
    this.namespaceURI = namespaceURI;
    this.attrs = new Map();
    this.children = [];
    this.parentNode = null;
    this.style = new FakeStyle();
    this.hidden = false;
    this.className = "";
    this.box = { x: 0, y: 0, width: 0, height: 0, radius: 0 };
    this.root = false;
  }

  get isConnected() {
    if (this.root) return true;
    for (let node = this.parentNode; node; node = node.parentNode) {
      if (node.root) return true;
    }
    return false;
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
    };
  }

  setAttribute(name, value) {
    this.attrs.set(name, String(value));
    if (name === "class") this.className = String(value);
  }

  getAttribute(name) {
    return this.attrs.has(name) ? this.attrs.get(name) : null;
  }

  hasAttribute(name) {
    return this.attrs.has(name);
  }

  removeAttribute(name) {
    this.attrs.delete(name);
  }

  append(...nodes) {
    for (const node of nodes) {
      node.remove();
      node.parentNode = this;
      this.children.push(node);
    }
  }

  prepend(...nodes) {
    for (const node of [...nodes].reverse()) {
      node.remove();
      node.parentNode = this;
      this.children.unshift(node);
    }
  }

  replaceWith(node) {
    const parent = this.parentNode;
    if (!parent) return;
    const i = parent.children.indexOf(this);
    node.remove();
    node.parentNode = parent;
    parent.children.splice(i, 1, node);
    this.parentNode = null;
  }

  remove() {
    if (!this.parentNode) return;
    const siblings = this.parentNode.children;
    siblings.splice(siblings.indexOf(this), 1);
    this.parentNode = null;
  }

  closest() {
    return null;
  }

  querySelector() {
    return null;
  }

  querySelectorAll() {
    return [];
  }

  addEventListener() {}

  removeEventListener() {}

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

/** Installs the fake DOM on `globalThis` and returns its controls and resource counters. */
export function installFakeDom({ userAgent = "Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36", chromium = true, dpr = 2 } = {}) {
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

  class FakeCanvas extends FakeElement {
    constructor() {
      super("canvas");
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

  const documentElement = new FakeElement("html");
  documentElement.root = true;
  if (chromium) documentElement.setAttribute("data-lg-refract", "");
  const body = new FakeElement("body");
  documentElement.append(body);

  const document = {
    ...target(listeners.document),
    documentElement,
    body,
    hidden: false,
    visibilityState: "visible",
    createElement(tag) {
      return tag === "canvas" ? new FakeCanvas() : new FakeElement(tag, "http://www.w3.org/1999/xhtml");
    },
    createElementNS(ns, tag) {
      return tag === "canvas" ? new FakeCanvas() : new FakeElement(tag, ns);
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    elementsFromPoint: () => [],
    elementFromPoint: () => null,
  };

  const getComputedStyle = (el) => ({
    borderTopLeftRadius: el.style.borderTopLeftRadius || `${el.box.radius}px`,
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

  class FakeResizeObserver {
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

  class FakeMutationObserver {
    constructor(callback) {
      this.callback = callback;
      this.targets = new Set();
      mutationObservers.add(this);
    }

    observe(el) {
      this.targets.add(el);
    }

    disconnect() {
      this.targets.clear();
    }

    takeRecords() {
      return [];
    }
  }

  class FakeImageData {
    constructor(data, width, height) {
      this.data = data;
      this.width = width;
      this.height = height;
    }
  }

  const globals = {
    window,
    document,
    navigator: { userAgent, hardwareConcurrency: 4, maxTouchPoints: 0 },
    getComputedStyle,
    matchMedia,
    ResizeObserver: FakeResizeObserver,
    MutationObserver: FakeMutationObserver,
    ImageData: FakeImageData,
    Element: FakeElement,
    HTMLElement: FakeElement,
    SVGElement: FakeElement,
    HTMLCanvasElement: FakeCanvas,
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

  const sum = (sets) => [...sets].reduce((n, s) => n + s.size, 0);

  return {
    window,
    document,
    setUserAgent(next, { chromiumAttr } = {}) {
      globalThis.navigator.userAgent = next;
      if (chromiumAttr) documentElement.setAttribute("data-lg-refract", "");
      else documentElement.removeAttribute("data-lg-refract");
    },
    setMedia(query, matches) {
      mediaMatches.set(query, matches);
      for (const fn of media.get(query) ?? []) fn({ matches, media: query });
    },
    /** A glass element and an SVG host, both connected. */
    mount({ width = 220, height = 64, radius = 32 } = {}) {
      const el = new FakeElement("div", "http://www.w3.org/1999/xhtml");
      el.className = "lgw-glass-surface";
      el.box = { x: 40, y: 40, width, height, radius };
      const svg = new FakeElement("svg", SVG_NS);
      svg.className = "lgw-svg-host";
      body.append(el, svg);
      return { el, svg };
    },
    /** Changes an element's size and runs the ResizeObservers watching it. */
    resize(el, width, height) {
      el.box = { ...el.box, width, height };
      for (const ro of resizeObservers) {
        if (ro.targets.has(el)) ro.callback([{ target: el }], ro);
      }
    },
    /** Runs `n` animation frames. */
    frames(n = 1) {
      for (let i = 0; i < n; i++) {
        const batch = [...rafs];
        rafs.clear();
        const now = performance.now();
        for (const [, callback] of batch) callback(now);
      }
    },
    /** Runs every pending `window.setTimeout` callback, in order, whatever its delay. */
    timers() {
      const batch = [...timeouts];
      timeouts.clear();
      for (const [, callback] of batch) callback();
    },
    /** Lets queued microtasks (the controller's default flush) run. */
    settle() {
      return new Promise((resolve) => setImmediate(resolve));
    },
    /** Every long-lived resource the controllers could leak. */
    resources() {
      const live = (set) => [...set].filter((o) => o.targets.size > 0).length;
      const listenerTotal = (map) =>
        Object.fromEntries(
          [...map]
            .filter(([, fns]) => fns.size > 0)
            .map(([key, fns]) => [key, fns.size])
            .sort(([a], [b]) => a.localeCompare(b)),
        );
      return {
        resizeObservers: live(resizeObservers),
        resizeTargets: sum([...resizeObservers].map((o) => o.targets)),
        mutationObservers: live(mutationObservers),
        mutationTargets: sum([...mutationObservers].map((o) => o.targets)),
        rafHandles: rafs.size,
        timeouts: timeouts.size,
        windowListeners: listenerTotal(listeners.window),
        documentListeners: listenerTotal(listeners.document),
        mediaListeners: sum(media.values()),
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
