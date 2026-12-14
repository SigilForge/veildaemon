/** Cell lobby: create, list, rename, save, export, import, close. */

const {
  json,
  readJsonBody,
  restAsUser,
  restJson,
  generateJoinCode,
  normalizeSeatCap,
  computeChecksum,
  rewardStateUnresolved,
} = require("../cellSync");
const {
  SCHEMA_VERSION,
  fail,
  requireUser,
  fetchOwnedCell,
  fetchOperation,
  fetchNeedlepoint,
  writeCheckpoint,
} = require("./common");

async function handleCreateSession(req, res) {
  if (req.method !== "POST") return fail(res, 405, "Use POST.");
  const auth = await requireUser(req, res);
  if (!auth) return;
  const body = await readJsonBody(req);
  const needlepoint = String(body.needlepoint || "").slice(0, 120);
  const mission = String(body.mission || "").slice(0, 200);
  const maxOperators = normalizeSeatCap(body.maxOperators);
  const handlerDisplayName = String(body.handlerDisplayName || "Handler").trim().slice(0, 80) || "Handler";
  // Handler-facing Cell label ("Monday Group") -- distinct from handlerDisplayName (the
  // Handler's own chat sender name) and needlepoint (a scenario id). Falls back to the
  // needlepoint text, then a generic per-code label, matching the migration's own backfill.
  const cellName = String(body.cellName || needlepoint || "").trim().slice(0, 120);

  for (let attempt = 0; attempt < 8; attempt += 1) {
    const code = generateJoinCode();
    const response = await restAsUser(auth.token, "/handler_sessions", {
      method: "POST",
      body: {
        handler_user_id: auth.user.id,
        join_code: code,
        needlepoint,
        mission,
        max_operators: maxOperators,
        handler_display_name: handlerDisplayName,
        cell_name: cellName || `Untitled Cell — ${code}`,
      },
    });
    if (response.ok) {
      const rows = await restJson(response);
      return json(res, 200, { ok: true, session: rows && rows[0] });
    }
    const error = (await restJson(response)) || {};
    if (error.code !== "23505") {
      return fail(res, response.status, error.message || "Could not create Cell.");
    }
    // join_code unique violation -- try another code
  }
  return fail(res, 500, "Could not allocate a Cell Code.");
}

async function handleSaveCell(req, res) {
  if (req.method !== "POST") return fail(res, 405, "Use POST.");
  const auth = await requireUser(req, res);
  if (!auth) return;
  const body = await readJsonBody(req);
  const cellId = String(body.cellId || "").trim();
  if (!cellId) return fail(res, 400, "cellId is required.");

  const { session, error } = await fetchOwnedCell(auth.token, auth.user.id, cellId);
  if (error) return fail(res, error.status, error.message);
  let operation = null;
  if (session.active_operation_id) {
    const opResult = await fetchOperation(auth.token, session.active_operation_id);
    if (!opResult.error) operation = opResult.operation;
  }

  try {
    const checkpoint = await writeCheckpoint(auth.token, auth.user.id, session, operation, "save_cell");
    return json(res, 200, { ok: true, checkpoint: { id: checkpoint.row.id, revision: checkpoint.payload.revision, createdAt: checkpoint.payload.createdAt } });
  } catch (checkpointError) {
    return fail(res, checkpointError.statusCode || 500, checkpointError.message);
  }
}

async function handleExportSnapshot(req, res) {
  if (req.method !== "POST") return fail(res, 405, "Use POST.");
  const auth = await requireUser(req, res);
  if (!auth) return;
  const body = await readJsonBody(req);
  const cellId = String(body.cellId || "").trim();
  if (!cellId) return fail(res, 400, "cellId is required.");

  const { session, error } = await fetchOwnedCell(auth.token, auth.user.id, cellId);
  if (error) return fail(res, error.status, error.message);
  let operation = null;
  if (session.active_operation_id) {
    const opResult = await fetchOperation(auth.token, session.active_operation_id);
    if (!opResult.error) operation = opResult.operation;
  }

  try {
    const checkpoint = await writeCheckpoint(auth.token, auth.user.id, session, operation, "export");
    return json(res, 200, { ok: true, snapshot: checkpoint.payload });
  } catch (checkpointError) {
    return fail(res, checkpointError.statusCode || 500, checkpointError.message);
  }
}

/** Validates and restores a Cell/Operation snapshot. Always creates a brand-new Cell +
 * Operation with fresh id/join_code, UNLESS the caller already owns the snapshot's cellId
 * and explicitly passes confirmOverwrite -- never silently claims or mutates a Cell the
 * caller doesn't already own. Never fabricates session_operator_state rows -- roster entries
 * restore as plain reference data only; real Operators reattach only by actually rejoining
 * (their existing operator_profiles match on display_name, so the same account rejoining
 * under the same name already reclaims its identity via the ordinary `join` flow). */
