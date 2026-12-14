/** Operation lifecycle, baselines, chat and history. */

const crypto = require("crypto");
const {
  json,
  readJsonBody,
  restAsUser,
  restJson,
  computeChecksum,
  rewardStateUnresolved,
  realtimeBroadcast,
} = require("../cellSync");
const {
  MAX_CAS_ATTEMPTS,
  MAX_CHAT_TEXT_BYTES,
  NON_ARCHIVED_OPERATION_STATUSES,
  fail,
  requireUser,
  sanitizePatch,
  fetchCell,
  fetchOwnedCell,
  fetchOperation,
  fetchNeedlepoint,
  insertEvent,
  writeCheckpoint,
} = require("./common");

/** Handler-only: starts a new Operation in this Cell. The partial unique index
 * cell_operations_single_active_idx (only one non-archived Operation per Cell) is the real
 * enforcement -- the status check here is a friendlier pre-check, not the sole guard. */
async function handleStartOperation(req, res) {
  if (req.method !== "POST") return fail(res, 405, "Use POST.");
  const auth = await requireUser(req, res);
  if (!auth) return;
  const body = await readJsonBody(req);
  const cellId = String(body.cellId || "").trim();
  if (!cellId) return fail(res, 400, "cellId is required.");

  const { session, error } = await fetchOwnedCell(auth.token, auth.user.id, cellId);
  if (error) return fail(res, error.status, error.message);
  if (session.status === "closed") return fail(res, 400, "Cell is closed.");
  if (session.status === "active_operation") {
    return fail(res, 409, "An Operation is already active in this Cell -- archive it before starting another.");
  }

  // needlepointId is required -- the free-text needlepoint field this used to accept is
  // retired (see 20260803140000_cell_operations_needlepoint_id.sql): every Operation belongs
  // to exactly one durable Needlepoint now, no code path left that starts one without.
  const needlepointId = String(body.needlepointId || "").trim();
  if (!needlepointId) return fail(res, 400, "needlepointId is required.");
  const { needlepoint, error: needlepointError } = await fetchNeedlepoint(auth.token, cellId, needlepointId);
  if (needlepointError) return fail(res, needlepointError.status, needlepointError.message);
  const mission = String(body.mission || "").slice(0, 200);

  const seqRes = await restAsUser(
    auth.token,
    `/cell_operations?cell_id=eq.${cellId}&select=sequence&order=sequence.desc&limit=1`,
  );
  const seqRows = seqRes.ok ? await restJson(seqRes) : null;
  const nextSequence = ((seqRows && seqRows[0] && seqRows[0].sequence) || 0) + 1;

  const now = new Date().toISOString();
  const insertRes = await restAsUser(auth.token, "/cell_operations", {
    method: "POST",
    body: {
      cell_id: cellId,
      sequence: nextSequence,
      needlepoint_id: needlepointId,
      mission,
      status: "active",
      started_at: now,
      created_by: auth.user.id,
    },
  });
  if (!insertRes.ok) {
    const insertError = (await restJson(insertRes)) || {};
    if (insertError.code === "23505") {
      return fail(res, 409, "An Operation is already active in this Cell -- archive it before starting another.");
    }
    return fail(res, insertRes.status, insertError.message || "Could not start Operation.");
  }
  const operation = (await restJson(insertRes))[0];

  const cellRes = await restAsUser(auth.token, `/handler_sessions?id=eq.${cellId}`, {
    method: "PATCH",
    body: { status: "active_operation", active_operation_id: operation.id },
  });
  if (!cellRes.ok) return fail(res, cellRes.status, "Operation created but could not update Cell status.");
  const cellRows = await restJson(cellRes);

  // Auto-publish the Needlepoint the moment play actually begins -- the natural reveal
  // point (see needlepoints_select's RLS: an Operator can't see it, even its title, until
  // published_at is set). Best-effort/non-blocking: a Handler who wants an earlier reveal
  // already has publish-needlepoint (handlePublishNeedlepoint, below) for that, and a
  // failure here must never block Operation creation itself.
  if (!needlepoint.published_at) {
    await restAsUser(auth.token, `/needlepoints?id=eq.${needlepointId}`, {
      method: "PATCH",
      body: { published_at: now },
    }).catch(() => {});
  }

  // Chat's topic is scoped by (cellId, operationId) -- a seated Operator has no other live
  // signal that a new Operation (and therefore a new chat topic) just began, since they never
  // call start-operation themselves. Reuses the already-live cell_events Realtime subscription
  // (Cell-wide, not Operation-scoped, so reachable regardless of which topic a client is
  // currently on) rather than inventing a separate lifecycle broadcast channel -- same
  // handler_update/body.kind convention suspend/resume already use above.
  await insertEvent(auth.token, {
    cellId, operationId: operation.id, eventType: "handler_update",
    actorUserId: auth.user.id, actorRole: "handler", senderName: session.handler_display_name,
    eventBody: { kind: "operation_started", operationId: operation.id },
  });

  return json(res, 200, { ok: true, operation, session: cellRows && cellRows[0] });
}

