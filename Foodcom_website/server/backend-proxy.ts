const paths = new Map([
  ["/api/careers/config", "GET"], ["/api/careers/jobs", "GET"], ["/api/careers/apply", "POST"],
  ["/api/careers/verify", "POST"],
  ["/api/contact/config", "GET"], ["/api/contact/submit", "POST"],
]);

export function isPublicApi(path: string) {
  return path.startsWith("/api/careers/") || path.startsWith("/api/contact/");
}

export const localBackendOrigin = "http://localhost:8000";

export function proxyError(status: number, code: string) {
  return Response.json({ success: false, code }, { status, headers: { "Cache-Control": "no-store" } });
}

export function backendOrigin(value?: string, local = false) {
  const url = URL.parse(value ?? "");
  if (!url || value !== url.origin) return null;
  if (local && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return null;
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) return null;
  return url;
}

export async function proxyPublicApi(request: Request, origin: URL | null, local = false) {
  const incoming = new URL(request.url);
  const localVerification = local && incoming.pathname === "/api/careers/verify";
  const method = paths.get(incoming.pathname);
  if (!method) return proxyError(404, "not_found");
  if (request.method !== method) return proxyError(405, "method_not_allowed");
  if (!origin) return proxyError(503, "not_configured");
  const headers = new Headers({ Accept: "application/json" });
  if (method === "POST") {
    if (request.headers.get("Origin") !== incoming.origin || request.headers.get("Sec-Fetch-Site") === "cross-site") {
      return proxyError(403, "origin");
    }
    headers.set("Origin", local ? origin.origin : incoming.origin);
    for (const name of ["Content-Type", "Content-Length", "Sec-Fetch-Site", "X-Careers-Permit"]) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }
  }
  try {
    const options = { method, headers, body: request.body, redirect: "error", duplex: "half",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(65_000)]) } as const;
    const response = await fetch(new URL(incoming.pathname, origin), options);
    if (localVerification) {
      const contentType = response.headers.get("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase();
      if (response.status === 404 || contentType !== "application/json") {
        void response.body?.cancel().catch(() => {});
        return proxyError(502, response.status === 404 ? "backend_route_missing" : "backend_invalid_response");
      }
    }
    const output = new Headers({ "Cache-Control": "no-store" });
    for (const name of ["Content-Type", "Retry-After", "X-Request-ID", "X-Content-Type-Options"]) {
      const value = response.headers.get(name);
      if (value) output.set(name, value);
    }
    return new Response(response.body, { status: response.status, headers: output });
  } catch {
    return proxyError(502, localVerification ? "backend_unreachable" : "unavailable");
  }
}
