// Server-renders every component with the icon forms that existed in 2.1.0 (React nodes and
// `(active) => node` functions). tests/fixtures/ssr-2.1.0.json holds what 2.1.0 rendered, so
// adding icon slots can be checked to leave this markup byte-identical.
import React from "react";
import { renderToString } from "react-dom/server";

const h = React.createElement;
const glyph = (name, filled = false) =>
  h(
    "svg",
    { width: 20, height: 20, viewBox: "0 0 24 24", fill: filled ? "currentColor" : "none", stroke: "currentColor" },
    h("path", { d: name === "home" ? "M3 11 12 3l9 8v10H3z" : "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14m9 16-4-4" }),
  );

export function renderSsrMatrix(lib) {
  const { GlassStage, GlassContainer, GlassTabBar, GlassOrb, GlassButton, GlassSwitch, GlassSlider } = lib;
  const items = [
    { id: "home", label: "Home", icon: (active) => glyph("home", active) },
    { id: "search", label: "Search", icon: glyph("search") },
    { id: "plain", label: "Plain" },
    { id: "named", label: "Named", ariaLabel: "Named tab", icon: "N" },
  ];
  const stage = (...children) => renderToString(h(GlassStage, { variant: "regular" }, h(GlassStage.Chrome, null, ...children)));
  const out = {};
  for (const size of ["compact", "icons", "text"]) {
    out[`tabbar-${size}`] = stage(h(GlassTabBar, { items, value: "home", size, onChange: () => {} }));
  }
  out["tabbar-solid-search"] = stage(
    h(GlassTabBar, { items, value: "search", activePill: "solid", onChange: () => {} }),
  );
  out["orb-children"] = stage(h(GlassOrb, { "aria-label": "Search" }, glyph("search")));
  out["orb-merged"] = stage(
    h(GlassContainer, { id: "dock" }, h(GlassOrb, { merged: true, size: "md", "aria-label": "Add" }, "+")),
  );
  for (const size of ["sm", "md", "lg"]) out[`button-${size}`] = stage(h(GlassButton, { size }, "Action"));
  out["button-node-children"] = stage(h(GlassButton, null, glyph("home"), "Home"));
  out["switch-on"] = stage(h(GlassSwitch, { checked: true, onCheckedChange: () => {}, "aria-label": "Wi-Fi" }));
  out["switch-off-disabled"] = stage(h(GlassSwitch, { checked: false, disabled: true, onCheckedChange: () => {} }));
  out["slider"] = stage(h(GlassSlider, { value: 0.62, onValueChange: () => {}, "aria-label": "Volume" }));
  out["slider-range"] = stage(h(GlassSlider, { value: 40, min: 0, max: 100, step: 5, onValueChange: () => {} }));
  return out;
}
