import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { request as http } from "node:http";
import { request as https } from "node:https";

const certificate = process.argv[2];
if (!certificate) throw new Error("Pass the local test CA certificate path.");
const ca = await readFile(certificate);
const publicHost = "foodcom-public.test";
const adminHost = "foodcom-admin.test";

function request(host, path, { tls = true, sni = host, method = "GET", body } = {}) {
  return new Promise((resolve, reject) => {
    const headers = { Host: host };
    if (body !== undefined) {
      headers.Origin = `https://${host}`;
      headers["Content-Type"] = "application/json";
      headers["Content-Length"] = Buffer.byteLength(body);
    }
    const options = { hostname: "127.0.0.1", port: tls ? 18443 : 18080, path, method, headers, agent: false };
    const req = (tls ? https : http)(tls ? { ...options, ca, servername: sni } : options, async res => {
      try {
        const chunks = [];
        for await (const chunk of res) chunks.push(chunk);
        resolve({ status: res.statusCode, headers: res.headersDistinct, body: Buffer.concat(chunks).toString() });
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
    req.setTimeout(8000, () => req.destroy(new Error("Local edge request timed out")));
    req.end(body);
  });
}

function security(response, host) {
  const { headers } = response;
  assert.deepEqual(headers["strict-transport-security"], ["max-age=31536000"]);
  assert.deepEqual(headers["x-content-type-options"], ["nosniff"]);
  assert.deepEqual(headers["x-frame-options"], ["DENY"]);
  assert.deepEqual(headers["referrer-policy"], ["no-referrer"]);
  assert.equal(headers["permissions-policy"].length, 1);
  assert.equal(headers["content-security-policy"], undefined);
  const policies = headers["content-security-policy-report-only"];
  assert.equal(policies.length, 1);
  assert.match(policies[0], /frame-ancestors 'none'/);
  assert.equal(policies[0].includes("https://challenges.cloudflare.com"), host === publicHost);
  assert.doesNotMatch(policies[0], /'unsafe-eval'/);
  assert.doesNotMatch(headers.server?.join(" ") ?? "", /nginx\//i);
}

for (const [host, path, assetFolder] of [[publicHost, "/en/careers/", "_astro"], [adminHost, "/login", "assets"]]) {
  const html = await request(host, path);
  assert.equal(html.status, 200);
  security(html, host);
  if (host === adminHost) assert.deepEqual(html.headers["cache-control"], ["no-store"]);
  const asset = html.body.match(new RegExp(`/(?:${assetFolder})/[^"'<>\\s]+`))?.[0];
  assert.ok(asset);
  const staticResponse = await request(host, asset);
  assert.equal(staticResponse.status, 200);
  assert.deepEqual(staticResponse.headers["cache-control"], ["public, max-age=31536000, immutable"]);
  security(staticResponse, host);
  for (const hidden of ["/.env", `/${assetFolder}/.git/config`, "/export.sql"]) {
    const denied = await request(host, hidden);
    assert.equal(denied.status, 404);
    security(denied, host);
  }
}

for (const [host, path, status] of [
  [publicHost, "/api/careers/config", 503],
  [publicHost, "/api/contact/config", 503],
  [publicHost, "/api/admin/inquiries", 404],
  [publicHost, "/api/admin/users", 404],
  [adminHost, "/api/dashboard/session", 401],
  [adminHost, "/api/dashboard/resumes/fixture/content?disposition=inline", 401],
  [adminHost, "/api/dashboard/resumes/fixture/content?disposition=attachment", 401],
  [adminHost, "/api/admin/users", 401],
  [adminHost, "/api/careers/config", 404],
  [adminHost, "/api/contact/config", 404],
  [adminHost, "/api/admin/inquiries", 401],
]) {
  const response = await request(host, path);
  assert.equal(response.status, status);
  assert.deepEqual(response.headers["cache-control"], ["private, no-store"]);
  security(response, host);
}

for (const path of ["/api/careers/verify", "/api/careers/apply", "/api/contact/submit"]) {
  const closed = await request(publicHost, path, { method: "POST", body: "{}" });
  assert.equal(closed.status, 503);
  assert.deepEqual(JSON.parse(closed.body), { success: false, code: "closed" });
  assert.deepEqual(closed.headers["cache-control"], ["private, no-store"]);
  security(closed, publicHost);
}

const redirect = await request(publicHost, "/en/careers/", { tls: false });
assert.equal(redirect.status, 308);
assert.deepEqual(redirect.headers.location, [`https://${publicHost}/en/careers/`]);
await assert.rejects(request("unknown.test", "/", { tls: false }), { code: "ECONNRESET" });
assert.equal((await request(adminHost, "/", { sni: publicHost })).status, 421);
console.log("Local edge headers, cache controls, private route isolation, and hostname handling passed.");
