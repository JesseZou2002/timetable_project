import { readFile } from "node:fs/promises";

/** Only expose the built index and Vite assets, never arbitrary project files. */
export async function serveFrontend(path: string, method: string, root = new URL("../../web-dist/", import.meta.url)): Promise<Response | null> {
  // This file is emitted at dist/http/static.js, hence ../../web-dist/.
  if (path !== "/" && path !== "/index.html" && !path.startsWith("/assets/")) return null;
  if (method !== "GET" && method !== "HEAD") return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
  const asset = path === "/" || path === "/index.html" ? "index.html" : path.slice(1);
  if (asset !== "index.html" && !/^assets\/[\w.-]+$/.test(asset)) return new Response("Not found", { status: 404 });
  try {
    const file = await readFile(new URL(asset, root));
    const type = asset.endsWith(".html") ? "text/html; charset=utf-8" : asset.endsWith(".js") ? "text/javascript; charset=utf-8" : asset.endsWith(".css") ? "text/css; charset=utf-8" : "application/octet-stream";
    return new Response(method === "HEAD" ? null : file, { headers: {
      "Content-Type": type, "X-Content-Type-Options": "nosniff",
      "Cache-Control": asset === "index.html" ? "no-cache" : "public, max-age=31536000, immutable",
    } });
  } catch {
    return new Response(asset === "index.html" ? "Frontend not built. Run npm run build, then restart the server." : "Not found", { status: asset === "index.html" ? 503 : 404 });
  }
}
