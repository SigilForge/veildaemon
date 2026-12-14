/** Shared helpers for the Cell API handlers. */

const {
  json,
  getBearerToken,
  getAuthedUser,
  restAsUser,
  restJson,
  computeChecksum,
} = require("../cellSync");

const MAX_LIVE_STATE_BYTES = 8000;

const MAX_CAS_ATTEMPTS = 5;

const MAX_CHAT_TEXT_BYTES = 2000;

const SCHEMA_VERSION = 1;

const NON_ARCHIVED_OPERATION_STATUSES = ["preparing", "active", "resolving", "suspended"];

function fail(res, status, message) {
  return json(res, status, { ok: false, error: message });
}

async function requireUser(req, res) {
  const token = getBearerToken(req);
  const user = await getAuthedUser(token);
  if (!user) {
    fail(res, 401, "Authentication required.");
    return null;
  }
  return { token, user };
}

function sanitizePatch(patch) {
  const raw = patch && typeof patch === "object" ? patch : {};
  const size = Buffer.byteLength(JSON.stringify(raw), "utf8");
  if (size > MAX_LIVE_STATE_BYTES) {
    const error = new Error("Sync payload too large.");
    error.statusCode = 413;
    throw error;
  }
  return raw;
}

/** Fetches a Cell, scoped to the caller's own token, 404ing if not visible under RLS. */
async function fetchCell(token, cellId) {
  const response = await restAsUser(token, `/handler_sessions?id=eq.${cellId}&select=*`);
  if (!response.ok) return { error: { status: response.status, message: "Could not read Cell." } };
  const rows = await restJson(response);
  const session = rows && rows[0];
  if (!session) return { error: { status: 404, message: "Cell not found or not visible to this account." } };
  return { session };
}

/** Fetches a Cell the caller must own as Handler, 404ing otherwise -- matches handleClose's
 * existing pattern of baking ownership into the WHERE clause rather than fetch-then-compare. */
async function fetchOwnedCell(token, userId, cellId) {
  const response = await restAsUser(
    token,
    `/handler_sessions?id=eq.${cellId}&handler_user_id=eq.${userId}&select=*`,
  );
  if (!response.ok) return { error: { status: response.status, message: "Could not read Cell." } };
  const rows = await restJson(response);
  const session = rows && rows[0];
  if (!session) return { error: { status: 404, message: "Cell not found or not owned by this account." } };
  return { session };
}

async function fetchOperation(token, operationId) {
  const response = await restAsUser(token, `/cell_operations?id=eq.${operationId}&select=*`);
  if (!response.ok) return { error: { status: response.status, message: "Could not read Operation." } };
  const rows = await restJson(response);
  const operation = rows && rows[0];
  if (!operation) return { error: { status: 404, message: "Operation not found." } };
  return { operation };
}

/** Fetches a Needlepoint the caller must own as Handler (needlepoints_select's RLS is
 * Handler-only until published, so this already can't return a row for a non-owning Handler),
 * scoped to the given Cell -- 404s on a cross-Cell Needlepoint rather than silently ignoring
 * the mismatch. Used by handleStartOperation and the Weave/Thread/Clue handlers below (see
 * handleCreateClue etc.) for the fuller Needlepoint CRUD surface. */
async function fetchNeedlepoint(token, cellId, needlepointId) {
  const response = await restAsUser(token, `/needlepoints?id=eq.${needlepointId}&cell_id=eq.${cellId}&select=*`);
  if (!response.ok) return { error: { status: response.status, message: "Could not read Needlepoint." } };
  const rows = await restJson(response);
  const needlepoint = rows && rows[0];
  if (!needlepoint) return { error: { status: 400, message: "Needlepoint not found, or does not belong to this Cell." } };
  return { needlepoint };
}

/**
 * Compare-and-swap merge of `patch` into one bucket of a seat's live_state. Ports
 * state.ts's applyStatePatch retry loop. `live_state` mirrors the local Cell bus's own
 * two-sided shape -- { operatorSend: {...}, handlerProjection: {...} } -- rather than one
 * flat blob, so freshness/authority logic that already treats Operator sends and Handler
 * projections as distinct, comparably-timestamped things (isHandlerProjectionFresh,
 * late/future-round handling in cell-sync.js) keeps working unchanged for the remote case.
 */
