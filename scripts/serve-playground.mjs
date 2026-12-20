// serve-playground.mjs: serve a built Vite playground (`apps/playground-html/dist` by default)
// with SPA fallback so `/lab?engine=auto&backdrop=grid&parked=1` resolves cleanly on any port.
//
// Usage:
//   node scripts/serve-playground.mjs --port 3175
//   node scripts/serve-playground.mjs --dir path/to/apps/playground-html/dist --port 3176

import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
};

export function createPlaygroundServer({ dir, hostname = "127.0.0.1", port = 3175 } = {}) {
  const rootDir = path.resolve(
    dir ?? fileURLToPath(new URL("../apps/playground-html/dist", import.meta.url)),
  );
  const indexFile = path.join(rootDir, "index.html");
  if (!existsSync(indexFile)) {
    throw new Error(`No built playground at ${rootDir}. Run pnpm --filter @liquid-glass-web/playground-html build first.`);
  }

  const server = createServer((req, res) => {
    const reqUrl = new URL(req.url ?? "/", `http://${hostname}:${port}`);
    let relPath = decodeURIComponent(reqUrl.pathname).replace(/^\/+/, "");
    if (!relPath || relPath === "lab" || relPath.startsWith("lab/")) relPath = "index.html";
    const resolved = path.resolve(rootDir, relPath);
    const file =
      resolved.startsWith(rootDir) && existsSync(resolved) && statSync(resolved).isFile()
        ? resolved
        : indexFile;
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, {
      "content-type": MIME[ext] ?? "application/octet-stream",
      "cache-control": "no-store",
    });
    res.end(readFileSync(file));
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

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const opt = (name, fallback) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : fallback;
  };
  const dir = opt("--dir", undefined);
  const hostname = opt("--hostname", "127.0.0.1");
  const port = Number(opt("--port", "3175"));
  const srv = await createPlaygroundServer({ dir, hostname, port });
  console.log(`> Playground ready on ${srv.url}`);
}
