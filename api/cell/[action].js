/**
 * Cell/Live-Link Bearer-token API — the cross-device transport for the SAME deliberate
 * Cell sync contract cell-sync.js already implements same-device via localStorage +
 * BroadcastChannel. Called from the static site (veildaemon.app) using the Supabase
 * access token window.VeilAuth already holds client-side (see lib/cellSync.js's header
 * comment for the full auth-model rationale).
 *
 * Cradlepoint Cell Lobby Model: Cell / Operation / Seat presence are three separate
 * lifecycles that must never impersonate each other (see supabase/migrations/
 * 20260802090000_cell_status_and_seat_status_enums.sql onward, and the architecture plan
 * this pass was built from). Concretely:
 *   - handler_sessions.status (cell_status: open/active_operation/post_operation/closed)
 *     is the LOBBY. Closing it is a separate Handler action (close-cell) from anything
 *     that happens to an Operation, and it never touches a seat row.
 *   - cell_operations.status (operation_status: preparing/active/resolving/suspended/
 *     archived) is the GAME. Archiving one preserves history, delivers final projections,
 *     and moves the Cell to post_operation -- it never disconnects or evicts a seat.
 *   - session_operator_state.seat_status (joined/left/removed) is PRESENCE. Only an
 *     Operator's own explicit `leave` or the Handler's explicit `remove-seat` ever moves a
 *     seat away from 'joined'. CONNECTED/DISCONNECTED are deliberately never persisted here
 *     at all -- they're derived client-side from a Supabase Realtime Presence channel, so a
 *     dropped socket can never write a lobby-membership fact.
 *
 * Routes (all under /api/cell/<action>):
 *   POST create-session          { needlepoint, mission, maxOperators, handlerDisplayName } [Handler]
 *   POST join                    { joinCode, displayName, designation }               [Operator]
 *   GET  state                   ?session=<id>&since=<ISO timestamp>          [Handler or Operator]
 *   POST publish                 operator: { sessionId, patch }
 *                                 handler:  { sessionId, seatPatches: [{seatId, patch}] }
 *   POST leave                   { sessionId }                                        [Operator]
 *   POST remove-seat             { cellId, seatId, reason }                           [Handler]
 *   POST start-operation         { cellId, needlepointId, mission }                   [Handler]
 *   POST sync-operation          { cellId, patch: {sceneState?,clueState?,npcState?,rewardState?} } [Handler]
 *   POST advance-round           { cellId, phase? }                                   [Handler]
 *   POST suspend-operation       { cellId }                                           [Handler]
 *   POST resume-operation        { cellId }                                           [Handler]
 *   POST archive-operation       { cellId, oneShot }                                  [Handler]
 *   POST publish-operation-baseline { operationId, seatId, sheet }                    [Operator]
 *   GET  operation-baseline      ?operationId=<id>&seatId=<id>              [Handler or owning Operator]
 *   POST send-chat               { cellId, text }                          [Handler or Operator]
 *   POST save-cell               { cellId }                                           [Handler]
 *   POST export-snapshot         { cellId }                                           [Handler]
 *   POST import-snapshot         { snapshot, confirmOverwrite }                       [Handler]
 *   POST close-cell              { cellId }                                           [Handler]
 *   GET  list                    (no params -- every Cell the caller owns)              [Handler]
 *   POST rename-cell             { cellId, cellName }                                 [Handler]
 *   GET  operations-history      ?cellId=<id>                              [Handler or Operator]
 *
 * live_state on each session_operator_state row is a flat, ever-merging record shaped
 * like cell-sync.js's own operator-send / handler-projection objects (harmBoxes,
 * stability, loadDeltas, actionEconomy, actionSpend, recoveryResolution, voidMarks,
 * breachPoints, trackLines, handlerNote, ...) — never VeilLink's own separate LiveState
 * type, so a new mechanic never needs "a home" invented for it twice.
 */

