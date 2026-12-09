// @pavlonekrasov/liquid-glass-web/icons: the icons the docs site draws, as GlassIconDescriptor constants.
//
// Each icon is its own `export const`, so a bundler keeps only the ones you import, and nothing in the
// main entry depends on this file. Every icon is plain data drawn in currentColor, so it follows the
// glass's adaptive text colour, and its markup is already in the form sanitizeSvgMarkup gives back.
// Strokes drawn at the default 1.9 weight follow --lgw-icon-stroke; other weights stay as drawn.
//
//   import { GlassTabBar } from "@pavlonekrasov/liquid-glass-web";
//   import { lgwHome, lgwHomeFilled } from "@pavlonekrasov/liquid-glass-web/icons";
//
//   <GlassTabBar items={[{ id: "home", label: "Home", icon: lgwHome, activeIcon: lgwHomeFilled }]} … />

import type { GlassIconDescriptor } from "../core/icon.ts";

/** Home, outline. */
export const lgwHome: GlassIconDescriptor = {
  kind: "svg",
  svg:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"><path d="M3.75 10.6L12 3.5l8.25 7.1v8.65a1.5 1.5 0 0 1-1.5 1.5h-4.5v-5.5a2.25 2.25 0 0 0-4.5 0v5.5h-4.5a1.5 1.5 0 0 1-1.5-1.5V10.6Z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"></path></svg>',
};

/** Home, filled: the active-tab twin of `lgwHome`. */
export const lgwHomeFilled: GlassIconDescriptor = {
  kind: "svg",
  svg:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"><path d="M3.75 10.6L12 3.5l8.25 7.1v8.65a1.5 1.5 0 0 1-1.5 1.5h-4.5v-5.5a2.25 2.25 0 0 0-4.5 0v5.5h-4.5a1.5 1.5 0 0 1-1.5-1.5V10.6Z" fill="currentColor" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"></path></svg>',
};

/** Search. */
export const lgwSearch: GlassIconDescriptor = {
  kind: "svg",
  svg:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"><circle cx="11" cy="11" r="6.75" stroke="currentColor" stroke-width="1.9"></circle><path d="M16.2 16.2L20.5 20.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"></path></svg>',
};

/** Heart, outline. */
export const lgwHeart: GlassIconDescriptor = {
  kind: "svg",
  svg:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"><path d="M12 20.4s-7.5-4.65-7.5-10.3A4.35 4.35 0 0 1 12 7.25a4.35 4.35 0 0 1 7.5 2.85c0 5.65-7.5 10.3-7.5 10.3Z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"></path></svg>',
};

/** Heart, filled: the active-tab twin of `lgwHeart`. */
export const lgwHeartFilled: GlassIconDescriptor = {
  kind: "svg",
  svg:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"><path d="M12 20.4s-7.5-4.65-7.5-10.3A4.35 4.35 0 0 1 12 7.25a4.35 4.35 0 0 1 7.5 2.85c0 5.65-7.5 10.3-7.5 10.3Z" fill="currentColor" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"></path></svg>',
};

/** Layers, outline. */
export const lgwLayers: GlassIconDescriptor = {
  kind: "svg",
  svg:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"><path d="M12 3.75 3.75 8.25 12 12.75l8.25-4.5L12 3.75Z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"></path><path d="M3.75 12.5 12 17l8.25-4.5M3.75 16.75 12 21.25l8.25-4.5" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"></path></svg>',
};

/** Layers, filled: the active-tab twin of `lgwLayers`. */
export const lgwLayersFilled: GlassIconDescriptor = {
  kind: "svg",
  svg:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"><path d="M12 3.75 3.75 8.25 12 12.75l8.25-4.5L12 3.75Z" fill="currentColor" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"></path><path d="M3.75 12.5 12 17l8.25-4.5M3.75 16.75 12 21.25l8.25-4.5" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"></path></svg>',
};

/** Star, outline. */
export const lgwStar: GlassIconDescriptor = {
  kind: "svg",
  svg:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"><path d="m12 3.2 2.72 5.51 6.08.88-4.4 4.29 1.04 6.06L12 17.08l-5.44 2.86 1.04-6.06-4.4-4.29 6.08-.88L12 3.2Z" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linejoin="round"></path></svg>',
};

/** Star, filled: the active-tab twin of `lgwStar`. */
export const lgwStarFilled: GlassIconDescriptor = {
  kind: "svg",
  svg:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"><path d="m12 3.2 2.72 5.51 6.08.88-4.4 4.29 1.04 6.06L12 17.08l-5.44 2.86 1.04-6.06-4.4-4.29 6.08-.88L12 3.2Z" fill="currentColor" stroke="currentColor" stroke-width="1.65" stroke-linejoin="round"></path></svg>',
};