async function casPatchSeat(token, seatId, bucket, patch, actorUserId, actorRole) {
  for (let attempt = 1; attempt <= MAX_CAS_ATTEMPTS; attempt += 1) {
    const readRes = await restAsUser(token, `/session_operator_state?id=eq.${seatId}&seat_status=eq.joined&select=*`);
    if (!readRes.ok) return { ok: false, status: readRes.status, error: "Could not read seat." };
    const rows = await restJson(readRes);
    const row = rows && rows[0];
    if (!row) return { ok: false, status: 404, error: "Seat not found or already left." };

    const before = row.live_state && typeof row.live_state === "object" ? row.live_state : {};
    const beforeBucket = before[bucket] && typeof before[bucket] === "object" ? before[bucket] : {};
    const afterBucket = { ...beforeBucket, ...patch };
    const after = { ...before, [bucket]: afterBucket };
    if (JSON.stringify(before) === JSON.stringify(after)) {
      return { ok: true, row, diffCount: 0 };
    }

    const writeRes = await restAsUser(
      token,
      `/session_operator_state?id=eq.${seatId}&state_version=eq.${row.state_version}`,
      {
        method: "PATCH",
        body: {
          live_state: after,
          state_version: row.state_version + 1,
          last_mutated_by: actorUserId,
          last_mutated_at: new Date().toISOString(),
        },
      },
    );
    if (!writeRes.ok) return { ok: false, status: writeRes.status, error: "Could not write seat." };
    const written = await restJson(writeRes);
    if (written && written.length) {
      await restAsUser(token, "/session_mutations", {
        method: "POST",
        prefer: "return=minimal",
        body: {
          session_id: row.session_id,
          session_operator_state_id: seatId,
          actor_user_id: actorUserId,
          actor_role: actorRole,
          field_path: Object.keys(patch).join(","),
          old_value: before,
          new_value: after,
        },
      });
      return { ok: true, row: written[0], diffCount: Object.keys(patch).length };
    }
    // Lost the compare-and-swap race -- reread and retry with the fresh row.
  }
  return { ok: false, status: 409, error: "Too many concurrent writers for this seat." };
}

async function insertEvent(token, { cellId, operationId, eventType, actorUserId, actorRole, senderName, eventBody }) {
  await restAsUser(token, "/cell_events", {
    method: "POST",
    prefer: "return=minimal",
    body: {
      cell_id: cellId,
      operation_id: operationId || null,
      event_type: eventType,
      actor_user_id: actorUserId,
      actor_role: actorRole,
      sender_name: senderName || "",
      body: eventBody || {},
    },
  });
}

/** Builds the exact checkpoint/export JSON contract (schemaVersion/cellId/operationId/
 * revision/createdAt/createdBy/previousSnapshotId/checksum/cell/operation/roster/
 * eventCursor -- verbatim field names, non-negotiable) and writes it as an immutable
 * cell_checkpoints row. Shared by save-cell, suspend-operation, archive-operation, and
 * export-snapshot -- they differ only in `reason` and whether a status transition
 * accompanies the write. */
async function writeCheckpoint(token, userId, session, operation, reason) {
  const seatsRes = await restAsUser(
    token,
    `/session_operator_state?session_id=eq.${session.id}&select=id,operator_profile_id,owner_user_id,seat_status,operator_profiles(display_name,designation)`,
  );
  const seats = seatsRes.ok ? (await restJson(seatsRes)) || [] : [];
  const roster = seats.map((seat) => ({
    seatId: seat.id,
    operatorProfileId: seat.operator_profile_id,
    displayName: (seat.operator_profiles && seat.operator_profiles.display_name) || "",
    designation: (seat.operator_profiles && seat.operator_profiles.designation) || "",
    seatStatus: seat.seat_status,
    ownerUserId: seat.owner_user_id,
  }));

  const lastEventRes = await restAsUser(
    token,
    `/cell_events?cell_id=eq.${session.id}&select=id,created_at&order=created_at.desc&limit=1`,
  );
  const lastEventRows = lastEventRes.ok ? await restJson(lastEventRes) : null;
  const lastEvent = lastEventRows && lastEventRows[0];

  const priorRes = await restAsUser(
    token,
    `/cell_checkpoints?cell_id=eq.${session.id}&select=id,revision&order=revision.desc&limit=1`,
  );
  const priorRows = priorRes.ok ? await restJson(priorRes) : null;
  const prior = priorRows && priorRows[0];

  const payloadWithoutChecksum = {
    schemaVersion: SCHEMA_VERSION,
    cellId: session.id,
    operationId: operation ? operation.id : null,
    revision: (prior && prior.revision ? prior.revision : 0) + 1,
    createdAt: new Date().toISOString(),
    createdBy: userId,
    previousSnapshotId: (prior && prior.id) || null,
    cell: {
      id: session.id, joinCode: session.join_code, handlerUserId: session.handler_user_id,
      handlerDisplayName: session.handler_display_name, status: session.status,
      activeOperationId: session.active_operation_id, createdAt: session.created_at,
    },
    operation: operation ? {
      id: operation.id, sequence: operation.sequence, needlepointId: operation.needlepoint_id,
      mission: operation.mission, status: operation.status, round: operation.round,
      sceneState: operation.scene_state, clueState: operation.clue_state, npcState: operation.npc_state,
      rewardState: operation.reward_state, startedAt: operation.started_at,
      suspendedAt: operation.suspended_at, archivedAt: operation.archived_at,
    } : null,
    roster,
    eventCursor: lastEvent ? { lastEventId: lastEvent.id, lastEventAt: lastEvent.created_at } : null,
  };
  const checksum = computeChecksum(payloadWithoutChecksum);
  const payload = { ...payloadWithoutChecksum, checksum };

  const insertRes = await restAsUser(token, "/cell_checkpoints", {
    method: "POST",
    body: {
      cell_id: session.id,
      operation_id: operation ? operation.id : null,
      revision: payload.revision,
      reason,
      previous_snapshot_id: payload.previousSnapshotId,
      checksum,
      payload,
      created_by: userId,
    },
  });
  if (!insertRes.ok) {
    const error = (await restJson(insertRes)) || {};
    const wrapped = new Error(error.message || "Could not write checkpoint.");
    wrapped.statusCode = insertRes.status;
    throw wrapped;
  }
  const row = (await restJson(insertRes))[0];
  return { row, payload };
}

