import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { createApp } from "./index.mjs";

async function listen(server, t) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

test("local built site forwards public requests and preserves same-origin restrictions", async t => {
  let posted;
  const permit = "a".repeat(64);
  const backend = await listen(createServer(async (request, response) => {
    response.setHeader("Content-Type", "application/json");
    if (request.url === "/api/careers/verify") {
      assert.equal(request.headers.origin, backend);
      assert.deepEqual(JSON.parse(await new Response(request).text()), { turnstile_token: "fixture" });
      assert.equal(request.headers["x-forwarded-for"], undefined);
      return response.end(JSON.stringify({ permit }));
    }
    if (request.method === "POST") {
      posted = JSON.parse(await new Response(request).text());
      assert.equal(request.headers.origin, backend);
      assert.equal(request.headers["x-careers-permit"], permit);
      response.end(JSON.stringify({ success: true, application_id: "application-fixture", status: "RECEIVED" }));
    } else {
      response.end(JSON.stringify({ items: [] }));
    }
  }), t);
  const origin = await listen(createServer(createApp({ BACKEND_ORIGIN: backend })), t);
  const jobs = await fetch(origin + "/api/careers/jobs");
  assert.deepEqual(await jobs.json(), { items: [] });
  const verify = await fetch(origin + "/api/careers/verify", {
    method: "POST", body: JSON.stringify({ turnstile_token: "fixture" }),
    headers: { Origin: origin, "Content-Type": "application/json", "X-Forwarded-For": "192.0.2.1" },
  });
  assert.deepEqual(await verify.json(), { permit });
  const path = origin + "/api/careers/apply";
  const body = JSON.stringify({ application: { full_name: "Synthetic Test" } });
  const send = origin => fetch(path, { method: "POST", body,
    headers: { Origin: origin, "Content-Type": "application/json", "X-Careers-Permit": permit } });
  assert.equal((await send("https://unrelated.example")).status, 403);
  assert.equal(posted, undefined);
  assert.equal((await send(origin)).status, 200);
  assert.deepEqual(posted, JSON.parse(body));
  assert.equal((await fetch(origin + "/api/admin/users")).status, 404);
});

test("local verification preserves backend validation and reports forwarding failures as JSON", async t => {
  let status = 422;
  const upstream = createServer(async (request, response) => {
    await new Response(request).text();
    if (status === 422) {
      response.writeHead(422, { "Content-Type": "application/json" });
      return response.end('{"success":false,"code":"invalid_request"}');
    }
    if (status === 404) return response.writeHead(404).end();
    response.writeHead(200, { "Content-Type": "text/html" }).end("<html>Unexpected response</html>");
  });
  const backend = await listen(upstream, t);
  const origin = await listen(createServer(createApp({ BACKEND_ORIGIN: backend })), t);
  async function verify(expectedStatus, code) {
    const response = await fetch(`${origin}/api/careers/verify`, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: "{}",
    });
    assert.equal(response.status, expectedStatus);
    assert.match(response.headers.get("Content-Type"), /^application\/json/);
    assert.deepEqual(await response.json(), { success: false, code });
  }

  await verify(422, "invalid_request");
  status = 404;
  await verify(502, "backend_route_missing");
  status = 200;
  await verify(502, "backend_invalid_response");
  await new Promise((resolve, reject) => upstream.close(error => error ? reject(error) : resolve()));
  await verify(502, "backend_unreachable");
});

