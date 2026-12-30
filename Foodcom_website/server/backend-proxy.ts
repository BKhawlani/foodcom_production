const paths = new Map([
  ["/api/careers/config", "GET"], ["/api/careers/jobs", "GET"], ["/api/careers/apply", "POST"],
  ["/api/careers/verify", "POST"],
  ["/api/contact/config", "GET"], ["/api/contact/submit", "POST"],
]);
const candidateMethods = new Map([
  ["/api/candidate/auth/config", ["GET"]],
  ["/api/candidate/accounts", ["POST"]], ["/api/candidate/email-verification/request", ["POST"]],
  ["/api/candidate/email-verification/confirm", ["POST"]], ["/api/candidate/session", ["POST", "GET", "DELETE"]],
  ["/api/candidate/account", ["GET"]], ["/api/candidate/account/revoke-sessions", ["POST"]],
  ["/api/candidate/application-form", ["GET"]],
  ["/api/candidate/application-drafts", ["POST"]],
  ["/api/candidate/application-drafts/current", ["GET", "PUT", "DELETE"]],
  ["/api/candidate/application-drafts/current/documents", ["GET", "POST", "DELETE"]],
  ["/api/candidate/application-drafts/current/documents/content", ["GET"]],
  ["/api/candidate/application-drafts/current/submit", ["POST"]],
  ["/api/candidate/application", ["GET"]],
  ["/api/candidate/password-recovery", ["POST"]], ["/api/candidate/password-recovery/confirm", ["POST"]],
]);
const candidatePaths = new Set(candidateMethods.keys());
function isCandidatePath(pathname: string) {
  return candidatePaths.has(pathname) || /^\/api\/candidate\/application\/documents\/[A-Za-z0-9_-]{1,128}$/.test(pathname);
}

export function isPublicApi(path: string, candidatePortal = false) {
  const pathname = new URL(path, "http://localhost").pathname;
  return pathname.startsWith("/api/careers/") || pathname.startsWith("/api/contact/") ||
    (candidatePortal && isCandidatePath(pathname));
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

export async function proxyPublicApi(request: Request, origin: URL | null, local = false, candidatePortal = false) {
  const incoming = new URL(request.url);
  const candidateAuth = isCandidatePath(incoming.pathname);
  if (candidateAuth && !candidatePortal) return proxyError(404, "not_found");
  const localVerification = local && incoming.pathname === "/api/careers/verify";
  const method = paths.get(incoming.pathname) ??
    (candidatePortal && isCandidatePath(incoming.pathname) &&
      (candidateMethods.get(incoming.pathname)?.includes(request.method) ||
       /^\/api\/candidate\/application\/documents\/[A-Za-z0-9_-]{1,128}$/.test(incoming.pathname) && request.method === "GET")
      ? request.method : undefined);
  if (!method) return proxyError(404, "not_found");
  if (request.method !== method) return proxyError(405, "method_not_allowed");
  if (!origin) return proxyError(503, "not_configured");
  const headers = new Headers({ Accept: "application/json" });
  if (method !== "GET" && method !== "HEAD") {
    if (request.headers.get("Origin") !== incoming.origin || request.headers.get("Sec-Fetch-Site") === "cross-site") {
      return proxyError(403, "origin");
    }
    headers.set("Origin", local && !candidateAuth ? origin.origin : incoming.origin);
  }
  if (method !== "GET" && method !== "HEAD") {
    for (const name of ["Content-Type", "Content-Length", "Sec-Fetch-Site"]) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }
    const permit = request.headers.get("X-Careers-Permit");
    if (permit && incoming.pathname === "/api/careers/apply") headers.set("X-Careers-Permit", permit);
  }
  if (candidateAuth) {
    for (const name of ["Cookie", "X-CSRF-Token"]) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }
  }
  try {
    const options: RequestInit & { duplex: "half" } = { method, headers, redirect: "error", duplex: "half",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(65_000)]) };
    if (method !== "GET" && method !== "HEAD" && request.body) options.body = request.body;
    const response = await fetch(new URL(incoming.pathname, origin), options);
    if (localVerification) {
      const contentType = response.headers.get("Content-Type")?.split(";", 1)[0]?.trim().toLowerCase();
      if (response.status === 404 || contentType !== "application/json") {
        void response.body?.cancel().catch(() => {});
        return proxyError(502, response.status === 404 ? "backend_route_missing" : "backend_invalid_response");
      }
    }
    const accountRoute = incoming.pathname === "/api/candidate/account" ||
      incoming.pathname === "/api/candidate/account/revoke-sessions";
    const output = new Headers({ "Cache-Control": accountRoute ? "private, no-store" : "no-store" });
    for (const name of ["Content-Type", "Retry-After", "X-Request-ID", "X-Content-Type-Options"]) {
      const value = response.headers.get(name);
      if (value) output.set(name, value);
    }
    if (candidateAuth && typeof response.headers.getSetCookie === "function") {
      for (const cookie of response.headers.getSetCookie()) output.append("Set-Cookie", cookie);
    }
    return new Response(response.body, { status: response.status, headers: output });
  } catch {
    return proxyError(502, localVerification ? "backend_unreachable" : "unavailable");
  }
}