async function handleImportSnapshot(req, res) {
  if (req.method !== "POST") return fail(res, 405, "Use POST.");
  const auth = await requireUser(req, res);
  if (!auth) return;
  const body = await readJsonBody(req);
  const snapshot = body.snapshot && typeof body.snapshot === "object" ? body.snapshot : null;
  if (!snapshot) return fail(res, 400, "snapshot is required.");
  if (snapshot.schemaVersion !== SCHEMA_VERSION) return fail(res, 400, `Unsupported snapshot schemaVersion ${snapshot.schemaVersion}.`);

  const { checksum: _omit, ...payloadWithoutChecksum } = snapshot;
  const recomputed = computeChecksum(payloadWithoutChecksum);
  if (recomputed !== snapshot.checksum) {
    return fail(res, 400, "Snapshot checksum does not match -- the file may be corrupted or tampered with.");
  }

  let targetCellId = null;
  if (snapshot.cellId) {
    const existing = await fetchOwnedCell(auth.token, auth.user.id, snapshot.cellId);
    if (!existing.error) {
      if (!body.confirmOverwrite) {
        return fail(res, 409, "A Cell with this ID already exists under your account. Pass confirmOverwrite to proceed.");
      }
      targetCellId = snapshot.cellId;
    }
  }

  let cellRow;
  if (!targetCellId) {
    let created = null;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const code = generateJoinCode();
      const createRes = await restAsUser(auth.token, "/handler_sessions", {
        method: "POST",
        body: {
          handler_user_id: auth.user.id,
          join_code: code,
          // A new Cell has no Needlepoints, so no Operation can come back with it.
          status: snapshot.cell && snapshot.cell.status === "closed" ? "closed" : "open",
          handler_display_name: (snapshot.cell && snapshot.cell.handlerDisplayName) || "Handler",
        },
      });
      if (createRes.ok) {
        created = (await restJson(createRes))[0];
        break;
      }
      const createError = (await restJson(createRes)) || {};
      if (createError.code !== "23505") return fail(res, createRes.status, createError.message || "Could not create Cell.");
    }
    if (!created) return fail(res, 500, "Could not allocate a Cell Code.");
    cellRow = created;
  } else {
    const rows = await restJson(await restAsUser(auth.token, `/handler_sessions?id=eq.${targetCellId}&select=*`));
    cellRow = rows && rows[0];
  }

  let operationRow = null;
  let operationSkipped = null;
  // An Operation must point at a Needlepoint of the target Cell, which only an overwrite has.
  const needlepointId = String((snapshot.operation && snapshot.operation.needlepointId) || "");
  const found = targetCellId && needlepointId
    ? await fetchNeedlepoint(auth.token, cellRow.id, encodeURIComponent(needlepointId))
    : null;
  if (snapshot.operation && (!found || found.error)) {
    operationSkipped = "Operation not restored: its Needlepoint does not exist in this Cell.";
  } else if (snapshot.operation) {
    const seqRes = await restAsUser(auth.token, `/cell_operations?cell_id=eq.${cellRow.id}&select=sequence&order=sequence.desc&limit=1`);
    const seqRows = seqRes.ok ? await restJson(seqRes) : null;
    const nextSequence = ((seqRows && seqRows[0] && seqRows[0].sequence) || 0) + 1;
    const opInsertRes = await restAsUser(auth.token, "/cell_operations", {
      method: "POST",
      body: {
        cell_id: cellRow.id,
        sequence: nextSequence,
        needlepoint_id: needlepointId,
        mission: snapshot.operation.mission || "",
        status: snapshot.operation.status || "preparing",
        round: snapshot.operation.round || 0,
        scene_state: snapshot.operation.sceneState || {},
        clue_state: snapshot.operation.clueState || {},
        npc_state: snapshot.operation.npcState || {},
        reward_state: snapshot.operation.rewardState || {},
        created_by: auth.user.id,
      },
    });
    if (!opInsertRes.ok) {
      const opError = (await restJson(opInsertRes)) || {};
      return fail(res, opInsertRes.status, opError.message || "Could not restore Operation.");
    }
    operationRow = (await restJson(opInsertRes))[0];
    await restAsUser(auth.token, `/handler_sessions?id=eq.${cellRow.id}`, {
        method: "PATCH",
        body: { active_operation_id: operationRow.id },
    });
  }

  return json(res, 200, {
    ok: true,
    cell: cellRow,
    operation: operationRow,
    operationSkipped,
    roster: Array.isArray(snapshot.roster) ? snapshot.roster : [],
  });
}

/**
 * Handler-only: closes the Cell. This is the LOBBY-ending action, entirely separate from
 * anything that happens to an Operation -- it refuses outright if a non-archived Operation
 * still exists (archive-operation must run first), and it never touches a seat row. left_at/
 * seat_status mean "this participant actually left the lobby", a fact about ONE seat decided
 * by that Operator (or the Handler's remove-seat) -- closing the Cell is a fact about the
 * ROOM and must never be forced onto every seat just because the room is done for good.
 */
