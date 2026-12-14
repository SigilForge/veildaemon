const test = require("node:test");
const assert = require("node:assert");
for (const key of ["UPSTASH_REDIS_REST_URL", "KV_REST_API_URL", "VEIL_STREAM_BRIDGE_SOCKET"]) delete process.env[key];
const queue = require("../../lib/alertQueue");
const handler = require("../../api/alerts/[action].js");

async function get(action, query = {}) {
  const res = { statusCode: 0, setHeader() {}, end(body) { this.body = JSON.parse(body); } };
  await handler({ method: "GET", headers: {}, query: { action, ...query }, url: `/api/alerts/${action}` }, res);
  return res;
}

test("caller-supplied timing cannot discard or cut short an alert", async () => {
  await queue.enqueue({ user: "one", createdAt: new Date(Date.now() - 5000).toISOString() });
  const res = await get("current", { client: "card", maxAgeMs: "1", holdMs: "1", minHoldMs: "1" });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.alert.user, "one");
  assert.ok(Date.parse(res.body.expiresAt) - Date.now() > 25000);
});
