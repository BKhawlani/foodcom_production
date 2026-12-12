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