async function handleCloseCell(req, res) {
  if (req.method !== "POST") return fail(res, 405, "Use POST.");
  const auth = await requireUser(req, res);
  if (!auth) return;
  const body = await readJsonBody(req);
  const cellId = String(body.cellId || body.sessionId || "").trim();
  if (!cellId) return fail(res, 400, "cellId is required.");

  const { session, error } = await fetchOwnedCell(auth.token, auth.user.id, cellId);
  if (error) return fail(res, error.status, error.message);
  if (session.status === "closed") return json(res, 200, { ok: true, session, seats: [] });

  if (session.active_operation_id) {
    const { operation, error: opError } = await fetchOperation(auth.token, session.active_operation_id);
    if (!opError && operation.status !== "archived") {
      return fail(res, 409, "Archive the current Operation before closing the Cell.");
    }
  }

  const seatsRes = await restAsUser(auth.token, `/session_operator_state?session_id=eq.${cellId}&seat_status=eq.joined&select=*`);
  const seats = seatsRes.ok ? (await restJson(seatsRes)) || [] : [];
  const closedAt = new Date().toISOString();

  const closeRes = await restAsUser(auth.token, `/handler_sessions?id=eq.${cellId}`, {
    method: "PATCH",
    body: { status: "closed", closed_at: closedAt },
  });
  if (!closeRes.ok) return fail(res, closeRes.status, "Could not close Cell.");
  const closedRows = await restJson(closeRes);
  return json(res, 200, { ok: true, session: closedRows && closedRows[0], seats });
}

/**
 * Handler-only, account-scoped (no cellId): lists every Cell the caller owns, for the Cells
 * dashboard. Two REST round-trips total regardless of Cell count -- no N+1. RLS already
 * makes `handler_user_id=eq.<uid>` safe and correct (handler_sessions_select's first
 * disjunct); no service-role bypass, no new policy.
 */
async function handleListCells(req, res) {
  if (req.method !== "GET") return fail(res, 405, "Use GET.");
  const auth = await requireUser(req, res);
  if (!auth) return;

  const cellsRes = await restAsUser(
    auth.token,
    `/handler_sessions?handler_user_id=eq.${auth.user.id}` +
      `&select=id,cell_name,join_code,status,max_operators,active_operation_id,handler_display_name,` +
      `created_at,updated_at,closed_at,` +
      `cell_operations!handler_sessions_active_operation_id_fkey(id,sequence,status,round,reward_state,started_at,suspended_at,archived_at,updated_at)` +
      `&order=updated_at.desc`,
  );
  if (!cellsRes.ok) return fail(res, cellsRes.status, "Could not list Cells.");
  const cells = (await restJson(cellsRes)) || [];

  const ids = cells.map((c) => c.id);
  const seatedCounts = {};
  if (ids.length) {
    const idList = ids.join(",");
    const countsRes = await restAsUser(
      auth.token,
      `/session_operator_state?session_id=in.(${idList})&seat_status=eq.joined&select=session_id`,
    );
    if (countsRes.ok) {
      const rows = (await restJson(countsRes)) || [];
      rows.forEach((row) => {
        seatedCounts[row.session_id] = (seatedCounts[row.session_id] || 0) + 1;
      });
    }
  }

  const results = cells.map((cell) => {
    const operation = Array.isArray(cell.cell_operations) ? cell.cell_operations[0] : cell.cell_operations;
    return {
      id: cell.id,
      cellName: cell.cell_name,
      joinCode: cell.join_code,
      status: cell.status,
      maxOperators: cell.max_operators,
      handlerDisplayName: cell.handler_display_name,
      createdAt: cell.created_at,
      updatedAt: cell.updated_at,
      closedAt: cell.closed_at,
      seatedCount: seatedCounts[cell.id] || 0,
      operation: operation
        ? {
            id: operation.id,
            sequence: operation.sequence,
            status: operation.status,
            round: operation.round,
            startedAt: operation.started_at,
            suspendedAt: operation.suspended_at,
            archivedAt: operation.archived_at,
            unresolvedRewards: rewardStateUnresolved(operation.reward_state),
          }
        : null,
    };
  });
  return json(res, 200, { ok: true, cells: results });
}

async function handleRenameCell(req, res) {
  if (req.method !== "POST") return fail(res, 405, "Use POST.");
  const auth = await requireUser(req, res);
  if (!auth) return;
  const body = await readJsonBody(req);
  const cellId = String(body.cellId || "").trim();
  if (!cellId) return fail(res, 400, "cellId is required.");
  const cellName = String(body.cellName || "").trim().slice(0, 120);
  if (!cellName) return fail(res, 400, "cellName is required.");

  const { error } = await fetchOwnedCell(auth.token, auth.user.id, cellId);
  if (error) return fail(res, error.status, error.message);

  const writeRes = await restAsUser(auth.token, `/handler_sessions?id=eq.${cellId}`, {
    method: "PATCH",
    body: { cell_name: cellName },
  });
  if (!writeRes.ok) return fail(res, writeRes.status, "Could not rename Cell.");
  const rows = await restJson(writeRes);
  return json(res, 200, { ok: true, session: rows && rows[0] });
}

module.exports = {
  handleCreateSession,
  handleSaveCell,
  handleExportSnapshot,
  handleImportSnapshot,
  handleCloseCell,
  handleListCells,
  handleRenameCell,
};