/** Handler-only: CAS-merges Handler-authored shared Operation state (scene/clue/npc/reward)
 * into cell_operations -- the server-side authoritative home that never existed before this
 * pass (this state previously lived only in the Handler's own browser localStorage, which is
 * exactly why a Cell could never be reopened from a fresh browser session). */
async function handleSyncOperation(req, res) {
  if (req.method !== "POST") return fail(res, 405, "Use POST.");
  const auth = await requireUser(req, res);
  if (!auth) return;
  const body = await readJsonBody(req);
  const cellId = String(body.cellId || "").trim();
  if (!cellId) return fail(res, 400, "cellId is required.");

  const { session, error } = await fetchOwnedCell(auth.token, auth.user.id, cellId);
  if (error) return fail(res, error.status, error.message);
  if (!session.active_operation_id) return fail(res, 404, "No Operation to sync.");

  const patch = sanitizePatch(body.patch);
  const allowedKeys = ["sceneState", "clueState", "npcState", "rewardState"];
  const columnFor = { sceneState: "scene_state", clueState: "clue_state", npcState: "npc_state", rewardState: "reward_state" };

  for (let attempt = 1; attempt <= MAX_CAS_ATTEMPTS; attempt += 1) {
    const { operation, error: opError } = await fetchOperation(auth.token, session.active_operation_id);
    if (opError) return fail(res, opError.status, opError.message);
    if (operation.status === "archived") return fail(res, 400, "Operation is archived and immutable.");

    const columnPatch = {};
    for (const key of allowedKeys) {
      if (!(key in patch)) continue;
      const column = columnFor[key];
      const before = operation[column] && typeof operation[column] === "object" ? operation[column] : {};
      columnPatch[column] = { ...before, ...patch[key] };
    }
    // round is a direct scalar SET (mirrors the Handler's existing local pressureRound
    // counter exactly), not a merged object -- there is no "before" to shallow-merge into.
    if (Number.isFinite(Number(patch.round))) {
      columnPatch.round = Math.max(0, Math.floor(Number(patch.round)));
    }
    if (!Object.keys(columnPatch).length) return json(res, 200, { ok: true, operation });

    const writeRes = await restAsUser(
      auth.token,
      `/cell_operations?id=eq.${operation.id}&state_version=eq.${operation.state_version}`,
      { method: "PATCH", body: { ...columnPatch, state_version: operation.state_version + 1 } },
    );
    if (!writeRes.ok) return fail(res, writeRes.status, "Could not sync Operation.");
    const written = await restJson(writeRes);
    if (written && written.length) return json(res, 200, { ok: true, operation: written[0] });
    // Lost the CAS race -- reread and retry.
  }
  return fail(res, 409, "Too many concurrent writers for this Operation.");
}

async function handleAdvanceRound(req, res) {
  if (req.method !== "POST") return fail(res, 405, "Use POST.");
  const auth = await requireUser(req, res);
  if (!auth) return;
  const body = await readJsonBody(req);
  const cellId = String(body.cellId || "").trim();
  if (!cellId) return fail(res, 400, "cellId is required.");

  const { session, error } = await fetchOwnedCell(auth.token, auth.user.id, cellId);
  if (error) return fail(res, error.status, error.message);
  if (!session.active_operation_id) return fail(res, 404, "No active Operation.");
  const { operation, error: opError } = await fetchOperation(auth.token, session.active_operation_id);
  if (opError) return fail(res, opError.status, opError.message);
  if (!NON_ARCHIVED_OPERATION_STATUSES.includes(operation.status) || operation.status === "suspended") {
    return fail(res, 409, `Cannot advance round while Operation is ${operation.status}.`);
  }

  const nextRound = (operation.round || 0) + 1;
  const phase = body.phase === "resolving" || body.phase === "active" ? body.phase : null;
  const nextStatus = operation.status === "preparing" ? "active" : (phase || operation.status);
  const patch = { round: nextRound, status: nextStatus, state_version: operation.state_version + 1 };
  if (nextStatus === "resolving" && operation.status !== "resolving") patch.resolving_at = new Date().toISOString();

  const writeRes = await restAsUser(
    auth.token,
    `/cell_operations?id=eq.${operation.id}&state_version=eq.${operation.state_version}`,
    { method: "PATCH", body: patch },
  );
  if (!writeRes.ok) return fail(res, writeRes.status, "Could not advance round.");
  const updated = ((await restJson(writeRes)) || [])[0];
  if (!updated) return fail(res, 409, "The Operation changed while advancing. Try again.");

  await insertEvent(auth.token, {
    cellId, operationId: operation.id, eventType: "round_advanced",
    actorUserId: auth.user.id, actorRole: "handler", senderName: session.handler_display_name,
    eventBody: { round: nextRound },
  });

  return json(res, 200, { ok: true, operation: updated });
}

