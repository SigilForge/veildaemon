/** Seat presence: join, publish, leave, remove, state. */

const {
  json,
  readJsonBody,
  restAsUser,
  restAsService,
  restJson,
} = require("../cellSync");
const {
  fail,
  requireUser,
  sanitizePatch,
  fetchCell,
  fetchOwnedCell,
  casPatchSeat,
} = require("./common");

async function findOperatorProfile(auth, displayName) {
  const response = await restAsUser(
    auth.token,
    `/operator_profiles?owner_user_id=eq.${auth.user.id}&display_name=eq.${encodeURIComponent(displayName)}&select=*&limit=1`,
  );
  if (!response.ok) return null;
  const rows = await restJson(response);
  return (rows && rows[0]) || null;
}

async function createOperatorProfile(auth, displayName, designation) {
  const response = await restAsUser(auth.token, "/operator_profiles", {
    method: "POST",
    body: { owner_user_id: auth.user.id, display_name: displayName, designation },
  });
  if (!response.ok) return null;
  const rows = await restJson(response);
  return (rows && rows[0]) || null;
}

async function handleJoin(req, res) {
  if (req.method !== "POST") return fail(res, 405, "Use POST.");
  const auth = await requireUser(req, res);
  if (!auth) return;
  const body = await readJsonBody(req);
  const code = String(body.joinCode || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
  if (code.length !== 6) return fail(res, 400, "Cell Code must be 6 characters.");
  const displayName = String(body.displayName || "Operator").trim().slice(0, 80) || "Operator";
  const designation = String(body.designation || "").trim().slice(0, 40);

  // Service-role lookup: an unseated Operator can't SELECT handler_sessions by code
  // under RLS yet -- this is the one deliberate, narrow exception (see lib/cellSync.js).
  // A Cell only accepts new joins while it's not closed -- OPEN/ACTIVE_OPERATION/
  // POST_OPERATION can all still be joined (a recurring table's new player can join
  // between Operations too).
  const sessionRes = await restAsService(`/handler_sessions?join_code=eq.${code}&status=neq.closed&select=*`);
  if (!sessionRes.ok) return fail(res, 502, "Could not resolve Cell Code.");
  const sessionRows = await restJson(sessionRes);
  const session = sessionRows && sessionRows[0];
  if (!session) return fail(res, 404, "No open Cell for that code.");

  // Look at this account's seats before the cap: a seated Operator reconnecting needs no free
  // slot, and a removed one stays out even under a new Operator name.
  const ownRes = await restAsUser(
    auth.token,
    `/session_operator_state?session_id=eq.${session.id}&owner_user_id=eq.${auth.user.id}&select=*`,
  );
  if (!ownRes.ok) return fail(res, 502, "Could not read your seat.");
  const ownSeats = (await restJson(ownRes)) || [];
  if (ownSeats.some((row) => row.seat_status === "removed")) {
    return fail(res, 403, "The Handler removed this account from the Cell.");
  }

  let profile = await findOperatorProfile(auth, displayName);
  const existing = profile && ownSeats.find((row) => row.operator_profile_id === profile.id);
  if (existing && existing.seat_status === "joined") {
    return json(res, 200, { ok: true, session, seat: existing, profile });
  }

  if (session.max_operators != null) {
    const countRes = await restAsService(
      `/session_operator_state?session_id=eq.${session.id}&seat_status=eq.joined&select=id`,
      { headers: { Prefer: "count=exact" }, method: "GET" },
    );
    const range = countRes.headers.get("content-range") || "";
    const count = Number(range.split("/")[1] || 0);
    if (Number.isFinite(count) && count >= session.max_operators) {
      return fail(res, 409, `Cell is full (Handler set a ${session.max_operators}-Operator cap).`);
    }
  }

  if (!profile) profile = await createOperatorProfile(auth, displayName, designation);
  if (!profile) return fail(res, 500, "Could not resolve Operator identity.");

  // Identity stub, not a real send: sourceId/name/operatorKey only, deliberately no
  // harmBoxes/stability/sentAt. This is what lets the Handler's seat-matching (matches by
  // sourceId/name against a prior Operator send -- see pushHandlerProjections in
  // cell-sync-remote.js) find this seat from the moment of joining, instead of silently
  // finding nothing until the Operator's first deliberate Send to Cell. The absence of
  // sentAt is also the signal the Handler-visible seat roster uses to distinguish "joined,
  // no real state yet" from "has actually sent."
  const identityKey = designation || displayName;
  const joinIdentityStub = { operatorSend: { sourceId: identityKey, name: displayName, operatorKey: identityKey } };

  // Service role: the join code and cap are enforced here, and the database refuses a user
  // token that tries to seat itself directly (see the seat guard migration).
  const seatRes = existing
    ? await restAsService(`/session_operator_state?id=eq.${existing.id}`, {
        method: "PATCH",
        body: { left_at: null, seat_status: "joined", last_mutated_by: auth.user.id },
      })
    : await restAsService("/session_operator_state", {
        method: "POST",
        body: {
          session_id: session.id,
          operator_profile_id: profile.id,
          owner_user_id: auth.user.id,
          seat_status: "joined",
          live_state: joinIdentityStub,
          last_mutated_by: auth.user.id,
        },
      });

  if (!seatRes.ok) {
    const error = (await restJson(seatRes)) || {};
    return fail(res, seatRes.status, error.message || "Could not join Cell.");
  }
  const seatRows = await restJson(seatRes);
  return json(res, 200, { ok: true, session, seat: seatRows && seatRows[0], profile });
}

async function handleState(req, res) {
  if (req.method !== "GET") return fail(res, 405, "Use GET.");
  const auth = await requireUser(req, res);
  if (!auth) return;
  const sessionId = String((req.query && req.query.session) || "").trim();
  if (!sessionId) return fail(res, 400, "session is required.");
  const since = String((req.query && req.query.since) || "").trim();

  const { session, error } = await fetchCell(auth.token, sessionId);
  if (error) return fail(res, error.status, error.message);

  // RLS naturally scopes this: the Handler's own token sees every joined seat, an
  // Operator's token only ever sees their own row (is_session_operator's seat_status='joined'
  // filter -- see migration 20260802120000). seat_status=eq.joined only applies for the
  // Handler's own multi-seat roster view (so left/removed seats drop out of the live
  // roster list) -- an Operator reading their OWN seat is scoped by RLS alone, regardless
  // of seat_status, since a departed Operator's own audit/history read is a separate
  // concern from the Handler's live roster.
  const isHandler = session.handler_user_id === auth.user.id;
  const seatsRes = await restAsUser(
    auth.token,
    `/session_operator_state?session_id=eq.${sessionId}${isHandler ? "&seat_status=eq.joined" : ""}&select=*,operator_profiles(display_name,designation)`,
  );
  if (!seatsRes.ok) return fail(res, seatsRes.status, "Could not read seats.");
  const seats = (await restJson(seatsRes)) || [];

  let operation = null;
  if (session.active_operation_id) {
    // Embeds the Needlepoint's own weave_id/title -- single FK path (needlepoint_id), no
    // disambiguation needed. RLS on the embedded needlepoints row applies independently: an
    // Operator only gets a non-null `needlepoint` here once the Handler has published it
    // (needlepoints_select), which is what lets operator.js derive "this Operation's Weave"
    // to fetch published Clues for, without a dedicated lookup endpoint.
    const opRes = await restAsUser(
      auth.token,
      `/cell_operations?id=eq.${session.active_operation_id}&select=*,needlepoint:needlepoints(weave_id,title,published_at)`,
    );
    if (opRes.ok) {
      const opRows = await restJson(opRes);
      operation = (opRows && opRows[0]) || null;
    }
  }

  let latestCheckpoint = null;
  const checkpointRes = await restAsUser(
    auth.token,
    `/cell_checkpoints?cell_id=eq.${sessionId}&select=id,operation_id,revision,reason,created_at&order=revision.desc&limit=1`,
  );
  if (checkpointRes.ok) {
    const rows = await restJson(checkpointRes);
    latestCheckpoint = (rows && rows[0]) || null;
  }

  const eventsFilter = since
    ? `&created_at=gt.${encodeURIComponent(since)}&order=created_at.asc&limit=200`
    : `&order=created_at.desc&limit=50`;
  const eventsRes = await restAsUser(auth.token, `/cell_events?cell_id=eq.${sessionId}${eventsFilter}`);
  let recentEvents = eventsRes.ok ? (await restJson(eventsRes)) || [] : [];
  if (!since) recentEvents = recentEvents.slice().reverse();

  return json(res, 200, { ok: true, session, seats, operation, latestCheckpoint, recentEvents });
}

async function handlePublish(req, res) {
  if (req.method !== "POST") return fail(res, 405, "Use POST.");
  const auth = await requireUser(req, res);
  if (!auth) return;
  const body = await readJsonBody(req);
  const sessionId = String(body.sessionId || "").trim();
  if (!sessionId) return fail(res, 400, "sessionId is required.");

  const { session, error } = await fetchCell(auth.token, sessionId);
  if (error) return fail(res, error.status, error.message);
  if (session.status === "closed") return fail(res, 400, "Cell is closed.");
  const isHandler = session.handler_user_id === auth.user.id;

  if (isHandler) {
    const seatPatches = Array.isArray(body.seatPatches) ? body.seatPatches : [];
    if (!seatPatches.length) return fail(res, 400, "seatPatches must be a non-empty array.");
    const results = [];
    for (const entry of seatPatches.slice(0, 32)) {
      const seatId = String(entry && entry.seatId || "").trim();
      if (!seatId) continue;
      const patch = sanitizePatch(entry.patch);
      const result = await casPatchSeat(auth.token, seatId, "handlerProjection", patch, auth.user.id, "handler");
      results.push({ seatId, ...result });
    }
    return json(res, 200, { ok: true, results });
  }

  // Operator: only ever patches their own seat.
  const seatRes = await restAsUser(
    auth.token,
    `/session_operator_state?session_id=eq.${sessionId}&owner_user_id=eq.${auth.user.id}&seat_status=eq.joined&select=id`,
  );
  if (!seatRes.ok) return fail(res, seatRes.status, "Could not find your seat.");
  const seatRows = await restJson(seatRes);
  const seat = seatRows && seatRows[0];
  if (!seat) return fail(res, 404, "You are not seated in this Cell.");

  const patch = sanitizePatch(body.patch);
  const result = await casPatchSeat(auth.token, seat.id, "operatorSend", patch, auth.user.id, "operator");
  if (!result.ok) return fail(res, result.status || 500, result.error || "Could not sync.");
  return json(res, 200, { ok: true, seat: result.row });
}

async function handleLeave(req, res) {
  if (req.method !== "POST") return fail(res, 405, "Use POST.");
  const auth = await requireUser(req, res);
  if (!auth) return;
  const body = await readJsonBody(req);
  const sessionId = String(body.sessionId || "").trim();
  if (!sessionId) return fail(res, 400, "sessionId is required.");

  const response = await restAsUser(
    auth.token,
    `/session_operator_state?session_id=eq.${sessionId}&owner_user_id=eq.${auth.user.id}&seat_status=eq.joined`,
    { method: "PATCH", body: { left_at: new Date().toISOString(), seat_status: "left" } },
  );
  if (!response.ok) return fail(res, response.status, "Could not leave Cell.");
  const rows = await restJson(response);
  return json(res, 200, { ok: true, seat: rows && rows[0] });
}

/** Handler-only: removes a seated Operator from the Cell. Distinct from `leave` (that
 * Operator's own voluntary departure) -- both land on the same seat_status='left'-adjacent
 * outcome ('removed' here) but with a real audit trail (removed_by/removed_reason) of who
 * ended the seat and why, which a plain left_at timestamp alone could never distinguish. */
async function handleRemoveSeat(req, res) {
  if (req.method !== "POST") return fail(res, 405, "Use POST.");
  const auth = await requireUser(req, res);
  if (!auth) return;
  const body = await readJsonBody(req);
  const cellId = String(body.cellId || "").trim();
  const seatId = String(body.seatId || "").trim();
  if (!cellId || !seatId) return fail(res, 400, "cellId and seatId are required.");
  const reason = String(body.reason || "").trim().slice(0, 300);

  const { error } = await fetchOwnedCell(auth.token, auth.user.id, cellId);
  if (error) return fail(res, error.status, error.message);

  const response = await restAsUser(
    auth.token,
    `/session_operator_state?id=eq.${seatId}&session_id=eq.${cellId}&seat_status=eq.joined`,
    {
      method: "PATCH",
      body: {
        left_at: new Date().toISOString(),
        seat_status: "removed",
        removed_by: auth.user.id,
        removed_reason: reason,
      },
    },
  );
  if (!response.ok) return fail(res, response.status, "Could not remove seat.");
  const rows = await restJson(response);
  const seat = rows && rows[0];
  if (!seat) return fail(res, 404, "Seat not found or already departed.");
  return json(res, 200, { ok: true, seat });
}

module.exports = {
  findOperatorProfile,
  createOperatorProfile,
  handleJoin,
  handleState,
  handlePublish,
  handleLeave,
  handleRemoveSeat,
};
