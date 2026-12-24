import express from "express";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { backendOrigin, isPublicApi, localBackendOrigin, proxyPublicApi, proxyError } from "./server/backend-proxy.ts";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "astro/config";
import { loadEnv } from "vite";
import { company } from "./src/config/company.ts";
import { cp, mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const siteTarget = process.env.FOODCOM_SITE_TARGET ?? "corporate";
if (siteTarget !== "corporate" && siteTarget !== "careers-portal") throw new Error(`Unsupported FOODCOM_SITE_TARGET: ${siteTarget}`);
const isCareersPortal = siteTarget === "careers-portal";
const careersPortalSite = process.env.PUBLIC_CAREERS_PORTAL_URL ?? "http://localhost:4322";
const pdfSource = dirname(require.resolve("pdfjs-dist/package.json"));
const localApi = {
  name: "foodcom-local-careers",
  configureServer(server) {
    const { BACKEND_ORIGIN } = loadEnv(server.config.mode, server.config.envDir, "BACKEND_ORIGIN");
    const backend = backendOrigin(BACKEND_ORIGIN ?? localBackendOrigin, true);
    const pdf = express.Router();
    for (const [route, folder] of [["/", "build"], ["/cmaps", "cmaps"], ["/standard_fonts", "standard_fonts"], ["/wasm", "wasm"], ["/iccs", "iccs"]]) {
      pdf.use(route, express.static(join(pdfSource, folder), { index: false, redirect: false }));
    }
    server.middlewares.use("/_careers/pdfjs", pdf);
    server.middlewares.use(async (request, response, next) => {
      if (!request.url || !isPublicApi(request.url, isCareersPortal)) return next();
      const host = request.headers.host;
      const safeHost = host === `localhost:${request.socket.localPort}` || host === `127.0.0.1:${request.socket.localPort}`;
      if (!safeHost || (request.method !== "GET" && (request.headers.origin !== `http://${host}` ||
          request.headers["sec-fetch-site"] === "cross-site"))) {
        response.writeHead(403, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        response.end(JSON.stringify({ success: false, code: "origin" }));
        return;
      }
      try {
        const abort = new AbortController();
        response.once("close", () => abort.abort());
        const headers = new Headers();
        const candidateAuth = new URL(request.url, `http://${host}`).pathname.startsWith("/api/candidate/");
        const forwardedHeaders = ["origin", "content-type", "content-length", "sec-fetch-site", "x-careers-permit",
          ...(candidateAuth ? ["cookie", "x-csrf-token"] : [])];
        for (const name of forwardedHeaders) {
          const value = request.headers[name];
          if (typeof value === "string") headers.set(name, value);
        }
        const input = new Request(new URL(request.url, `http://${host}`), {
          method: request.method, headers, signal: abort.signal,
          ...(request.method !== "GET" && request.method !== "HEAD" ? { body: Readable.toWeb(request), duplex: "half" } : {}),
        });
        const result = await proxyPublicApi(input, backend, true, isCareersPortal);
        result.headers.forEach((value, key) => { if (key.toLowerCase() !== "set-cookie") response.setHeader(key, value); });
        const setCookies = typeof result.headers.getSetCookie === "function" ? result.headers.getSetCookie() : [];
        if (setCookies.length) response.setHeader("Set-Cookie", setCookies);
        response.statusCode = result.status;
        if (result.body) await pipeline(Readable.fromWeb(result.body), response);
        else response.end();
      } catch {
        if (response.headersSent) response.destroy();
        else {
          const result = proxyError(502, "proxy_error");
          response.writeHead(result.status, Object.fromEntries(result.headers));
          response.end(await result.text());
        }
      }
    });
  },
};

export default defineConfig({
  site: isCareersPortal ? careersPortalSite : company.siteUrl,
  srcDir: isCareersPortal ? "./src/careers-portal" : "./src",
  publicDir: process.env.FOODCOM_PUBLIC_DIR ?? "./public",
  cacheDir: process.env.FOODCOM_ASTRO_CACHE_DIR ?? (isCareersPortal ? "./.astro-careers-portal" : "./.astro"),
  outDir: process.env.FOODCOM_OUT_DIR ?? "./dist",
  output: "static",
  trailingSlash: "always",
  build: { format: "directory" },
  devToolbar: { enabled: false },
  vite: { plugins: [tailwindcss(), localApi],
    define: { "import.meta.env.CMS_PREVIEW": JSON.stringify(process.env.FOODCOM_PREVIEW_MODE === "1"),
      "import.meta.env.CMS_PREVIEW_ID": JSON.stringify(process.env.FOODCOM_PREVIEW_ID ?? "") } },
  integrations: [{
    name: "careers-pdf-assets",
    hooks: {
      "astro:config:setup": ({ command, updateConfig }) => {
        if (command === "dev") updateConfig({ trailingSlash: "ignore" });
      },
      "astro:build:done": async ({ dir }) => {
        if (isCareersPortal) return;
        const require = createRequire(import.meta.url);
        const source = dirname(require.resolve("pdfjs-dist/package.json"));
        const destination = join(fileURLToPath(dir), "_careers", "pdfjs");
        await mkdir(destination, { recursive: true });
        await Promise.all([
          cp(join(source, "build", "pdf.mjs"), join(destination, "pdf.mjs")),
          cp(join(source, "build", "pdf.worker.mjs"), join(destination, "pdf.worker.mjs")),
          ...["LICENSE", "cmaps", "standard_fonts", "wasm", "iccs"].map((asset) =>
            cp(join(source, asset), join(destination, asset), { recursive: true })),
        ]);
      },
    },
  }],
});
