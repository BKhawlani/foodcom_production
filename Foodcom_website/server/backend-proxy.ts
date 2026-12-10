const paths = new Map([
  ["/api/careers/config", "GET"], ["/api/careers/jobs", "GET"], ["/api/careers/apply", "POST"],
]);

function error(status: number, code: string) {
  return Response.json({ success: false, code }, { status, headers: { "Cache-Control": "no-store" } });
}

export function backendOrigin(value?: string, local = false) {
  const url = URL.parse(value ?? "");
  const loopback = url && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (!url || value !== url.origin || !(url.protocol === "https:" || (local && loopback && url.protocol === "http:"))) return null;
  return url;
}

export async function proxyCareers(request: Request, origin: URL | null, local = false) {
  const incoming = new URL(request.url);
  const method = paths.get(incoming.pathname);
  if (!method) return error(404, "not_found");
  if (request.method !== method) return error(405, "method_not_allowed");
  if (!origin) return error(503, "not_configured");
  const headers = new Headers({ Accept: "application/json" });
  if (method === "POST") {
    if (request.headers.get("Origin") !== incoming.origin || request.headers.get("Sec-Fetch-Site") === "cross-site") {
      return error(403, "origin");
    }
    headers.set("Origin", local ? origin.origin : incoming.origin);
    for (const name of ["Content-Type", "Content-Length", "Sec-Fetch-Site"]) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }
  }
  try {
    const options = { method, headers, body: request.body, redirect: "error", duplex: "half",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(65_000)]) } as const;
    const response = await fetch(new URL(incoming.pathname, origin), options);
    const output = new Headers({ "Cache-Control": "no-store" });
    for (const name of ["Content-Type", "Retry-After", "X-Request-ID", "X-Content-Type-Options"]) {
      const value = response.headers.get(name);
      if (value) output.set(name, value);
    }
    return new Response(response.body, { status: response.status, headers: output });
  } catch {
    return error(502, "unavailable");
  }
}