async function handleSuspendOperation(req, res) {
  if (req.method !== "POST") return fail(res, 405, "Use POST.");
  const auth = await requireUser(req, res);
  if (!auth) return;
  const body = await readJsonBody(req);
  const cellId = String(body.cellId || "").trim();
  if (!cellId) return fail(res, 400, "cellId is required.");

  const { session, error } = await fetchOwnedCell(auth.token, auth.user.id, cellId);
  if (error) return fail(res, error.status, error.message);
  if (!session.active_operation_id) return fail(res, 404, "No active Operation.");
  const { operation, error: opError } = await fetchOperation(auth.token, session.active_operation_id);
  if (opError) return fail(res, opError.status, opError.message);
  if (operation.status !== "active" && operation.status !== "resolving") {
    return fail(res, 409, `Cannot suspend an Operation that is ${operation.status}.`);
  }

  let checkpoint;
  try {
    checkpoint = await writeCheckpoint(auth.token, auth.user.id, session, operation, "suspend_operation");
  } catch (checkpointError) {
    return fail(res, checkpointError.statusCode || 500, checkpointError.message);
  }

  const writeRes = await restAsUser(auth.token, `/cell_operations?id=eq.${operation.id}`, {
    method: "PATCH",
    body: { status: "suspended", suspended_at: new Date().toISOString() },
  });
  if (!writeRes.ok) return fail(res, writeRes.status, "Could not suspend Operation.");
  const updated = (await restJson(writeRes))[0];

  await insertEvent(auth.token, {
    cellId, operationId: operation.id, eventType: "handler_update",
    actorUserId: auth.user.id, actorRole: "handler", senderName: session.handler_display_name,
    eventBody: { kind: "operation_suspended" },
  });

  return json(res, 200, { ok: true, operation: updated, checkpoint: { id: checkpoint.row.id, revision: checkpoint.payload.revision } });
}

async function handleResumeOperation(req, res) {
  if (req.method !== "POST") return fail(res, 405, "Use POST.");
  const auth = await requireUser(req, res);
  if (!auth) return;
  const body = await readJsonBody(req);
  const cellId = String(body.cellId || "").trim();
  if (!cellId) return fail(res, 400, "cellId is required.");

  const { session, error } = await fetchOwnedCell(auth.token, auth.user.id, cellId);
  if (error) return fail(res, error.status, error.message);
  if (!session.active_operation_id) return fail(res, 404, "No Operation to resume.");
  const { operation, error: opError } = await fetchOperation(auth.token, session.active_operation_id);
  if (opError) return fail(res, opError.status, opError.message);
  if (operation.status !== "suspended") return fail(res, 409, `Cannot resume an Operation that is ${operation.status}.`);

  const writeRes = await restAsUser(auth.token, `/cell_operations?id=eq.${operation.id}`, {
    method: "PATCH",
    body: { status: "active" },
  });
  if (!writeRes.ok) return fail(res, writeRes.status, "Could not resume Operation.");
  const updated = (await restJson(writeRes))[0];

  await insertEvent(auth.token, {
    cellId, operationId: operation.id, eventType: "handler_update",
    actorUserId: auth.user.id, actorRole: "handler", senderName: session.handler_display_name,
    eventBody: { kind: "operation_resumed" },
  });

  return json(res, 200, { ok: true, operation: updated });
}

