const test = require("node:test");
const assert = require("node:assert");
const { Readable } = require("node:stream");
process.env.UPSTASH_REDIS_REST_URL = "https://redis.example";
process.env.UPSTASH_REDIS_REST_TOKEN = "t";
process.env.REPORT_ADMIN_TOKEN = "admin";
const handler = require("../../api/reports/[action].js");

function redis(t) {
  const data = new Map();
  const urls = [];
  t.mock.method(console, "log", () => {});
  t.mock.method(global, "fetch", async (url, options) => {
    urls.push(String(url));
    const [name, key, value, ...rest] = JSON.parse(options.body);
    await new Promise((resolve) => setImmediate(resolve)); // let concurrent requests interleave
    let result = null;
    if (name === "GET") result = data.get(key) ?? null;
    if (name === "SET" && !(rest.includes("NX") && data.has(key))) { data.set(key, value); result = "OK"; }
    if (name === "DEL") data.delete(key);
    if (name === "INCR") { result = Number(data.get(key) || 0) + 1; data.set(key, result); }
    return Response.json({ result });
  });
  return { data, urls };
}

async function submit(ip, action = "submit") {
  const req = Readable.from([Buffer.from(JSON.stringify({ bestMoment: "x".repeat(1000), detail: "d" }))]);
  Object.assign(req, { method: "POST", headers: { "x-forwarded-for": ip }, query: { action }, url: `/api/reports/${action}` });
  const res = { statusCode: 0, setHeader() {}, end(text) { this.body = JSON.parse(text); } };
  await handler(req, res);
  return res;
}

test("concurrent submissions are all kept, with unique ids, outside the URL", async (t) => {
  const { data, urls } = redis(t);
  const results = await Promise.all([1, 2, 3, 4].map((n) => submit(`10.0.0.${n}`)));
  assert.deepEqual(results.map((r) => r.statusCode), [200, 200, 200, 200]);
  assert.equal(JSON.parse(data.get("veildaemon:after-action-reports")).length, 4);
  assert.equal(new Set(results.map((r) => r.body.id)).size, 4);
  assert.ok(urls.every((url) => url === "https://redis.example"));
});

test("one address cannot flood the store", async (t) => {
  redis(t);
  const codes = [];
  for (let n = 0; n < 11; n += 1) codes.push((await submit("10.9.9.9", "anomaly-submit")).statusCode);
  assert.equal(codes.filter((code) => code === 200).length, 10);
  assert.equal(codes.at(-1), 429);
});
