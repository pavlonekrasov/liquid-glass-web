/**
 * Inline <head> script for SSR (Next.js App Router, Remix, Astro).
 * Stamps [data-lg-refract] before first paint so Chromium Tier 1 masks don't flash.
 * Exported from both `@pavlonekrasov/liquid-glass-web/core` (zero client bundle in Server Components)
 * and `@pavlonekrasov/liquid-glass-web`.
 */
export const CHROMIUM_REFRACT_INIT_SCRIPT =
  "if(typeof navigator!=='undefined'&&navigator.userAgentData)document.documentElement.setAttribute('data-lg-refract','')";