async function handleArchiveOperation(req, res) {
  if (req.method !== "POST") return fail(res, 405, "Use POST.");
  const auth = await requireUser(req, res);
  if (!auth) return;
  const body = await readJsonBody(req);
  const cellId = String(body.cellId || "").trim();
  if (!cellId) return fail(res, 400, "cellId is required.");

  const { session, error } = await fetchOwnedCell(auth.token, auth.user.id, cellId);
  if (error) return fail(res, error.status, error.message);
  if (!session.active_operation_id) return fail(res, 404, "No Operation to archive.");
  const { operation, error: opError } = await fetchOperation(auth.token, session.active_operation_id);
  if (opError) return fail(res, opError.status, opError.message);

  if (operation.status === "archived") {
    return json(res, 200, { ok: true, operation, session, alreadyArchived: true });
  }
  if (rewardStateUnresolved(operation.reward_state)) {
    return fail(res, 409, "Resolve session-end rewards (Mark/Scar, clue, trust) for every seated Operator before archiving.");
  }

  let checkpoint;
  try {
    checkpoint = await writeCheckpoint(auth.token, auth.user.id, session, operation, "archive_operation");
  } catch (checkpointError) {
    return fail(res, checkpointError.statusCode || 500, checkpointError.message);
  }

  const archivedAt = new Date().toISOString();
  const opWriteRes = await restAsUser(auth.token, `/cell_operations?id=eq.${operation.id}`, {
    method: "PATCH",
    body: {
      status: "archived",
      archived_at: archivedAt,
      final_snapshot_id: checkpoint.row.id,
      one_shot: Boolean(body.oneShot),
    },
  });
  if (!opWriteRes.ok) return fail(res, opWriteRes.status, "Could not archive Operation.");
  const updatedOperation = (await restJson(opWriteRes))[0];

  // Cell moves to POST_OPERATION -- seats are never touched here, by design. active_operation_id
  // is deliberately left pointing at the now-archived Operation (not cleared) so `state`'s
  // `operation` field keeps surfacing its final data for reward-review/history during
  // POST_OPERATION; start-operation overwrites it once a new Operation begins.
  const cellWriteRes = await restAsUser(auth.token, `/handler_sessions?id=eq.${cellId}`, {
    method: "PATCH",
    body: { status: "post_operation" },
  });
  if (!cellWriteRes.ok) return fail(res, cellWriteRes.status, "Operation archived but could not update Cell status.");
  const updatedSession = (await restJson(cellWriteRes))[0];

  await insertEvent(auth.token, {
    cellId, operationId: operation.id, eventType: "operation_archived",
    actorUserId: auth.user.id, actorRole: "handler", senderName: session.handler_display_name,
    eventBody: { operationId: operation.id },
  });

  return json(res, 200, {
    ok: true, operation: updatedOperation, session: updatedSession,
    checkpoint: { id: checkpoint.row.id, revision: checkpoint.payload.revision },
  });
}

/** Operator-only: publishes their complete sheet as this Operation's immutable legal
 * baseline. One-shot per (operation_id, seat_id) -- the unique constraint plus the absence
 * of any update/delete RLS policy is what makes this immutable in the literal sense, not an
 * application convention nobody happens to violate. */
async function handlePublishOperationBaseline(req, res) {
  if (req.method !== "POST") return fail(res, 405, "Use POST.");
  const auth = await requireUser(req, res);
  if (!auth) return;
  const body = await readJsonBody(req);
  const operationId = String(body.operationId || "").trim();
  const seatId = String(body.seatId || "").trim();
  if (!operationId || !seatId) return fail(res, 400, "operationId and seatId are required.");
  const sheet = body.sheet && typeof body.sheet === "object" ? body.sheet : null;
  if (!sheet) return fail(res, 400, "sheet is required.");

  const seatRes = await restAsUser(
    auth.token,
    `/session_operator_state?id=eq.${seatId}&owner_user_id=eq.${auth.user.id}&select=id,operator_profile_id`,
  );
  if (!seatRes.ok) return fail(res, seatRes.status, "Could not read seat.");
  const seatRows = await restJson(seatRes);
  const seat = seatRows && seatRows[0];
  if (!seat) return fail(res, 404, "Seat not found or not owned by this account.");

  const checksum = computeChecksum(sheet);
  const insertRes = await restAsUser(auth.token, "/cell_operation_baselines", {
    method: "POST",
    body: {
      operation_id: operationId,
      seat_id: seatId,
      operator_profile_id: seat.operator_profile_id,
      owner_user_id: auth.user.id,
      sheet,
      checksum,
    },
  });
  if (!insertRes.ok) {
    const insertError = (await restJson(insertRes)) || {};
    if (insertError.code === "23505") {
      return fail(res, 409, "A baseline has already been published for this Operation -- baselines are immutable.");
    }
    return fail(res, insertRes.status, insertError.message || "Could not publish baseline.");
  }
  const baseline = (await restJson(insertRes))[0];
  return json(res, 200, { ok: true, baseline });
}

/** GET, Handler or the owning Operator: reads a seat's complete legal sheet for a given
 * Operation. A plain authenticated database read -- works identically whether that Operator
 * is connected, disconnected, or has left, since nothing about it depends on a live
 * connection. */
