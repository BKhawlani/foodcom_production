import { existsSync } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { backendOrigin, isPublicApi, localBackendOrigin, proxyPublicApi } from "./backend-proxy.ts";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));

export function createApp(env = process.env) {
  const app = express();
  const local = env.NODE_ENV !== "production" && env.RENDER !== "true";
  const candidatePortal = env.FOODCOM_SITE_TARGET === "careers-portal";
  const backend = backendOrigin(env.BACKEND_ORIGIN ?? (local ? localBackendOrigin : undefined), local);
  app.disable("x-powered-by");
  app.disable("etag");
  app.get("/health", (_request, response) => {
    const ready = existsSync(join(dist, "ar/index.html"));
    response.set("Cache-Control", "no-store").status(ready ? 200 : 503).json({ ok: ready });
  });
  app.use(async (request, response, next) => {
    if (!isPublicApi(request.path, candidatePortal)) return next();
    const host = request.get("host");
    if (!host || /[\s/\\?#@]/.test(host) || (local && !/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host))) {
      return response.status(400).json({ success: false, code: "invalid_request" });
    }
    const signal = new AbortController();
    response.once("close", () => signal.abort());
    const headers = new Headers();
    const candidateAuth = request.path.startsWith("/api/candidate/");
    for (const name of ["Origin", "Content-Type", "Content-Length", "Sec-Fetch-Site", "X-Careers-Permit",
      ...(candidateAuth ? ["Cookie", "X-CSRF-Token"] : [])]) {
      const value = request.get(name);
      if (value) headers.set(name, value);
    }
    const input = new Request(new URL(request.path, `${local ? "http" : "https"}://${host}`), {
      method: request.method, headers, signal: signal.signal,
      ...(["POST", "PUT", "PATCH", "DELETE"].includes(request.method) ? { body: Readable.toWeb(request), duplex: "half" } : {}),
    });
    const result = await proxyPublicApi(input, backend, local, candidatePortal);
    result.headers.forEach((value, name) => { if (name.toLowerCase() !== "set-cookie") response.set(name, value); });
    const setCookies = typeof result.headers.getSetCookie === "function" ? result.headers.getSetCookie() : [];
    if (setCookies.length) response.set("Set-Cookie", setCookies);
    response.status(result.status);
    if (result.body) await pipeline(Readable.fromWeb(result.body), response);
    else response.end();
  });
  app.get("/", (_request, response) => response.redirect(301, "/ar/"));
  app.get("/_redirects", (_request, response) => response.sendStatus(404));
  app.use(express.static(dist, {
    setHeaders(response, path) {
      response.setHeader("X-Content-Type-Options", "nosniff");
      if (path.startsWith(join(dist, "_astro") + sep)) response.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    },
  }));
  app.use((_request, response) => response.sendStatus(404));
  app.use((_error, _request, response, _next) => {
    if (!response.headersSent) response.status(502).json({ success: false, code: "unavailable" });
    else response.destroy();
  });
  return app;
}

if (import.meta.main) {
  const port = Number(process.env.PORT ?? 4321);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("PORT must be a valid TCP port");
  const publicHost = process.env.NODE_ENV === "production" || process.env.RENDER === "true";
  const server = createApp().listen(port, publicHost ? "0.0.0.0" : "127.0.0.1");
  process.once("SIGTERM", () => server.close());
}
