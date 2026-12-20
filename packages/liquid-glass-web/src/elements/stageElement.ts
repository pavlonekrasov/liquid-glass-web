// `<lg-stage>` and `<lg-stage-chrome>` light-DOM custom elements over `createStageController`.
// Classes are constructed inside factories so importing this module in bare Node touches no DOM (R1).

import {
  createStageController,
  type StageController,
  type StageControllerOptions,
  type StageDiagnostics,
  type StageSnapshot,
} from "../controllers/stageController.ts";
import type { AdaptiveLegibilityResult } from "../core/legibility.ts";
import type { GlassMotionConfig } from "../core/motion.ts";
import type {
  GlassEnginePreference,
  GlassOpticsOverride,
  GlassVariant,
} from "../core/presets.ts";
import type { GlassShapeProfile } from "../core/optics.ts";
import type { ResolvedGlassTier } from "../engines/capabilities.ts";
import {
  CHROME_HOST_SYMBOL,
  createSvgHost,
  joinClasses,
  MATERIAL_OBSERVED_ATTRIBUTES,
  notifyDescendantBinders,
  parseEngineAttr,
  parseNumberAttr,
  parseOptionalBooleanAttr,
  parseShapeProfileAttr,
  parseVariantAttr,
  readMaterialAttributes,
  reflectOptionalAttr,
  reflectOptionalBooleanAttr,
  reflectOptionalNumberAttr,
  STAGE_HOST_SYMBOL,
  syncHostStyle,
  teardownDisconnectedBinders,
  upgradeProperties,
  type MaterialPropStore,
  type StageHostBinding,
} from "./shared.ts";

export interface LgStageElement extends HTMLElement {
  variant: GlassVariant | undefined;
  shapeProfile: GlassShapeProfile | undefined;
  refraction: number | undefined;
  dispersion: number | undefined;
  frost: number | undefined;
  interactive: boolean | undefined;
  adaptiveContrast: boolean | undefined;
  engine: GlassEnginePreference | undefined;
  motion: GlassMotionConfig | undefined;
  optics: GlassOpticsOverride | undefined;
  continuousScene: boolean;
  sceneKey: string | undefined;
  layoutVersion: number;
  fullscreen: boolean;
  proMotion120Hz: boolean;
  sceneClassName: string | undefined;
  chromeClassName: string | undefined;
  onTierChange: ((tier: ResolvedGlassTier) => void) | undefined;
  onLegibilityChange: ((legibility: AdaptiveLegibilityResult | null) => void) | undefined;
  readonly diagnostics: StageDiagnostics | null;
  readonly tier: ResolvedGlassTier | null;
}

export type LgStageChromeElement = HTMLElement;

const STAGE_OBSERVED_ATTRIBUTES = [
  ...MATERIAL_OBSERVED_ATTRIBUTES,
  "continuous-scene",
  "scene-key",
  "layout-version",
  "fullscreen",
  "pro-motion-120hz",
  "scene-class",
  "chrome-class",
  "class",
  "style",
] as const;

const STAGE_UPGRADE_PROPS = [
  "variant",
  "shapeProfile",
  "refraction",
  "dispersion",
  "frost",
  "interactive",
  "adaptiveContrast",
  "engine",
  "motion",
  "optics",
  "continuousScene",
  "sceneKey",
  "layoutVersion",
  "fullscreen",
  "proMotion120Hz",
  "sceneClassName",
  "chromeClassName",
  "onTierChange",
  "onLegibilityChange",
] as const;

function isChromeChild(node: Node, chromeTag: string): boolean {
  if (node.nodeType !== 1) return false;
  const el = node as Element;
  return el.localName === chromeTag || CHROME_HOST_SYMBOL in el;
}

