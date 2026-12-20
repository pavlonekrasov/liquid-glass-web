// In-memory React parity oracle for Phase F-2.1 primitives (GlassStage, GlassStage.Chrome,
// GlassContainer, GlassSurface): renders the EXACT same scene, CSS, backdrops and URL query
// parameters as `apps/playground-html` using the built React package (`dist/index.js`), without
// touching `apps/web` or any React component.

import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));

export async function startReactPrimitivesOracle({
  pkgRoot = path.join(root, "packages/liquid-glass-web"),
  playgroundRoot = path.join(root, "apps/playground-html"),
  hostname = "127.0.0.1",
  port = 0,
} = {}) {
  const pkgRequire = createRequire(path.join(pkgRoot, "package.json"));
  const esbuild = createRequire(pkgRequire.resolve("tsup"))("esbuild");

  const distIndex = path.join(pkgRoot, "dist/index.js").replaceAll("\\", "/");
  const backdropsSrc = path.join(playgroundRoot, "src/backdrops.ts").replaceAll("\\", "/");

  const entry = `
import * as React from "react";
import { createRoot } from "react-dom/client";
import { GlassStage, GlassContainer, GlassSurface } from ${JSON.stringify(distIndex)};
import { renderBackdrop } from ${JSON.stringify(backdropsSrc)};

const params = new URLSearchParams(window.location.search);
const engine = params.get("engine") ?? "auto";
const rawBackdrop = params.get("backdrop") ?? "grid";
const backdrop = rawBackdrop === "plasma" || rawBackdrop === "ribbon" || rawBackdrop === "split" ? rawBackdrop : "grid";
const variant = params.get("variant") ?? "regular";
const profile = params.get("profile") ?? "circle";
const paused = params.get("paused") === "1" || params.get("paused") === "true";
const fused = params.get("fused") === "1" || params.get("fused") === "true";
const mergeRadius = Number(params.get("mergeRadius") ?? "22");
const scene = params.get("scene") ?? "lab";

function BackdropHost() {
  const ref = React.useRef(null);
  React.useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.innerHTML = "";
    el.append(renderBackdrop(backdrop, paused));
  }, []);
  return React.createElement("div", { ref, style: { display: "contents" } });
}

function App() {
  const [tier, setTier] = React.useState("");
  React.useEffect(() => {
    const host = document.getElementById("app");
    if (host && tier) host.setAttribute("data-lab-engine", tier);
  }, [tier]);

  if (scene === "nostage") {
    return React.createElement(
      "div",
      { className: "lab-nostage-wrap" },
      React.createElement(GlassSurface, { className: "lab-surface-solo", radius: 24 }, "No stage"),
    );
  }

  const centered = backdrop === "plasma" || backdrop === "ribbon";
  const optics = variant !== "tinted" && backdrop === "grid" ? { edgeRingLight: false } : undefined;
  return React.createElement(
    GlassStage,
    {
      engine,
      variant,
      shapeProfile: profile,
      optics,
      continuousScene: backdrop === "plasma" && !paused,
      sceneKey: backdrop + "-" + (paused ? "p" : "r"),
      sceneClassName: "lab-scene-bg--" + backdrop,
      onTierChange: setTier,
    },
    React.createElement(BackdropHost),
    React.createElement(
      GlassStage.Chrome,
      null,
      React.createElement(
        "div",
        { className: centered ? "lab-chrome-dock lab-chrome-dock--centered" : "lab-chrome-dock" },
        React.createElement(
          GlassContainer,
          { id: "nav", mergeRadius, style: fused ? { gap: "4px" } : undefined },
          React.createElement(GlassSurface, { className: "lab-surface-pill", radius: "999px" }, "Liquid Glass"),
          React.createElement(GlassSurface, { className: "lab-surface-orb", radius: "999px" }, "O"),
        ),
        React.createElement(GlassSurface, { className: "lab-surface-solo", radius: 24 }, "Surface"),
      ),
    ),
  );
}

createRoot(document.getElementById("app")).render(React.createElement(App));
`;

  const bundle = await esbuild.build({
    stdin: { contents: entry, resolveDir: pkgRoot, sourcefile: "oracle.js" },
    bundle: true,
    write: false,
    format: "iife",
    platform: "browser",
    define: { "process.env.NODE_ENV": '"production"' },
    logLevel: "error",
  });
  const js = bundle.outputFiles[0].text;
  const css =
    readFileSync(path.join(pkgRoot, "dist/styles.css"), "utf8") +
    "\n" +
    readFileSync(path.join(playgroundRoot, "src/lab.css"), "utf8");
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>React Primitives Oracle</title><script>
(function(){try{var uad=navigator.userAgentData;var isChromium=Boolean((uad&&Array.isArray(uad.brands)&&uad.brands.some(function(b){return /Chrom|Edge|Opera|Brave/i.test(b.brand);}))||(/\\b(?:Chrome|Chromium|Edg|OPR)\\/\\d/.test(navigator.userAgent)&&!/Firefox|FxiOS/.test(navigator.userAgent)));if(isChromium&&typeof CSS!=="undefined"&&CSS.supports("backdrop-filter","url(#x)")){document.documentElement.setAttribute("data-lg-refract","");}}catch{}})();
</script><style>${css}</style></head><body><div id="app"></div><script src="/oracle.js"></script></body></html>`;

  const server = createServer((req, res) => {
    if (req.url?.startsWith("/oracle.js")) {
      res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" });
      res.end(js);
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(html);
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, hostname, () => {
      const addr = server.address();
      const actualPort = typeof addr === "object" && addr ? addr.port : port;
      resolve({
        server,
        url: `http://${hostname}:${actualPort}`,
        port: actualPort,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}
