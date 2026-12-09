// What Vercel's edge sends a browser in place of Next.js's CDN cache header.
//
// Next.js writes `s-maxage=N` (plus `stale-while-revalidate=M` when the page revalidates) on
// every prerendered page, RSC payload and static metadata route (`getCacheControlHeader` in
// next/dist/server/lib/cache-control.js). Those directives are for a shared cache. Vercel's edge
// consumes them and sends the browser `public, max-age=0, must-revalidate`; a Cache-Control
// without `s-maxage` reaches the browser unchanged. Measured on liquidglass.pavlonekrasov.com on
// 2026-12-09: /, /lab, an RSC prefetch of /, /robots.txt and /icon.svg get the rewrite, and
// /llms.txt keeps its own `public, max-age=3600, stale-while-revalidate=86400`.

export const BROWSER_CACHE_CONTROL = "public, max-age=0, must-revalidate";

const SHARED_CACHE_DIRECTIVE = /(?:^|[\s,])s-maxage\s*=/i;

/** The Cache-Control a browser gets from Vercel for a header Next.js wrote. */
export function edgeCacheControl(value) {
  if (typeof value !== "string" && !Array.isArray(value)) return value;
  const text = Array.isArray(value) ? value.join(", ") : value;
  return SHARED_CACHE_DIRECTIVE.test(text) ? BROWSER_CACHE_CONTROL : value;
}

const isCacheControl = (name) => String(name).toLowerCase() === "cache-control";

function rewriteHeaderList(headers) {
  if (Array.isArray(headers)) {
    // [[name, value], ...] pairs, or Node's flat [name, value, name, value] raw list.
    if (headers.every(Array.isArray)) {
      return headers.map(([name, value]) => [name, isCacheControl(name) ? edgeCacheControl(value) : value]);
    }
    return headers.map((item, i) => (i % 2 === 1 && isCacheControl(headers[i - 1]) ? edgeCacheControl(item) : item));
  }
  if (headers && typeof headers === "object") {
    const out = { ...headers };
    for (const name of Object.keys(out)) if (isCacheControl(name)) out[name] = edgeCacheControl(out[name]);
    return out;
  }
  return headers;
}

/** Make one http.ServerResponse send browsers the Cache-Control Vercel's edge would. */
export function withEdgeCacheControl(res) {
  const setHeader = res.setHeader.bind(res);
  res.setHeader = (name, value) => setHeader(name, isCacheControl(name) ? edgeCacheControl(value) : value);
  const writeHead = res.writeHead.bind(res);
  res.writeHead = (statusCode, ...rest) => {
    const i = typeof rest[0] === "string" ? 1 : 0; // optional statusMessage comes first
    if (rest[i] !== undefined) rest[i] = rewriteHeaderList(rest[i]);
    return writeHead(statusCode, ...rest);
  };
  return res;
}