export function createStageChromeElementClass(Base: typeof HTMLElement): CustomElementConstructor {
  return class LgStageChromeImpl extends Base {
    static observedAttributes = ["class", "style"];

    readonly [CHROME_HOST_SYMBOL] = true;
    private _root: HTMLDivElement | null = null;
    private _slotObserver: MutationObserver | null = null;
    private _lastStyleProps = new Set<string>();
    private _disconnectScheduled = false;

    connectedCallback(): void {
      this._disconnectScheduled = false;
      this._ensureRoot();
      this._slotDirectChildren();
      this._syncRootAttributes();
      this._startSlotObserver();
    }

    disconnectedCallback(): void {
      if (this._disconnectScheduled) return;
      this._disconnectScheduled = true;
      queueMicrotask(() => {
        if (!this._disconnectScheduled) return;
        this._disconnectScheduled = false;
        if (this.isConnected) return;
        this._slotObserver?.disconnect();
        this._slotObserver = null;
      });
    }

    attributeChangedCallback(): void {
      if (this._root) this._syncRootAttributes();
    }

    private _ensureRoot(): HTMLDivElement {
      if (!this._root) {
        this._root = document.createElement("div");
        this._root.className = "lgw-chrome";
      }
      if (this._root.parentNode !== this) {
        this.insertBefore(this._root, this.firstChild);
      }
      return this._root;
    }

    private _slotDirectChildren(): void {
      const root = this._root;
      if (!root) return;
      for (const node of [...this.childNodes]) {
        if (node === root) continue;
        root.appendChild(node);
      }
    }

    private _syncRootAttributes(): void {
      const root = this._root;
      if (!root) return;
      root.className = joinClasses("lgw-chrome", this.getAttribute("class"));
      syncHostStyle(this, root, this._lastStyleProps);
    }

    private _startSlotObserver(): void {
      if (this._slotObserver || typeof MutationObserver === "undefined") return;
      this._slotObserver = new MutationObserver(() => this._slotDirectChildren());
      this._slotObserver.observe(this, { childList: true });
    }
  };
}