// =====================================================================================
// Weave / Thread / Clue — the campaign-continuity layer above the Cell/Operation lobby
// model above. Originally its own sibling file (api/weave/[action].js) so the Handler-
// only-vs-Operator-visible RLS split was visually obvious at the file level; merged into
// this one on 2026-08-03 to stay under the Vercel Hobby plan's 12-Serverless-Function-per-
// deployment cap (see errorCode exceeded_serverless_functions_per_deployment) -- the split
// was a nice-to-have, not a security boundary, since RLS enforces the split either way
// regardless of which file issues the query. Client-side, cell-sync-remote.js's
// authedFetchForWeave now routes through routeRoot "cell" instead of "weave".
//
// Hierarchy: Cell 1:N Weave 1:N Needlepoint 1:N Operation (see
// 20260803140000_cell_operations_needlepoint_id.sql -- there is no cell_operations.weave_id
// column; a Weave is always reached by joining through needlepoint_id).
//
// Confidentiality (all RLS-enforced, not just app-code discipline):
//   - weaves, threads, cell_entities: Handler-only, including SELECT. Never lobby-wide.
//   - needlepoints, weave_clues: Handler-only until an explicit published_at is set, then
//     also readable by seated Operators (needlepoints_select / weave_clues_select).
//   - promote-thread/update-thread never write a cell_events row, even a bare id -- weaves/
//     threads are Handler-only-select, so there is no safe partial disclosure. clue_published
//     and weave_completed DO write one (weave_completed carries only a bare weaveId an
//     Operator token can't resolve to anything; clue_published is safe since weave_clues is
//     already Operator-visible once published).
//
// Routes (all under /api/cell/<action> now, same action names as before the merge):
//   POST create-weave            { cellId, title, summary? }                          [Handler]
//   GET  list-weaves             ?cellId=                                             [Handler]
//   POST update-weave            { cellId, weaveId, patch:{title?,summary?,status?} } [Handler]
//   POST create-needlepoint      { cellId, weaveId, templateId?, title }               [Handler]
//   GET  list-needlepoints       ?cellId=&weaveId=                          [Handler or Operator, RLS-filtered]
//   POST publish-needlepoint     { cellId, weaveId, needlepointId }                    [Handler]
//   GET  list-needlepoint-operations ?cellId=&needlepointId=                [Handler or Operator]
//   POST create-cell-entity      { cellId, kind, name, description? }                  [Handler]
//   GET  list-cell-entities      ?cellId=                                             [Handler]
//   POST update-cell-entity      { cellId, entityId, patch:{...} }                     [Handler]
//   POST promote-thread          { cellId, weaveId, kind, title, notes?, status?,
//                                   relationships?, entityId?, sourceOperationId?, sourceRef? } [Handler]
//   GET  list-threads            ?cellId=&weaveId=                                    [Handler]
//   POST update-thread           { cellId, weaveId, threadId, patch:{...} }            [Handler]
//   POST create-clue              { cellId, weaveId, threadId, title, body,
//                                   sourceOperationId?, sourceNeedlepointId?, sourceRef?, publish? } [Handler]
//   POST publish-clue-draft      { cellId, weaveId, clueId }                           [Handler]
//   POST update-clue-draft       { cellId, weaveId, clueId, patch:{...} }              [Handler]
//   GET  list-clues              ?cellId=&weaveId=                          [Handler or Operator, RLS-filtered]
//   POST link-thread-operation   { cellId, threadId, operationId, note? }              [Handler]
//   POST unlink-thread-operation { cellId, threadId, operationId }                     [Handler]
//   GET  list-operation-threads  ?cellId=&operationId=                                [Handler]
// =====================================================================================

function queryParam(req, key) {
  if (req.query && req.query[key] !== undefined) return String(req.query[key]);
  const url = new URL(req.url || "", "http://localhost");
  return url.searchParams.get(key) || "";
}

module.exports = {
  MAX_LIVE_STATE_BYTES,
  MAX_CAS_ATTEMPTS,
  MAX_CHAT_TEXT_BYTES,
  SCHEMA_VERSION,
  NON_ARCHIVED_OPERATION_STATUSES,
  fail,
  requireUser,
  sanitizePatch,
  fetchCell,
  fetchOwnedCell,
  fetchOperation,
  fetchNeedlepoint,
  casPatchSeat,
  insertEvent,
  writeCheckpoint,
  queryParam,
};
