import type { GlassIconDescriptor, GlassTabItem } from "@pavlonekrasov/liquid-glass-web";

// `/lab?icons=gradient` draws every icon slot from descriptors, for scripts/verify-icon-slots.mjs.
// Every tab icon defines the same ids ("g" and "c"), and the tab bar draws each icon twice (bar and
// loupe ghost), so a gradient that goes missing anywhere means ids weren't scoped per copy.

const gradientIcon = (from: string, to: string): GlassIconDescriptor => ({
  kind: "svg",
  svg:
    `<svg viewBox="0 0 24 24"><defs>` +
    `<linearGradient id="g" x1="0" y1="0" x2="1" y2="1">` +
    `<stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient>` +
    `<clipPath id="c"><circle cx="12" cy="12" r="10"/></clipPath>` +
    `</defs><rect width="24" height="24" fill="url(#g)" clip-path="url(#c)"/></svg>`,
});

/** Inactive tabs: red to blue. */
export const FIXTURE_IDLE_ICON = gradientIcon("#ff0000", "#0000ff");
/** The active tab: green to magenta, so a glyph swap shows in pixels as well as markup. */
export const FIXTURE_ACTIVE_ICON = gradientIcon("#00ff00", "#ff00ff");

export const FIXTURE_TABS: readonly GlassTabItem[] = ["Home", "Search", "Saved", "Library"].map((label) => ({
  id: label.toLowerCase(),
  label,
  icon: FIXTURE_IDLE_ICON,
  activeIcon: FIXTURE_ACTIVE_ICON,
}));

/** Stroked path glyphs for the orb, switch and slider. */
export const FIXTURE_SEARCH: GlassIconDescriptor = { kind: "path", d: ["M11 4.25a6.75 6.75 0 1 0 0 13.5 6.75 6.75 0 0 0 0-13.5Z", "M16.2 16.2 20.5 20.5"] };
export const FIXTURE_CHECK: GlassIconDescriptor = { kind: "path", d: "M5 12.5 10 17 19 7" };
export const FIXTURE_CROSS: GlassIconDescriptor = { kind: "path", d: ["M6 6l12 12", "M18 6 6 18"] };
export const FIXTURE_QUIET: GlassIconDescriptor = { kind: "path", d: ["M4 9.5h3.5L12 5.5v13l-4.5-4H4z"] };
export const FIXTURE_LOUD: GlassIconDescriptor = { kind: "path", d: ["M4 9.5h3.5L12 5.5v13l-4.5-4H4z", "M15.5 8.5a5 5 0 0 1 0 7", "M18.5 6a8.5 8.5 0 0 1 0 12"] };
