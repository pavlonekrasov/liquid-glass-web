/* Tier 0 html-in-canvas (Chrome 157+), 1 svg-backdrop (Chromium), 2 svg-content
   (Safari, Firefox), 3 frost (reduced transparency, high contrast, forced colors). */

import { CHROMIUM_REFRACT_INIT_SCRIPT } from "../core/initScript.ts";
import type { GlassEnginePreference } from "../core/presets.ts";

export { CHROMIUM_REFRACT_INIT_SCRIPT };

export type ResolvedGlassTier = "html-in-canvas" | "svg-backdrop" | "svg-content" | "frost";

export interface GlassCapabilities {
  readonly htmlInCanvasWebGL: boolean;
  readonly chromiumSvgBackdrop: boolean;
  readonly reducedMotion: boolean;
  readonly reducedTransparency: boolean;
  readonly moreContrast: boolean;
  readonly forcedColors: boolean;
}

/** Detects HTML-in-Canvas with WebGL2 element uploads (Chrome 157+). */
export function supportsHtmlInCanvasWebGL(): boolean {
  if (typeof window === "undefined" || typeof HTMLCanvasElement === "undefined") return false;
  if (typeof WebGL2RenderingContext === "undefined") return false;
  const cProto = HTMLCanvasElement.prototype as unknown as Record<string, unknown>;
  const glProto = WebGL2RenderingContext.prototype as unknown as Record<string, unknown>;
  return (
    typeof cProto.requestPaint === "function" &&
    typeof cProto.updateElementGeometry === "function" &&
    typeof cProto.getElementImageDefaultSize === "function" &&
    typeof glProto.texElementSubImage2D === "function"
  );
}

export interface ChromiumBackdropProbe {
  readonly hasAttr: boolean;
  readonly hasUserAgentData: boolean;
  readonly isSecureContext: boolean;
  readonly userAgent: string;
}

/**
 * Pure check for Chromium's SVG `backdrop-filter: url(#...)` support.
 * Uses UA Client Hints (`navigator.userAgentData`) in secure contexts, and falls back
 * to Blink UA detection on non-secure HTTP origins (e.g. LAN testing on Android/Desktop
 * Chrome where Client Hints are withheld), while strictly excluding WebKit/iOS (`CriOS`).
 */
export function isChromiumBackdropCandidate(probe: ChromiumBackdropProbe): boolean {
  if (probe.hasAttr) return true;
  if (probe.hasUserAgentData) return true;
  if (!probe.isSecureContext) {
    return (
      /(?:Chrome|Chromium)\//.test(probe.userAgent) &&
      !/(?:CriOS|FxiOS|EdgiOS|OPiOS|Firefox)\//.test(probe.userAgent)
    );
  }
  return false;
}

/** Detects Chromium's SVG backdrop-filter support and stamps [data-lg-refract] if absent. */
export function detectChromiumSvgBackdrop(): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") return false;
  const hasAttr = document.documentElement.hasAttribute("data-lg-refract");
  const nav = navigator as Navigator & { userAgentData?: unknown };
  const supported = isChromiumBackdropCandidate({
    hasAttr,
    hasUserAgentData: Boolean(nav.userAgentData),
    isSecureContext: Boolean(window.isSecureContext),
    userAgent: navigator.userAgent ?? "",
  });
  if (supported && !hasAttr) {
    document.documentElement.setAttribute("data-lg-refract", "");
  }
  return supported;
}

export function readGlassCapabilities(): GlassCapabilities {
  if (typeof window === "undefined") {
    return {
      htmlInCanvasWebGL: false,
      chromiumSvgBackdrop: false,
      reducedMotion: false,
      reducedTransparency: false,
      moreContrast: false,
      forcedColors: false,
    };
  }
  return {
    htmlInCanvasWebGL: supportsHtmlInCanvasWebGL(),
    chromiumSvgBackdrop: detectChromiumSvgBackdrop(),
    reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    reducedTransparency: window.matchMedia("(prefers-reduced-transparency: reduce)").matches,
    moreContrast: window.matchMedia("(prefers-contrast: more)").matches,
    forcedColors: window.matchMedia("(forced-colors: active)").matches,
  };
}

/** Picks the tier from preference, browser support and accessibility settings. */
export function resolveEngineTier(
  preference: GlassEnginePreference,
  capabilities: GlassCapabilities,
  hicFailed = false,
): ResolvedGlassTier {
  if (capabilities.reducedTransparency || capabilities.moreContrast || capabilities.forcedColors) {
    return "frost";
  }

  const canHic = capabilities.htmlInCanvasWebGL && !hicFailed;
  const canBackdrop = capabilities.chromiumSvgBackdrop;

  if (preference === "frost") return "frost";
  if (preference === "svg-content" || preference === "gpu-scene") return "svg-content";
  if (preference === "svg-backdrop") return canBackdrop ? "svg-backdrop" : "svg-content";
  if (preference === "html-in-canvas") {
    if (canHic) return "html-in-canvas";
    return canBackdrop ? "svg-backdrop" : "svg-content";
  }

  if (canHic) return "html-in-canvas";
  if (canBackdrop) return "svg-backdrop";
  return "svg-content";
}