async function handleOperationBaseline(req, res) {
  if (req.method !== "GET") return fail(res, 405, "Use GET.");
  const auth = await requireUser(req, res);
  if (!auth) return;
  const operationId = String((req.query && req.query.operationId) || "").trim();
  const seatId = String((req.query && req.query.seatId) || "").trim();
  if (!operationId || !seatId) return fail(res, 400, "operationId and seatId are required.");

  const response = await restAsUser(
    auth.token,
    `/cell_operation_baselines?operation_id=eq.${operationId}&seat_id=eq.${seatId}&select=*`,
  );
  if (!response.ok) return fail(res, response.status, "Could not read baseline.");
  const rows = await restJson(response);
  const baseline = rows && rows[0];
  if (!baseline) return fail(res, 404, "No baseline published for this seat yet.");
  return json(res, 200, { ok: true, baseline });
}

async function handleSendChat(req, res) {
  if (req.method !== "POST") return fail(res, 405, "Use POST.");
  const auth = await requireUser(req, res);
  if (!auth) return;
  const body = await readJsonBody(req);
  const cellId = String(body.cellId || "").trim();
  if (!cellId) return fail(res, 400, "cellId is required.");
  const text = String(body.text || "").trim().slice(0, MAX_CHAT_TEXT_BYTES);
  if (!text) return fail(res, 400, "Message text is required.");

  const { session, error } = await fetchCell(auth.token, cellId);
  if (error) return fail(res, error.status, error.message);
  if (session.status === "closed") return fail(res, 400, "Chat is read-only once the Cell is closed.");

  const isHandler = session.handler_user_id === auth.user.id;
  let senderName;
  let actorRole;
  if (isHandler) {
    senderName = session.handler_display_name;
    actorRole = "handler";
  } else {
    const seatRes = await restAsUser(
      auth.token,
      `/session_operator_state?session_id=eq.${cellId}&owner_user_id=eq.${auth.user.id}&seat_status=eq.joined&select=id,operator_profiles(display_name,designation)`,
    );
    const seatRows = seatRes.ok ? await restJson(seatRes) : null;
    const seat = seatRows && seatRows[0];
    if (!seat) return fail(res, 403, "You are not seated in this Cell.");
    const profile = seat.operator_profiles || {};
    senderName = profile.display_name || profile.designation || "Operator";
    actorRole = "operator";
  }

  // Chat is ephemeral to the current Operation, not durable campaign history (see
  // 20260803100000_cell_events_chat_type_deprecated.sql) -- no cell_events row, no
  // Postgres write of any kind for chat content. Delivery is a Realtime Broadcast on a
  // topic scoped by cellId+operationId, so a new Operation (or archiving this one) makes
  // the old topic unreachable without anything needing to be explicitly deleted. `id` is
  // assigned SERVER-side (never client-supplied) so a client can never grief peers' id-keyed
  // dedup maps by reusing an observed message's id.
  const operationId = session.active_operation_id || null;
  const message = {
    id: crypto.randomUUID(),
    cellId,
    operationId,
    senderName,
    actorRole,
    text,
    createdAt: new Date().toISOString(),
  };
  const topic = `cell-chat:${cellId}:${operationId || "lobby"}`;
  await realtimeBroadcast(topic, "chat-message", message);
  return json(res, 200, { ok: true, message });
}

/** Handler or seated Operator: lists a Cell's archived Operations (its prior-session
 * history). RLS (cell_operations_select) already permits this for either role; this action
 * exists purely for Bearer-token transport consistency with the rest of this file. */
async function handleOperationsHistory(req, res) {
  if (req.method !== "GET") return fail(res, 405, "Use GET.");
  const auth = await requireUser(req, res);
  if (!auth) return;
  const cellId = String((req.query && req.query.cellId) || "").trim();
  if (!cellId) return fail(res, 400, "cellId is required.");

  const opsRes = await restAsUser(
    auth.token,
    `/cell_operations?cell_id=eq.${cellId}&status=eq.archived&select=id,sequence,needlepoint_id,needlepoint:needlepoints(title),mission,round,started_at,archived_at,final_snapshot_id&order=sequence.desc`,
  );
  if (!opsRes.ok) return fail(res, opsRes.status, "Could not read Operation history.");
  const operations = (await restJson(opsRes)) || [];
  return json(res, 200, { ok: true, operations });
}

module.exports = {
  handleStartOperation,
  handleSyncOperation,
  handleAdvanceRound,
  handleSuspendOperation,
  handleResumeOperation,
  handleArchiveOperation,
  handlePublishOperationBaseline,
  handleOperationBaseline,
  handleSendChat,
  handleOperationsHistory,
};