const { json } = require("../../lib/cellSync");
const {
  fail,
} = require("../../lib/cell/common");
const {
  handleJoin,
  handleState,
  handlePublish,
  handleLeave,
  handleRemoveSeat,
} = require("../../lib/cell/seats");
const {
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
} = require("../../lib/cell/operations");
const {
  handleCreateSession,
  handleSaveCell,
  handleExportSnapshot,
  handleImportSnapshot,
  handleCloseCell,
  handleListCells,
  handleRenameCell,
} = require("../../lib/cell/cells");
const {
  handleCreateWeave,
  handleListWeaves,
  handleUpdateWeave,
  handleCreateNeedlepoint,
  handleListNeedlepoints,
  handlePublishNeedlepoint,
  handleListNeedlepointOperations,
  handleCreateCellEntity,
  handleListCellEntities,
  handleUpdateCellEntity,
  handlePromoteThread,
  handleListThreads,
  handleUpdateThread,
  handleCreateClue,
  handlePublishClueDraft,
  handleUpdateClueDraft,
  handleListClues,
  handleLinkThreadOperation,
  handleUnlinkThreadOperation,
  handleListOperationThreads,
} = require("../../lib/cell/weave");

function routeAction(req) {
  if (req.query && typeof req.query.action === "string") return req.query.action;
  const path = String(req.url || "").split("?")[0];
  return path.split("/").filter(Boolean).pop() || "";
}

module.exports = async function handler(req, res) {
  if (req.method === "OPTIONS") {
    res.setHeader("Allow", "GET, POST, OPTIONS");
    return json(res, 204, {});
  }
  try {
    const action = routeAction(req);
    if (action === "create-session") return await handleCreateSession(req, res);
    if (action === "join") return await handleJoin(req, res);
    if (action === "state") return await handleState(req, res);
    if (action === "publish") return await handlePublish(req, res);
    if (action === "leave") return await handleLeave(req, res);
    if (action === "remove-seat") return await handleRemoveSeat(req, res);
    if (action === "start-operation") return await handleStartOperation(req, res);
    if (action === "sync-operation") return await handleSyncOperation(req, res);
    if (action === "advance-round") return await handleAdvanceRound(req, res);
    if (action === "suspend-operation") return await handleSuspendOperation(req, res);
    if (action === "resume-operation") return await handleResumeOperation(req, res);
    if (action === "archive-operation") return await handleArchiveOperation(req, res);
    if (action === "publish-operation-baseline") return await handlePublishOperationBaseline(req, res);
    if (action === "operation-baseline") return await handleOperationBaseline(req, res);
    if (action === "send-chat") return await handleSendChat(req, res);
    if (action === "save-cell") return await handleSaveCell(req, res);
    if (action === "export-snapshot") return await handleExportSnapshot(req, res);
    if (action === "import-snapshot") return await handleImportSnapshot(req, res);
    if (action === "close-cell") return await handleCloseCell(req, res);
    if (action === "list") return await handleListCells(req, res);
    if (action === "rename-cell") return await handleRenameCell(req, res);
    if (action === "operations-history") return await handleOperationsHistory(req, res);
    // Weave/Thread/Clue -- merged from api/weave/[action].js on 2026-08-03, see the block
    // comment above handleCreateWeave for why.
    if (action === "create-weave") return await handleCreateWeave(req, res);
    if (action === "list-weaves") return await handleListWeaves(req, res);
    if (action === "update-weave") return await handleUpdateWeave(req, res);
    if (action === "create-needlepoint") return await handleCreateNeedlepoint(req, res);
    if (action === "list-needlepoints") return await handleListNeedlepoints(req, res);
    if (action === "publish-needlepoint") return await handlePublishNeedlepoint(req, res);
    if (action === "list-needlepoint-operations") return await handleListNeedlepointOperations(req, res);
    if (action === "create-cell-entity") return await handleCreateCellEntity(req, res);
    if (action === "list-cell-entities") return await handleListCellEntities(req, res);
    if (action === "update-cell-entity") return await handleUpdateCellEntity(req, res);
    if (action === "promote-thread") return await handlePromoteThread(req, res);
    if (action === "list-threads") return await handleListThreads(req, res);
    if (action === "update-thread") return await handleUpdateThread(req, res);
    if (action === "create-clue") return await handleCreateClue(req, res);
    if (action === "publish-clue-draft") return await handlePublishClueDraft(req, res);
    if (action === "update-clue-draft") return await handleUpdateClueDraft(req, res);
    if (action === "list-clues") return await handleListClues(req, res);
    if (action === "link-thread-operation") return await handleLinkThreadOperation(req, res);
    if (action === "unlink-thread-operation") return await handleUnlinkThreadOperation(req, res);
    if (action === "list-operation-threads") return await handleListOperationThreads(req, res);
    return fail(res, 404, "Unknown Cell route.");
  } catch (error) {
    return fail(res, error.statusCode || 500, error.message || "Cell sync request failed.");
  }
};
