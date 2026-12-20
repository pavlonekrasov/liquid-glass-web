// Same backdrop scenes as apps/web/src/components/LabBackdrops.tsx, built with plain DOM.

export type LabBackdropId = "plasma" | "ribbon" | "grid" | "split";

const RIBBON_STRANDS = [
  { offset: -36, color: "#ff2a6d", width: 16, opacity: 0.95 },
  { offset: -24, color: "#ff7b29", width: 15, opacity: 0.96 },
  { offset: -12, color: "#ffd23f", width: 14, opacity: 0.98 },
  { offset: 0, color: "#3ddc97", width: 14, opacity: 0.95 },
  { offset: 12, color: "#00b4d8", width: 15, opacity: 0.95 },
  { offset: 24, color: "#7209b7", width: 16, opacity: 0.96 },
  { offset: 36, color: "#f72585", width: 14, opacity: 0.92 },
];

export function renderBackdrop(id: LabBackdropId, paused: boolean): HTMLElement {
  if (id === "ribbon") {
    const wrap = document.createElement("div");
    wrap.className = "lab-ribbon";
    wrap.setAttribute("data-lgw-bg-samples", "16,12,56;76,29,149;217,119,6;255,42,109;61,220,151");
    wrap.setAttribute("aria-hidden", "true");
    const paths = RIBBON_STRANDS.map(
      (s) =>
        `<path d="M ${80 + s.offset * 0.4} ${940 + s.offset * 0.6} C ${180 + s.offset * 0.5} ${620 + s.offset}, ${420 + s.offset * 0.7} ${820 + s.offset}, ${540 + s.offset * 0.6} ${540 + s.offset} S ${760 - s.offset * 0.6} ${170 + s.offset}, ${860 + s.offset * 0.5} ${470 + s.offset} S ${1040 + s.offset * 0.6} ${840 + s.offset}, ${1240 + s.offset * 0.5} ${420 + s.offset} S ${1420 + s.offset * 0.4} ${140 + s.offset}, ${1520 + s.offset * 0.3} ${240 + s.offset}" fill="none" stroke="${s.color}" stroke-width="${s.width}" stroke-linecap="round" opacity="${s.opacity}" />`,
    ).join("");
    wrap.innerHTML = `<svg class="lab-ribbon__svg" viewBox="0 0 1440 900" preserveAspectRatio="xMidYMid slice">
      <defs>
        <radialGradient id="lgw-ribbon-bg-1" cx="76%" cy="38%" r="58%">
          <stop offset="0%" stop-color="#d97706" stop-opacity="0.88" />
          <stop offset="48%" stop-color="#4c1d95" stop-opacity="0.72" />
          <stop offset="100%" stop-color="#090724" stop-opacity="1" />
        </radialGradient>
        <radialGradient id="lgw-ribbon-bg-2" cx="20%" cy="22%" r="52%">
          <stop offset="0%" stop-color="#1d2b8f" stop-opacity="0.95" />
          <stop offset="100%" stop-color="#060418" stop-opacity="0" />
        </radialGradient>
        <filter id="lgw-ribbon-shadow" x="-10%" y="-10%" width="120%" height="120%">
          <feDropShadow dx="0" dy="26" stdDeviation="24" flood-color="#050311" flood-opacity="0.58" />
        </filter>
      </defs>
      <rect width="1440" height="900" fill="#090724" />
      <rect width="1440" height="900" fill="url(#lgw-ribbon-bg-1)" />
      <rect width="1440" height="900" fill="url(#lgw-ribbon-bg-2)" />
      <g filter="url(#lgw-ribbon-shadow)">
        ${paths}
        <path d="M 80 940 C 180 620, 420 820, 540 540 S 760 170, 860 470 S 1040 840, 1240 420 S 1420 140, 1520 240" fill="none" stroke="rgba(255,255,255,0.48)" stroke-width="3" />
        <path d="M 94 958 C 194 646, 434 846, 554 566 S 774 196, 874 496 S 1054 866, 1254 446 S 1434 166, 1534 266" fill="none" stroke="rgba(0,0,0,0.34)" stroke-width="4" />
      </g>
    </svg>`;
    return wrap;
  }

  if (id === "plasma") {
    const wrap = document.createElement("div");
    wrap.className = "lab-plasma";
    wrap.setAttribute("aria-hidden", "true");
    const canvas = document.createElement("canvas");
    canvas.className = "lab-plasma__canvas";
    canvas.setAttribute("data-lgw-backdrop", "");
    const vignette = document.createElement("div");
    vignette.className = "lab-plasma__vignette";
    wrap.append(canvas, vignette);

    const ctx = canvas.getContext("2d");
    if (ctx) {
      const W = 200;
      const H = 120;
      canvas.width = W;
      canvas.height = H;
      const img = ctx.createImageData(W, H);
      const data = img.data;
      let t = 1.8;
      const paint = (time: number) => {
        for (let y = 0; y < H; y++) {
          const ny = (y / H) * 2 - 1;
          for (let x = 0; x < W; x++) {
            const nx = ((x / W) * 2 - 1) * 1.6;
            const wx = nx * 1.15 + 0.65 * Math.sin(ny * 2.9 + time * 0.42) + 0.34 * Math.cos(nx * 2.6 - time * 0.28);
            const wy = ny * 1.15 + 0.65 * Math.cos(nx * 2.7 - time * 0.36) + 0.34 * Math.sin(ny * 3.0 + time * 0.32);
            const v1 = Math.sin(wx * 3.8 + wy * 2.4 + time * 0.22);
            const v2 = Math.cos(wx * 2.9 - wy * 3.9 - time * 0.18);
            const v3 = Math.sin(Math.hypot(wx * 1.65, wy * 1.65) * 4.1 - time * 0.3);
            const raw = (v1 + v2 + v3) / 3;
            const ridge = Math.pow(Math.max(0, Math.sin((raw + 0.16) * Math.PI)), 1.75);
            const core = Math.pow(ridge, 2.8);
            const idx = (y * W + x) * 4;
            data[idx] = Math.min(206, Math.round(6 + ridge * 162 + core * 28));
            data[idx + 1] = Math.min(162, Math.round(32 + ridge * 104 + core * 24));
            data[idx + 2] = Math.min(72, Math.round(36 + (1 - ridge) * 14 + ridge * 6));
            data[idx + 3] = 255;
          }
        }
        ctx.putImageData(img, 0, 0);
      };
      paint(t);
      if (!paused && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        let last = performance.now();
        const tick = (now: number) => {
          if (document.hidden) return;
          const elapsed = now - last;
          if (elapsed >= 32) {
            last = now;
            t += Math.min(0.06, elapsed / 1000);
            paint(t);
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }
    }
    return wrap;
  }

  if (id === "split") {
    const wrap = document.createElement("div");
    wrap.className = "lab-split";
    wrap.innerHTML = `
      <div class="lab-split__half lab-split__half--light" data-lgw-surface-bg="true">
        <div class="lab-split__content">
          <span class="lab-split__tag">Light</span>
          <h2>On white</h2>
          <p>Labels go dark. The rim stays visible and the shadow stays soft, with no grey haze.</p>
          <div class="lab-split__bars"><div></div><div></div><div></div></div>
        </div>
      </div>
      <div class="lab-split__half lab-split__half--dark" data-lgw-surface-bg="true">
        <div class="lab-split__content">
          <span class="lab-split__tag">Dark</span>
          <h2>On black</h2>
          <p>Labels go light. The rim catches the light on the top edge without glowing.</p>
          <div class="lab-split__bars"><div></div><div></div><div></div></div>
        </div>
      </div>
      <div class="lab-split__ribbon" aria-hidden="true"></div>
    `;
    return wrap;
  }

  // Default: "grid" (OpticsGridBackdrop)
  const wrap = document.createElement("div");
  wrap.className = "lab-optics-grid";
  wrap.innerHTML = `
    <div class="lab-optics-grid__bands">
      <div class="lab-optics-band lab-optics-band--rulings" data-lgw-bg-samples="255,255,255;214,214,214">
        <span>1 px grid</span>
      </div>
      <div class="lab-optics-band lab-optics-band--checker" data-lgw-bg-samples="24,27,34;243,244,246">
        <span>Checkerboard</span>
      </div>
      <div class="lab-optics-band lab-optics-band--stripes" data-lgw-bg-samples="255,59,48;255,255,255;0,122,255;52,199,89;17,19,24">
        <span>Color bars</span>
      </div>
      <div class="lab-optics-band lab-optics-band--text">
        <p>ABCDEFGHIJKLMNOPQRSTUVWXYZ abcdefghijklmnopqrstuvwxyz 0123456789. Straight lines should bow at the rim, never shear or fold.</p>
      </div>
    </div>
  `;
  return wrap;
}
