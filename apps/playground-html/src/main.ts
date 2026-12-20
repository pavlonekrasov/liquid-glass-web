import "@pavlonekrasov/liquid-glass-web/styles.css";
import "./lab.css";

import {
  defineLiquidGlassElements,
  type LgStageElement,
  type LgSurfaceElement,
} from "@pavlonekrasov/liquid-glass-web/elements";
import { renderBackdrop, type LabBackdropId } from "./backdrops.ts";

const params = new URLSearchParams(window.location.search);
const engine = params.get("engine") ?? "auto";
const rawBackdrop = params.get("backdrop") ?? "grid";
const backdrop: LabBackdropId =
  rawBackdrop === "plasma" || rawBackdrop === "ribbon" || rawBackdrop === "split" ? rawBackdrop : "grid";
const variant = params.get("variant") ?? "regular";
const profile = params.get("profile") ?? "circle";
const paused = params.get("paused") === "1" || params.get("paused") === "true";
const parked = params.get("parked") === "1" || params.get("parked") === "true";
const fused = params.get("fused") === "1" || params.get("fused") === "true";
const mergeRadius = params.get("mergeRadius") ?? "22";
const delayDefine = Number(params.get("delayDefine") ?? "0") || 0;
const order = params.get("order") ?? "default";
const scene = params.get("scene") ?? "lab";

const app = document.getElementById("app")!;
app.setAttribute("data-lab-backdrop", backdrop);
app.setAttribute("data-lab-parked", parked ? "true" : "false");

function defineAll(): void {
  if (order === "child-first") {
    defineLiquidGlassElements({ elements: ["surface"] });
    defineLiquidGlassElements({ elements: ["container"] });
    defineLiquidGlassElements({ elements: ["stageChrome"] });
    defineLiquidGlassElements({ elements: ["stage"] });
  } else if (order === "parent-first") {
    defineLiquidGlassElements({ elements: ["stage"] });
    defineLiquidGlassElements({ elements: ["stageChrome"] });
    defineLiquidGlassElements({ elements: ["container"] });
    defineLiquidGlassElements({ elements: ["surface"] });
  } else {
    defineLiquidGlassElements();
  }
}

if (scene === "nostage") {
  const wrap = document.createElement("div");
  wrap.className = "lab-nostage-wrap";
  const solo = document.createElement("lg-surface") as LgSurfaceElement;
  solo.className = "lab-surface-solo";
  solo.setAttribute("radius", "24");
  solo.textContent = "No stage";
  wrap.append(solo);
  app.append(wrap);
} else {
  const centered = backdrop === "plasma" || backdrop === "ribbon";
  const stage = document.createElement("lg-stage") as LgStageElement;
  stage.setAttribute("engine", engine);
  stage.setAttribute("variant", variant);
  stage.setAttribute("shape-profile", profile);
  stage.setAttribute("scene-class", `lab-scene-bg--${backdrop}`);
  if (backdrop === "plasma" && !paused) {
    stage.setAttribute("continuous-scene", "true");
  }
  stage.setAttribute("scene-key", `${backdrop}-${paused ? "p" : "r"}`);

  // Match MaterialLab's edgeRingLight rule for optics parity on grid backdrop.
  if (variant !== "tinted" && backdrop === "grid") {
    stage.optics = { edgeRingLight: false };
  }

  stage.addEventListener("lg-tier-change", (e) => {
    const tier = (e as CustomEvent<{ tier: string }>).detail?.tier;
    if (tier) app.setAttribute("data-lab-engine", tier);
  });

  const backdropEl = renderBackdrop(backdrop, paused);
  const chrome = document.createElement("lg-stage-chrome");
  const dock = document.createElement("div");
  dock.className = centered ? "lab-chrome-dock lab-chrome-dock--centered" : "lab-chrome-dock";

  const container = document.createElement("lg-container");
  container.setAttribute("id", "nav");
  container.setAttribute("merge-radius", mergeRadius);
  if (fused) {
    container.setAttribute("style", "gap: 4px;");
  }

  const pill = document.createElement("lg-surface") as LgSurfaceElement;
  pill.className = "lab-surface-pill";
  pill.setAttribute("radius", "999px");
  pill.textContent = "Liquid Glass";

  const orb = document.createElement("lg-surface") as LgSurfaceElement;
  orb.className = "lab-surface-orb";
  orb.setAttribute("radius", "999px");
  orb.textContent = "O";

  container.append(pill, orb);

  const solo = document.createElement("lg-surface") as LgSurfaceElement;
  solo.className = "lab-surface-solo";
  solo.setAttribute("radius", "24");
  solo.textContent = "Surface";

  dock.append(container, solo);
  chrome.append(dock);
  stage.append(backdropEl, chrome);
  app.append(stage);

  if (order === "pre-props") {
    stage.variant = variant as "regular" | "clear" | "tinted";
    pill.radius = "999px";
    solo.radius = 24;
  }
}

declare global {
  interface Window {
    __lgwElementsDefine?: () => void;
    __lgwElementsDefined?: boolean;
  }
}

window.__lgwElementsDefined = false;
window.__lgwElementsDefine = () => {
  defineAll();
  window.__lgwElementsDefined = true;
};

if (delayDefine > 0) {
  window.setTimeout(() => {
    window.__lgwElementsDefine?.();
  }, delayDefine);
} else {
  window.__lgwElementsDefine();
}
