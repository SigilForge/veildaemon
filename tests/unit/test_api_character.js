const test = require("node:test");
const assert = require("node:assert");
const { Readable } = require("node:stream");
const handler = require("../../api/character.js");

async function call(headers) {
  const req = Readable.from([Buffer.from(JSON.stringify({ messages: [{ role: "system", content: "x" }, { role: "user", content: "y" }] }))]);
  Object.assign(req, { method: "POST", socket: {}, headers: { "x-relay-request": "character-v1", origin: "https://relay.example", host: "relay.example", ...headers } });
  const res = { statusCode: 0, setHeader() {}, end(body) { this.body = JSON.parse(body); } };
  await handler(req, res);
  return res;
}

test("same-origin headers alone never reach OpenAI", async (t) => {
  process.env.OPENAI_API_KEY = "test";
  let calls = 0;
  t.mock.method(global, "fetch", async () => { calls += 1; return { ok: false, status: 500, headers: { get: () => null } }; });
  t.mock.method(console, "error", () => {});

  delete process.env.RELAY_ACCESS_TOKEN;
  assert.equal((await call({})).statusCode, 503);
  process.env.RELAY_ACCESS_TOKEN = "secret";
  assert.equal((await call({})).statusCode, 401);
  assert.equal((await call({ authorization: "Bearer wrong" })).statusCode, 401);
  assert.equal(calls, 0);
  assert.equal((await call({ authorization: "Bearer secret" })).statusCode, 502);
  assert.equal(calls, 1);
});
