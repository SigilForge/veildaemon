const test = require("node:test");
const assert = require("node:assert");
const { Readable } = require("node:stream");
Object.assign(process.env, { SUPABASE_URL: "https://db.example", SUPABASE_ANON_KEY: "anon", SUPABASE_SERVICE_ROLE_KEY: "service" });
const handler = require("../../api/cell/[action].js");

// Fake Supabase: `tables` answers by "METHOD table"; every REST call is recorded.
function supabase(t, tables) {
  const calls = [];
  t.mock.method(global, "fetch", async (url, options = {}) => {
    if (String(url).includes("/auth/v1/user")) return Response.json({ id: "user-1" });
    const { pathname, search } = new URL(url);
    const table = pathname.split("/").pop();
    const method = options.method || "GET";
    const call = { table, method, query: decodeURIComponent(search), body: options.body && JSON.parse(options.body), service: options.headers.apikey === "service" };
    calls.push(call);
    const answer = tables[`${method} ${table}`];
    const rows = typeof answer === "function" ? answer(call) : answer || [];
    return rows instanceof Response ? rows : Response.json(rows, { headers: { "content-range": `0-0/${rows.length}` } });
  });
  return calls;
}

async function call(action, { body, query = {} } = {}) {
  const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
  Object.assign(req, { method: body ? "POST" : "GET", headers: { authorization: "Bearer user-token" }, query: { action, ...query }, url: `/api/cell/${action}` });
  const res = { statusCode: 0, setHeader() {}, end(text) { this.body = JSON.parse(text); } };
  await handler(req, res);
  return res;
}

const join = () => call("join", { body: { joinCode: "ABC123", displayName: "Vex" } });
const cell = { id: "cell-1", handler_user_id: "gm", join_code: "ABC123", status: "open", max_operators: 1, active_operation_id: "op-1" };
const profile = { id: "profile-1" };
const seat = (seat_status) => ({ id: "seat-1", operator_profile_id: "profile-1", seat_status, live_state: { handlerProjection: { harmBoxes: 2 } } });
const joinTables = (seats) => ({
  "GET handler_sessions": [cell],
  "GET operator_profiles": [profile],
  "GET session_operator_state": (c) => (c.service ? [{ id: "other" }] : seats),
  "PATCH session_operator_state": [seat("joined")],
});

test("a removed Operator cannot rejoin, even under a new name", async (t) => {
  const calls = supabase(t, { ...joinTables([seat("removed")]), "GET operator_profiles": [] });
  assert.equal((await join()).statusCode, 403);
  assert.equal(calls.filter((c) => c.method !== "GET").length, 0);
});

test("an already seated Operator reconnects to a full Cell", async (t) => {
  supabase(t, joinTables([seat("joined")]));
  assert.equal((await join()).statusCode, 200);
});

test("a full Cell still refuses someone new", async (t) => {
  supabase(t, joinTables([]));
  assert.equal((await join()).statusCode, 409);
});

test("rejoining after leaving keeps live_state and writes with the service role", async (t) => {
  const calls = supabase(t, { ...joinTables([seat("left")]), "GET handler_sessions": [{ ...cell, max_operators: null }] });
  assert.equal((await join()).statusCode, 200);
  const write = calls.find((c) => c.method === "PATCH");
  assert.equal(write.body.seat_status, "joined");
  assert.equal("live_state" in write.body, false);
  assert.equal(write.service, true);
});

test("advance-round refuses to overwrite a newer Operation", async (t) => {
  const calls = supabase(t, {
    "GET handler_sessions": [cell],
    "GET cell_operations": [{ id: "op-1", status: "active", round: 1, state_version: 4 }],
    "PATCH cell_operations": [],
  });
  assert.equal((await call("advance-round", { body: { cellId: "cell-1" } })).statusCode, 409);
  assert.match(calls.find((c) => c.method === "PATCH").query, /state_version=eq\.4/);
  assert.equal(calls.some((c) => c.table === "cell_events"), false);
});

test("operations-history asks only for columns that exist", async (t) => {
  const calls = supabase(t, { "GET cell_operations": [] });
  assert.equal((await call("operations-history", { query: { cellId: "cell-1" } })).statusCode, 200);
  const { query } = calls[0];
  assert.match(query, /needlepoint_id,needlepoint:needlepoints\(title\)/);
  assert.doesNotMatch(query, /[=,]needlepoint,/);
});

const { computeChecksum } = require("../../lib/cellSync");
const snapshot = (extra = {}) => {
  const data = { schemaVersion: 1, cellId: "cell-1", cell: { status: "active_operation" }, operation: { needlepointId: "np-1", status: "active" }, ...extra };
  return { ...data, checksum: computeChecksum(data) };
};

test("import into a new Cell says the Operation was not restored", async (t) => {
  const calls = supabase(t, { "GET handler_sessions": [], "POST handler_sessions": [{ id: "cell-2" }] });
  const res = await call("import-snapshot", { body: { snapshot: snapshot() } });
  assert.equal(res.statusCode, 200);
  assert.ok(res.body.operationSkipped);
  assert.equal(calls.find((c) => c.method === "POST").body.status, "open");
});

test("import fails loudly when the Operation insert fails", async (t) => {
  supabase(t, {
    "GET handler_sessions": [cell],
    "GET needlepoints": [{ id: "np-1" }],
    "POST cell_operations": () => Response.json({ message: "nope" }, { status: 400 }),
  });
  assert.equal((await call("import-snapshot", { body: { snapshot: snapshot(), confirmOverwrite: true } })).statusCode, 400);
});