/** Sun. */
export const lgwSun: GlassIconDescriptor = {
  kind: "svg",
  svg:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="4" stroke="currentColor" stroke-width="1.65"></circle><path d="M12 2.75v2.1M12 19.15v2.1M4.75 12h-2M21.25 12h-2M6.87 6.87 5.4 5.4M18.6 18.6l-1.47-1.47M17.13 6.87 18.6 5.4M5.4 18.6l1.47-1.47" stroke="currentColor" stroke-width="1.65" stroke-linecap="round"></path></svg>',
};

/** Moon. */
export const lgwMoon: GlassIconDescriptor = {
  kind: "svg",
  svg:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"><path d="M19.8 14.3A7.75 7.75 0 0 1 9.7 4.2a7.75 7.75 0 1 0 10.1 10.1Z" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"></path></svg>',
};

/** Document. */
export const lgwFileText: GlassIconDescriptor = {
  kind: "svg",
  svg:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"><path d="M14 3.5H7.5A2.5 2.5 0 0 0 5 6v12a2.5 2.5 0 0 0 2.5 2.5h9A2.5 2.5 0 0 0 19 18V8.5L14 3.5Z" stroke="currentColor" stroke-width="1.65" stroke-linejoin="round"></path><path d="M14 3.5V8.5H19M8.5 12.5h7M8.5 16h5" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"></path></svg>',
};

/** Copy. */
export const lgwCopy: GlassIconDescriptor = {
  kind: "svg",
  svg:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"><rect x="9" y="9" width="11" height="11" rx="2.2" stroke="currentColor" stroke-width="1.7"></rect><path d="M5 15H4.5A2.5 2.5 0 0 1 2 12.5v-8A2.5 2.5 0 0 1 4.5 2h8A2.5 2.5 0 0 1 15 4.5V5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"></path></svg>',
};

/** Check. */
export const lgwCheck: GlassIconDescriptor = {
  kind: "svg",
  svg:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"><path d="M4.5 12.75 9.5 17.75 19.5 6.75" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"></path></svg>',
};

/** Close. */
export const lgwClose: GlassIconDescriptor = {
  kind: "svg",
  svg:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"><path d="M6 6 18 18M18 6 6 18" stroke="currentColor" stroke-width="1.75" stroke-linecap="round"></path></svg>',
};

/** Arrow left. */
export const lgwArrowLeft: GlassIconDescriptor = {
  kind: "svg",
  svg:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"><path d="M19 12H5.5M11 5.5 4.5 12l6.5 6.5" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"></path></svg>',
};

/** Arrow right. */
export const lgwArrowRight: GlassIconDescriptor = {
  kind: "svg",
  svg:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"><path d="M5 12h13.5M13 5.5 19.5 12 13 18.5" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"></path></svg>',
};

/** Arrow up right. */
export const lgwArrowUpRight: GlassIconDescriptor = {
  kind: "svg",
  svg:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"><path d="M7 17 17 7M9 7h8v8" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"></path></svg>',
};

/** Chevron left. */
export const lgwChevronLeft: GlassIconDescriptor = {
  kind: "svg",
  svg:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"><path d="m15 6-6 6 6 6" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"></path></svg>',
};

/** Chevron right. */
export const lgwChevronRight: GlassIconDescriptor = {
  kind: "svg",
  svg:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"><path d="m9 6 6 6-6 6" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"></path></svg>',
};

/** Chevron down. */
export const lgwChevronDown: GlassIconDescriptor = {
  kind: "svg",
  svg:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"><path d="m6 9 6 6 6-6" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"></path></svg>',
};

/** Grip. */
export const lgwGrip: GlassIconDescriptor = {
  kind: "svg",
  svg:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="currentColor"><circle cx="9" cy="6" r="1.6"></circle><circle cx="15" cy="6" r="1.6"></circle><circle cx="9" cy="12" r="1.6"></circle><circle cx="15" cy="12" r="1.6"></circle><circle cx="9" cy="18" r="1.6"></circle><circle cx="15" cy="18" r="1.6"></circle></svg>',
};

/** Lens. */
export const lgwLensMark: GlassIconDescriptor = {
  kind: "svg",
  svg:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none"><rect x="3.25" y="4.75" width="17.5" height="14.5" rx="7.25" stroke="currentColor" stroke-width="1.65"></rect><path d="M8.75 9.25A3.25 3.25 0 0 1 12 7.75h1.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"></path></svg>',
};
