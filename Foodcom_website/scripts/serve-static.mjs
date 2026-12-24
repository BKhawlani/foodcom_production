import { createReadStream } from "node:fs";
import { lstat } from "node:fs/promises";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { backendOrigin, isPublicApi, proxyPublicApi } from "../server/backend-proxy.ts";

const project = resolve(fileURLToPath(new URL("..", import.meta.url)));
const root = resolve(project, process.argv[2] ?? "phase5-cms-site");
const rootInfo = await lstat(root);
if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) throw new Error(`Static output must be a real directory: ${root}`);
const port = Number(process.argv[3] ?? process.env.PORT ?? 4338);
const backendValue = process.argv[4] ?? process.env.BACKEND_ORIGIN;
const proxyEnabled = backendValue !== undefined;
const candidatePortal = process.env.FOODCOM_SITE_TARGET === "careers-portal";
const backend = proxyEnabled ? backendOrigin(backendValue, true) : null;
const mime = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json", ".svg": "image/svg+xml", ".webp": "image/webp", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".ico": "image/x-icon", ".woff2": "font/woff2", ".pdf": "application/pdf" };
createServer(async (request, response) => {
  try {
    const url = new URL(request.url ?? "/", `http://${request.headers.host}`);
    if (proxyEnabled && isPublicApi(url.pathname, candidatePortal)) {
      const headers = new Headers();
      const candidateAuth = url.pathname.startsWith("/api/candidate/");
      for (const name of ["Origin", "Content-Type", "Content-Length", "Sec-Fetch-Site", "X-Careers-Permit",
        ...(candidateAuth ? ["Cookie", "X-CSRF-Token"] : [])]) {
        const value = request.headers[name.toLowerCase()];
        if (value) headers.set(name, value);
      }
      const input = new Request(new URL(url.pathname, url.origin), {
        method: request.method,
        headers,
        ...(request.method === "POST" ? { body: Readable.toWeb(request), duplex: "half" } : {}),
      });
      const result = await proxyPublicApi(input, backend, true, candidatePortal);
      const responseHeaders = Object.fromEntries([...result.headers.entries()].filter(([name]) => name.toLowerCase() !== "set-cookie"));
      const setCookies = typeof result.headers.getSetCookie === "function" ? result.headers.getSetCookie() : [];
      if (setCookies.length) responseHeaders["set-cookie"] = setCookies;
      response.writeHead(result.status, responseHeaders);
      if (result.body) await pipeline(Readable.fromWeb(result.body), response);
      else response.end();
      return;
    }
    const decoded = decodeURIComponent(url.pathname);
    let file = resolve(root, `.${decoded}`);
    if (!file.startsWith(`${root}${sep}`)) throw new Error("Path traversal");
    const parts = relative(root, file).split(sep).filter(Boolean);
    let current = root;
    for (const part of parts) {
      current = join(current, part);
      const info = await lstat(current);
      if (info.isSymbolicLink()) throw new Error("Symlinks are not valid static assets");
    }
    if ((await lstat(file)).isDirectory()) file = resolve(file, "index.html");
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error("Not a regular file");
    response.writeHead(200, { "content-type": mime[extname(file)] ?? "application/octet-stream", "content-length": info.size, "x-content-type-options": "nosniff" });
    createReadStream(file).pipe(response);
  } catch {
    if (response.headersSent) {
      response.destroy();
      return;
    }
    response.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("Not found");
  }
}).listen(port, "127.0.0.1", () => console.log(`Serving ${root} at http://127.0.0.1:${port}`));
