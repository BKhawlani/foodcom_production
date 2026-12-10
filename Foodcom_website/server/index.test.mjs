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
  const backend = await listen(createServer(async (request, response) => {
    response.setHeader("Content-Type", "application/json");
    if (request.method === "POST") {
      posted = JSON.parse(await new Response(request).text());
      assert.equal(request.headers.origin, backend);
      response.end(JSON.stringify({ success: true, application_id: "application-fixture", status: "RECEIVED" }));
    } else {
      response.end(JSON.stringify({ items: [] }));
    }
  }), t);
  const origin = await listen(createServer(createApp({ BACKEND_ORIGIN: backend })), t);
  const jobs = await fetch(origin + "/api/careers/jobs");
  assert.deepEqual(await jobs.json(), { items: [] });
  const path = origin + "/api/careers/apply";
  const body = JSON.stringify({ application: { full_name: "Synthetic Test" } });
  const send = origin => fetch(path, { method: "POST", body, headers: { Origin: origin, "Content-Type": "application/json" } });
  assert.equal((await send("https://unrelated.example")).status, 403);
  assert.equal(posted, undefined);
  assert.equal((await send(origin)).status, 200);
  assert.deepEqual(posted, JSON.parse(body));
  assert.equal((await fetch(origin + "/api/admin/users")).status, 404);
});