test("candidate authentication forwarding is portal-only and preserves cookies and CSRF", async t => {
  const seen = [];
  const backend = await listen(createServer(async (request, response) => {
    seen.push({ method: request.method, path: request.url, origin: request.headers.origin,
      cookie: request.headers.cookie, csrf: request.headers["x-csrf-token"] });
    if (request.method === "POST" && request.url === "/api/candidate/session") {
      assert.deepEqual(JSON.parse(await new Response(request).text()), { email: "candidate@example.test", password: "private-pass" });
      response.setHeader("Set-Cookie", "candidate_session=opaque-test-cookie; Path=/; HttpOnly; SameSite=Strict");
      response.writeHead(201, { "Content-Type": "application/json" });
      return response.end(JSON.stringify({ schemaVersion: 1, data: { email: "candidate@example.test", verifiedAt: 1, expiresAt: 2, csrfToken: "csrf-test-value" } }));
    }
    if (request.url === "/api/candidate/application-form") {
      response.writeHead(200, { "Content-Type": "application/json" });
      return response.end(JSON.stringify({ schemaVersion: 1, data: { version: 2, title: {}, sections: [] } }));
    }
    if (request.url === "/api/candidate/account") {
      response.writeHead(200, { "Content-Type": "application/json" });
      return response.end(JSON.stringify({ schemaVersion: 1, data: { email: "candidate@example.test" } }));
    }
    if (request.url === "/api/candidate/account/revoke-sessions") {
      response.setHeader("Set-Cookie", "candidate_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict");
    }
    response.writeHead(204);
    response.end();
  }), t);
  const app = await listen(createServer(createApp({ NODE_ENV: "test", BACKEND_ORIGIN: backend, FOODCOM_SITE_TARGET: "careers-portal" })), t);
  const login = await fetch(`${app}/api/candidate/session`, {
    method: "POST", headers: { Origin: app, "Content-Type": "application/json" },
    body: JSON.stringify({ email: "candidate@example.test", password: "private-pass" }),
  });
  assert.equal(login.status, 201);
  assert.match(login.headers.get("set-cookie") ?? "", /^candidate_session=opaque-test-cookie;/);
  assert.equal(seen[0].origin, app);

  const logout = await fetch(`${app}/api/candidate/session`, {
    method: "DELETE", headers: { Origin: app, Cookie: "candidate_session=opaque-test-cookie", "X-CSRF-Token": "csrf-test-value" },
  });
  assert.equal(logout.status, 204);
  assert.deepEqual(seen[1], { method: "DELETE", path: "/api/candidate/session", origin: app,
    cookie: "candidate_session=opaque-test-cookie", csrf: "csrf-test-value" });

  const publishedForm = await fetch(`${app}/api/candidate/application-form`, {
    headers: { Cookie: "candidate_session=opaque-test-cookie" },
  });
  assert.equal(publishedForm.status, 200);
  assert.deepEqual(seen[2], { method: "GET", path: "/api/candidate/application-form", origin: undefined,
    cookie: "candidate_session=opaque-test-cookie", csrf: undefined });

  const account = await fetch(`${app}/api/candidate/account`, {
    headers: { Cookie: "candidate_session=opaque-test-cookie" },
  });
  assert.equal(account.status, 200);
  assert.equal(account.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(seen[3], { method: "GET", path: "/api/candidate/account", origin: undefined,
    cookie: "candidate_session=opaque-test-cookie", csrf: undefined });
  const revoke = await fetch(`${app}/api/candidate/account/revoke-sessions`, {
    method: "POST", headers: { Origin: app, Cookie: "candidate_session=opaque-test-cookie", "X-CSRF-Token": "csrf-test-value" },
  });
  assert.equal(revoke.status, 204);
  assert.match(revoke.headers.get("set-cookie") ?? "", /Max-Age=0/);
  assert.deepEqual(seen[4], { method: "POST", path: "/api/candidate/account/revoke-sessions", origin: app,
    cookie: "candidate_session=opaque-test-cookie", csrf: "csrf-test-value" });

  const corporate = await listen(createServer(createApp({ NODE_ENV: "test", BACKEND_ORIGIN: backend })), t);
  const hidden = await fetch(`${corporate}/api/candidate/session`);
  assert.equal(hidden.status, 404);
  const corporateForm = await fetch(`${corporate}/api/candidate/application-form`);
  assert.equal(corporateForm.status, 404);
  assert.equal((await fetch(`${corporate}/api/candidate/account`)).status, 404);
  assert.equal(seen.length, 5);
});