export function createStageElementClass(
  Base: typeof HTMLElement,
  chromeTag: string,
): CustomElementConstructor {
  return class LgStageImpl extends Base implements LgStageElement {
    static observedAttributes = [...STAGE_OBSERVED_ATTRIBUTES];

    private _props: MaterialPropStore = {};
    private _continuousScene: boolean | undefined;
    private _sceneKey: string | undefined;
    private _layoutVersion: number | undefined;
    private _fullscreen: boolean | undefined;
    private _proMotion120Hz: boolean | undefined;
    private _sceneClassName: string | undefined;
    private _chromeClassName: string | undefined;
    private _onTierChange: ((tier: ResolvedGlassTier) => void) | undefined;
    private _onLegibilityChange: ((legibility: AdaptiveLegibilityResult | null) => void) | undefined;

    private _root: HTMLDivElement | null = null;
    private _svgHost: SVGSVGElement | null = null;
    private _sceneEl: HTMLDivElement | null = null;
    private _hicCanvasEl: HTMLCanvasElement | null = null;
    private _hicSceneEl: HTMLDivElement | null = null;
    private _hicChromeEl: HTMLDivElement | null = null;
    private _useHicDom = false;
    private _lastStyleProps = new Set<string>();

    private _controller: StageController | null = null;
    private _snapshot: StageSnapshot | null = null;
    private _subscribers = new Set<() => void>();
    private _slotObserver: MutationObserver | null = null;
    private _syncScheduled = false;
    private _disconnectScheduled = false;
    private _reflecting = false;
    private _upgradedProps = false;

    // Stable callback wrappers so StageController's memos and effects keep identity.
    private readonly _handleTierChange = (tier: ResolvedGlassTier) => {
      this._onTierChange?.(tier);
      if (typeof CustomEvent === "function") {
        this.dispatchEvent(new CustomEvent("lg-tier-change", { detail: { tier }, bubbles: true, composed: true }));
      }
    };

    private readonly _handleLegibilityChange = (legibility: AdaptiveLegibilityResult | null) => {
      this._onLegibilityChange?.(legibility);
      if (typeof CustomEvent === "function") {
        this.dispatchEvent(
          new CustomEvent("lg-legibility-change", { detail: { legibility }, bubbles: true, composed: true }),
        );
      }
    };

    private readonly _binding: StageHostBinding = {
      getController: () => this._controller,
      getSnapshot: () => this._snapshot,
      subscribe: (listener) => {
        this._subscribers.add(listener);
        return () => {
          this._subscribers.delete(listener);
        };
      },
    };

    get [STAGE_HOST_SYMBOL](): StageHostBinding {
      return this._binding;
    }

    get variant(): GlassVariant | undefined {
      return this._props.variant ?? parseVariantAttr(this.getAttribute("variant"));
    }
    set variant(v: GlassVariant | undefined) {
      this._props.variant = v;
      this._reflect(() => reflectOptionalAttr(this, "variant", v));
      this._scheduleSync();
    }

    get shapeProfile(): GlassShapeProfile | undefined {
      return this._props.shapeProfile ?? parseShapeProfileAttr(this.getAttribute("shape-profile"));
    }
    set shapeProfile(v: GlassShapeProfile | undefined) {
      this._props.shapeProfile = v;
      this._reflect(() => reflectOptionalAttr(this, "shape-profile", v));
      this._scheduleSync();
    }

    get refraction(): number | undefined {
      return this._props.refraction ?? parseNumberAttr(this.getAttribute("refraction"));
    }
    set refraction(v: number | undefined) {
      this._props.refraction = v;
      this._reflect(() => reflectOptionalNumberAttr(this, "refraction", v));
      this._scheduleSync();
    }

    get dispersion(): number | undefined {
      return this._props.dispersion ?? parseNumberAttr(this.getAttribute("dispersion"));
    }
    set dispersion(v: number | undefined) {
      this._props.dispersion = v;
      this._reflect(() => reflectOptionalNumberAttr(this, "dispersion", v));
      this._scheduleSync();
    }

    get frost(): number | undefined {
      return this._props.frost ?? parseNumberAttr(this.getAttribute("frost"));
    }
    set frost(v: number | undefined) {
      this._props.frost = v;
      this._reflect(() => reflectOptionalNumberAttr(this, "frost", v));
      this._scheduleSync();
    }

    get interactive(): boolean | undefined {
      return this._props.interactive ?? parseOptionalBooleanAttr(this.getAttribute("interactive"));
    }
    set interactive(v: boolean | undefined) {
      this._props.interactive = v;
      this._reflect(() => reflectOptionalBooleanAttr(this, "interactive", v));
      this._scheduleSync();
    }

    get adaptiveContrast(): boolean | undefined {
      return this._props.adaptiveContrast ?? parseOptionalBooleanAttr(this.getAttribute("adaptive-contrast"));
    }
    set adaptiveContrast(v: boolean | undefined) {
      this._props.adaptiveContrast = v;
      this._reflect(() => reflectOptionalBooleanAttr(this, "adaptive-contrast", v));
      this._scheduleSync();
    }

    get engine(): GlassEnginePreference | undefined {
      return this._props.engine ?? parseEngineAttr(this.getAttribute("engine"));
    }
    set engine(v: GlassEnginePreference | undefined) {
      this._props.engine = v;
      this._reflect(() => reflectOptionalAttr(this, "engine", v));
      this._scheduleSync();
    }

    get motion(): GlassMotionConfig | undefined {
      return this._props.motion;
    }
    set motion(v: GlassMotionConfig | undefined) {
      this._props.motion = v;
      this._scheduleSync();
    }

    get optics(): GlassOpticsOverride | undefined {
      return this._props.optics;
    }
    set optics(v: GlassOpticsOverride | undefined) {
      this._props.optics = v;
      this._scheduleSync();
    }

    get continuousScene(): boolean {
      return this._continuousScene ?? parseOptionalBooleanAttr(this.getAttribute("continuous-scene")) ?? false;
    }
    set continuousScene(v: boolean) {
      this._continuousScene = v;
      this._reflect(() => reflectOptionalBooleanAttr(this, "continuous-scene", v));
      this._scheduleSync();
    }

    get sceneKey(): string | undefined {
      return this._sceneKey ?? this.getAttribute("scene-key") ?? undefined;
    }
    set sceneKey(v: string | undefined) {
      this._sceneKey = v;
      this._reflect(() => reflectOptionalAttr(this, "scene-key", v));
      this._scheduleSync();
    }

    get layoutVersion(): number {
      return this._layoutVersion ?? parseNumberAttr(this.getAttribute("layout-version")) ?? 0;
    }
    set layoutVersion(v: number) {
      this._layoutVersion = v;
      this._reflect(() => reflectOptionalNumberAttr(this, "layout-version", v));
      this._scheduleSync();
    }

    get fullscreen(): boolean {
      return this._fullscreen ?? parseOptionalBooleanAttr(this.getAttribute("fullscreen")) ?? true;
    }
    set fullscreen(v: boolean) {
      this._fullscreen = v;
      this._reflect(() => reflectOptionalBooleanAttr(this, "fullscreen", v));
      this._scheduleSync();
    }

    get proMotion120Hz(): boolean {
      return this._proMotion120Hz ?? parseOptionalBooleanAttr(this.getAttribute("pro-motion-120hz")) ?? false;
    }
    set proMotion120Hz(v: boolean) {
      this._proMotion120Hz = v;
      this._reflect(() => reflectOptionalBooleanAttr(this, "pro-motion-120hz", v));
      this._scheduleSync();
    }

    get sceneClassName(): string | undefined {
      return this._sceneClassName ?? this.getAttribute("scene-class") ?? undefined;
    }
    set sceneClassName(v: string | undefined) {
      this._sceneClassName = v;
      this._reflect(() => reflectOptionalAttr(this, "scene-class", v));
      this._scheduleSync();
    }

    get chromeClassName(): string | undefined {
      return this._chromeClassName ?? this.getAttribute("chrome-class") ?? undefined;
    }
    set chromeClassName(v: string | undefined) {
      this._chromeClassName = v;
      this._reflect(() => reflectOptionalAttr(this, "chrome-class", v));
      this._scheduleSync();
    }

    get onTierChange(): ((tier: ResolvedGlassTier) => void) | undefined {
      return this._onTierChange;
    }
    set onTierChange(v: ((tier: ResolvedGlassTier) => void) | undefined) {
      this._onTierChange = v;
    }

    get onLegibilityChange(): ((legibility: AdaptiveLegibilityResult | null) => void) | undefined {
      return this._onLegibilityChange;
    }
    set onLegibilityChange(v: ((legibility: AdaptiveLegibilityResult | null) => void) | undefined) {
      this._onLegibilityChange = v;
    }

    get diagnostics(): StageDiagnostics | null {
      return this._controller?.getDiagnostics() ?? null;
    }

    get tier(): ResolvedGlassTier | null {
      return this._snapshot?.tier ?? this._controller?.getDiagnostics().tier ?? null;
    }

    connectedCallback(): void {
      this._disconnectScheduled = false;
      if (!this._upgradedProps) {
        this._upgradedProps = true;
        upgradeProperties(this, STAGE_UPGRADE_PROPS);
      }
      this._ensureRoot();
      this._slotDirectChildren();
      this._startSlotObserver();

      if (!this._controller) {
        const opts = this._readOptions();
        this._controller = createStageController(() => this._root, opts, {
          svgHost: () => this._svgHost,
          hic: {
            canvas: () => this._hicCanvasEl,
            scene: () => this._hicSceneEl,
            chrome: () => this._hicChromeEl,
          },
          hostRenders: true,
          requestFlush: () => this._scheduleSync(),
        });
        this._syncNow();
        // Child-first / child-before-stage (R4, R6): let upgraded descendants bind now.
        if (this._root) notifyDescendantBinders(this._root);
      } else {
        // R5: reconnected in the same task — keep the live controller intact.
        this._syncNow();
      }
    }

    disconnectedCallback(): void {
      if (this._disconnectScheduled) return;
      this._disconnectScheduled = true;
      queueMicrotask(() => {
        if (!this._disconnectScheduled) return;
        this._disconnectScheduled = false;
        if (this.isConnected) return;
        this._teardown();
      });
    }

    attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null): void {
      if (this._reflecting || oldValue === newValue) return;
      // Clear cached JS mirror when the attribute is explicitly changed from DOM.
      switch (name) {
        case "variant":
          this._props.variant = undefined;
          break;
        case "shape-profile":
          this._props.shapeProfile = undefined;
          break;
        case "refraction":
          this._props.refraction = undefined;
          break;
        case "dispersion":
          this._props.dispersion = undefined;
          break;
        case "frost":
          this._props.frost = undefined;
          break;
        case "interactive":
          this._props.interactive = undefined;
          break;
        case "adaptive-contrast":
          this._props.adaptiveContrast = undefined;
          break;
        case "engine":
          this._props.engine = undefined;
          break;
        case "continuous-scene":
          this._continuousScene = undefined;
          break;
        case "scene-key":
          this._sceneKey = undefined;
          break;
        case "layout-version":
          this._layoutVersion = undefined;
          break;
        case "fullscreen":
          this._fullscreen = undefined;
          break;
        case "pro-motion-120hz":
          this._proMotion120Hz = undefined;
          break;
        case "scene-class":
          this._sceneClassName = undefined;
          break;
        case "chrome-class":
          this._chromeClassName = undefined;
          break;
      }
      if (this._controller) this._scheduleSync();
    }

    private _reflect(fn: () => void): void {
      if (!this.isConnected) return;
      this._reflecting = true;
      try {
        fn();
      } finally {
        this._reflecting = false;
      }
    }

    private _readOptions(): StageControllerOptions {
      const material = readMaterialAttributes(this, this._props);
      return {
        ...material,
        engine: material.engine ?? "auto",
        continuousScene: this.continuousScene,
        sceneKey: this.sceneKey,
        layoutVersion: this.layoutVersion,
        fullscreen: this.fullscreen,
        proMotion120Hz: this.proMotion120Hz,
        onTierChange: this._handleTierChange,
        onLegibilityChange: this._handleLegibilityChange,
      };
    }

    private _ensureRoot(): void {
      if (!this._root) {
        this._root = document.createElement("div");
        this._svgHost = createSvgHost(document);
        this._sceneEl = document.createElement("div");
        this._sceneEl.className = "lgw-scene";
        this._sceneEl.setAttribute("data-lgw-scroll-container", "true");
        this._root.append(this._svgHost, this._sceneEl);
        this._useHicDom = false;
      }
      if (this._root.parentNode !== this) {
        this.insertBefore(this._root, this.firstChild);
      }
    }

    private _slotDirectChildren(): void {
      const root = this._root;
      if (!root) return;
      const sceneTarget = this._useHicDom ? this._hicSceneEl : this._sceneEl;
      const chromeTarget = this._useHicDom ? this._hicChromeEl : root;
      if (!sceneTarget || !chromeTarget) return;
      for (const node of [...this.childNodes]) {
        if (node === root) continue;
        if (isChromeChild(node, chromeTag)) {
          chromeTarget.appendChild(node);
        } else {
          sceneTarget.appendChild(node);
        }
      }
    }

    private _setHicMode(useHic: boolean): void {
      const root = this._root;
      if (!root || useHic === this._useHicDom) return;
      if (useHic) {
        const canvas = document.createElement("canvas");
        canvas.className = "lgw-hic-canvas";
        canvas.setAttribute("content", "drawable");
        canvas.setAttribute("layoutsubtree", "");
        const hicScene = document.createElement("div");
        hicScene.className = joinClasses("lgw-hic-scene", this.sceneClassName);
        hicScene.setAttribute("data-lgw-scroll-container", "true");
        hicScene.setAttribute("drawable", "");
        const hicChrome = document.createElement("div");
        hicChrome.className = joinClasses("lgw-hic-chrome", this.chromeClassName);
        hicChrome.setAttribute("drawable", "");

        if (this._sceneEl) {
          for (const node of [...this._sceneEl.childNodes]) hicScene.appendChild(node);
          this._sceneEl.remove();
          this._sceneEl = null;
        }
        for (const node of [...root.childNodes]) {
          if (node === this._svgHost) continue;
          hicChrome.appendChild(node);
        }
        canvas.append(hicScene, hicChrome);
        root.append(canvas);
        this._hicCanvasEl = canvas;
        this._hicSceneEl = hicScene;
        this._hicChromeEl = hicChrome;
        this._useHicDom = true;
      } else {
        const sceneEl = document.createElement("div");
        sceneEl.className = joinClasses("lgw-scene", this.sceneClassName);
        sceneEl.setAttribute("data-lgw-scroll-container", "true");
        if (this._hicSceneEl) {
          for (const node of [...this._hicSceneEl.childNodes]) sceneEl.appendChild(node);
        }
        const chromeNodes = this._hicChromeEl ? [...this._hicChromeEl.childNodes] : [];
        this._hicCanvasEl?.remove();
        this._hicCanvasEl = null;
        this._hicSceneEl = null;
        this._hicChromeEl = null;
        root.append(sceneEl, ...chromeNodes);
        this._sceneEl = sceneEl;
        this._useHicDom = false;
      }
    }

    private _scheduleSync(): void {
      if (!this._controller || this._syncScheduled) return;
      this._syncScheduled = true;
      queueMicrotask(() => {
        this._syncScheduled = false;
        if (!this.isConnected || !this._controller) return;
        this._syncNow();
      });
    }

    private _syncNow(): void {
      const controller = this._controller;
      const root = this._root;
      if (!controller || !root) return;
      const opts = this._readOptions();
      const snap = controller.render(opts);
      this._snapshot = snap;

      const baseClass = `lgw-stage${opts.fullscreen ? " lgw-stage--fullscreen" : ""}`;
      root.className = joinClasses(baseClass, this.getAttribute("class"));
      syncHostStyle(this, root, this._lastStyleProps);

      for (const [attr, val] of Object.entries(snap.attributes)) {
        if (root.getAttribute(attr) !== val) root.setAttribute(attr, val);
      }

      this._setHicMode(snap.useHic);
      if (this._sceneEl) {
        this._sceneEl.className = joinClasses("lgw-scene", this.sceneClassName);
      }
      if (this._hicSceneEl) {
        this._hicSceneEl.className = joinClasses("lgw-hic-scene", this.sceneClassName);
      }
      if (this._hicChromeEl) {
        this._hicChromeEl.className = joinClasses("lgw-hic-chrome", this.chromeClassName);
      }

      controller.update(opts);

      for (const listener of [...this._subscribers]) listener();
    }

    private _startSlotObserver(): void {
      if (this._slotObserver || typeof MutationObserver === "undefined") return;
      this._slotObserver = new MutationObserver(() => this._slotDirectChildren());
      this._slotObserver.observe(this, { childList: true });
    }

    private _teardown(): void {
      if (this._root) teardownDisconnectedBinders(this._root);
      this._slotObserver?.disconnect();
      this._slotObserver = null;
      this._controller?.destroy();
      this._controller = null;
      this._snapshot = null;
      this._subscribers.clear();
    }
  };
}
