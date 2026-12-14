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

test("callers cannot discard or drain alerts", async () => {
  await queue.enqueue({ user: "one", createdAt: new Date(Date.now() - 5000).toISOString() });

  process.env.ALERT_OVERLAY_TOKEN = "overlay";
  assert.equal((await get("current")).statusCode, 401);
  assert.equal((await get("next", { token: "nope" })).statusCode, 401);

  const res = await get("current", { token: "overlay", maxAgeMs: "1", holdMs: "1" });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.alert.user, "one");

  delete process.env.ALERT_OVERLAY_TOKEN;
  assert.equal((await get("current")).statusCode, 200);
  assert.equal((await get("feed")).statusCode, 404);
});
