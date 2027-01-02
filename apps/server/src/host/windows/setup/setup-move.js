// Move Life (Windows setup UI): onboarding fork (two equal cards only when a backup is found, quiet link otherwise),
// filling L-and-computers visual + ticking stage list driven by real helper progress, resting screen, leave flow,
// restore flow with active-elsewhere guidance/auto-refresh, and the list of what is left to reconnect after it.
// Follows the owner's locked picks of 25 Dec 2026 (`docs/design/2026-12-25-move-life/README.md`).

import SETUP_CATALOG from "./setup-catalog.js";
import {
  activeElsewhereOn,
  effectiveMoveMode,
  isMoveDone,
  isMoveSourceActiveElsewhere,
  selectedMoveSource,
} from "./setup-move-render.js";

export {
  effectiveMoveMode,
  formatSavedAt,
  isMoveDone,
  isMoveSourceActiveElsewhere,
  movePageHtml,
  selectedMoveSource,
  stageListHtml,
  welcomeMoveHtml,
} from "./setup-move-render.js";

/**
 * @typedef {import("./setup-move-render.js").MoveLine} MoveLine
 * @typedef {import("./setup-move-render.js").MoveSummary} MoveSummary
 * @typedef {import("./setup-move-render.js").MoveSource} MoveSource
 * @typedef {import("./setup-move-render.js").MoveUiState} MoveUiState
 * @typedef {import("./setup-move-render.js").MoveStages} MoveStages
 * @typedef {{
 *   S: MoveUiState,
 *   command: (
 *     args: string[],
 *     input?: string,
 *     onLine?: (line: string) => void, signal?: AbortSignal
 *   ) => Promise<{ code: number, error?: string, out: string }>,
 *   draw: () => void,
 *   finish: () => void,
 *   readApp: () => Promise<void>,
 *   readScreen?: () => Promise<void>,
 *   readState: (quick?: boolean) => Promise<void>,
 *   shownStep?: () => string
 * }} MoveActionDeps
 */

/** @type {{ moveStages?: MoveStages }} */
const CATALOG = SETUP_CATALOG;

const ACTIVE_POLL_MS = 4000;

/**
 * Parses a streamed progress line (`{"type":"progress","stage":...,"phase":...,"label":...}`).
 * @param {string} line
 * @returns {{ label: string, phase: string, stage: number } | null}
 */
export function parseMoveProgressLine(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) {
    return null;
  }
  try {
    const parsed = /** @type {Record<string, unknown>} */ (JSON.parse(trimmed));
    if (
      parsed.type === "progress" &&
      typeof parsed.stage === "number" &&
      typeof parsed.phase === "string" &&
      typeof parsed.label === "string"
    ) {
      return {
        label: parsed.label,
        phase: parsed.phase,
        stage: parsed.stage,
      };
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Parses the final JSON reply from `move` stdout (ignoring any earlier progress lines).
 * @param {string} out
 * @returns {Record<string, unknown> | MoveSource[] | null}
 */
export function parseMoveJson(out) {
  const trimmed = out.trim();
  if (trimmed === "") {
    return null;
  }
  try {
    const parsed = /** @type {unknown} */ (JSON.parse(trimmed));
    if (Array.isArray(parsed)) {
      return /** @type {MoveSource[]} */ (parsed);
    }
    if (typeof parsed === "object" && parsed !== null) {
      return /** @type {Record<string, unknown>} */ (parsed);
    }
  } catch {
    // Multi-line NDJSON stream: scan backwards for the final non-progress JSON reply.
  }
  const lines = trimmed.split("\n");
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = (lines[i] ?? "").trim();
    if (!line.startsWith("{") && !line.startsWith("[")) {
      continue;
    }
    try {
      const parsed = /** @type {unknown} */ (JSON.parse(line));
      if (Array.isArray(parsed)) {
        return /** @type {MoveSource[]} */ (parsed);
      }
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        /** @type {Record<string, unknown>} */ (parsed).type !== "progress"
      ) {
        return /** @type {Record<string, unknown>} */ (parsed);
      }
    } catch {
      continue;
    }
  }
  return null;
}

/**
 * Creates the Windows Move Life actions wired to `command`, `readApp`, `readState`, `draw`.
 * @param {MoveActionDeps} deps
 */
export function createMoveActions({
  command,
  draw,
  finish,
  readApp,
  readScreen,
  readState,
  S,
  shownStep,
}) {
  /** @type {ReturnType<typeof setTimeout> | null} */
  let pollTimer = null;
  let discoverInFlight = false;

  function stopPoll() {
    if (pollTimer !== null) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  }

  function shouldPollNow() {
    return (
      (shownStep?.() ?? S.current) === "move" &&
      effectiveMoveMode(S) === "arrive" &&
      (S.moveBusy ?? "") === "" &&
      isMoveSourceActiveElsewhere(S)
    );
  }

  const isListShown = () =>
    (shownStep?.() ?? S.current) === "move" &&
    effectiveMoveMode(S) === "restored" &&
    (S.moveBusy ?? "") === "";

  /** The list as it stands: what they reconnected ticks by itself. A failed read keeps the last one. */
  async function readList() {
    const r = await command(["move", "summary"]);
    if (r.code !== 0) {
      return;
    }
    const read = parseMoveJson(r.out);
    const isList =
      read !== null && !Array.isArray(read) && Array.isArray(read.lines);
    if (!isList && r.out.trim() !== "null") {
      return;
    }
    // Life kept nothing of the move: that is said, never taken for done.
    const summary = /** @type {MoveSummary} */ (
      isList
        ? read
        : {
            brought: "Your memory came with it.",
            lines: [
              { id: "rest", name: "What else you used", state: "unknown" },
            ],
          }
    );
    if (JSON.stringify(summary) !== JSON.stringify(S.moveSummary)) {
      S.moveSummary = summary;
      draw();
    }
  }

  function showList() {
    S.moveMode = "restored";
    S.current = "move";
    S.explicitStep = "move";
    sessionStorage.setItem("step", "move");
    sessionStorage.setItem("explicitStep", "move");
    draw();
    void readList().finally(syncPoll);
  }

  function syncPoll() {
    if (isListShown()) {
      pollTimer ??= setTimeout(() => {
        pollTimer = null;
        if (isListShown()) {
          void readList().finally(syncPoll);
        }
      }, ACTIVE_POLL_MS);
      return;
    }
    if (!shouldPollNow()) {
      stopPoll();
      return;
    }
    if (pollTimer !== null || discoverInFlight) {
      return;
    }
    pollTimer = setTimeout(() => {
      pollTimer = null;
      if (!shouldPollNow()) {
        return;
      }
      void discover(S.moveFolder, { silent: true });
    }, ACTIVE_POLL_MS);
  }

  function discoverParked() {
    const repo = S.settings?.backup?.repository;
    if (repo !== undefined && repo !== "")
      void discover(repo, { silent: true });
  }

  function leaveArrive() {
    if ((S.moveBusy ?? "") !== "") {
      return;
    }
    stopPoll();
    S.moveError = "";
    S.moveErrorCode = "";
    S.moveStageDetail = "";
    if (S.app?.moveParked === true) {
      S.moveMode = "resting";
      discoverParked();
      draw();
      return;
    }
    S.moveMode = undefined;
    S.explicitStep = "";
    S.current = "computer";
    sessionStorage.removeItem("explicitStep");
    sessionStorage.setItem("step", "computer");
    draw();
  }

  /**
   * @param {string | undefined} [extraFolder]
   * @param {{ silent?: boolean }} [opts]
   */
  async function discover(extraFolder, { silent = false } = {}) {
    if (
      discoverInFlight ||
      S.moveBusy === "discovering" ||
      S.moveBusy === "preparing" ||
      S.moveBusy === "restoring"
    ) {
      return;
    }
    discoverInFlight = true;
    if (!silent) {
      S.moveBusy = "discovering";
      S.moveError = "";
      S.moveErrorCode = "";
      draw();
    }
    try {
      const args =
        typeof extraFolder === "string" && extraFolder.trim().length > 0
          ? ["move", "discover", extraFolder.trim()]
          : ["move", "discover"];
      const r = silent
        ? await command(args, undefined, undefined, AbortSignal.timeout(5000))
        : await command(args);
      const parsed = r.code === 0 ? parseMoveJson(r.out) : null;
      const list = Array.isArray(parsed) ? parsed : null;
      let changed =
        list !== null &&
        JSON.stringify(list) !== JSON.stringify(S.moveSources ?? []);
      if (list !== null) {
        S.moveSources = list;
        if (S.moveFolder === undefined && list.length > 0) {
          const [first] = list;
          S.moveFolder = first.folder;
        }
        const selected = selectedMoveSource(S);
        if (
          S.moveErrorCode === "active_elsewhere" &&
          !activeElsewhereOn(selected)
        ) {
          S.moveError = "";
          S.moveErrorCode = "";
          changed = true;
        }
      }
      S.moveSourcesLoaded = true;
      if (!silent || changed) {
        draw();
      }
    } finally {
      discoverInFlight = false;
      if (!silent) {
        S.moveBusy = "";
        draw();
      }
      syncPoll();
    }
  }

  /** @param {string} line */
  function handleProgressLine(line) {
    const progress = parseMoveProgressLine(line);
    if (progress === null) {
      return;
    }
    S.moveStage = progress.stage;
    S.moveStageDetail = progress.label;
    draw();
  }

  async function prepare() {
    stopPoll();
    S.moveBusy = "preparing";
    S.moveError = "";
    S.moveErrorCode = "";
    S.moveStage = 0;
    S.moveStageDetail = "";
    draw();
    try {
      const r = await command(
        ["move", "prepare", "--progress"],
        undefined,
        handleProgressLine
      );
      const parsed = parseMoveJson(r.out);
      const data = parsed !== null && !Array.isArray(parsed) ? parsed : null;
      if (r.code !== 0 || data?.ok !== true) {
        S.moveError =
          typeof data?.error === "string"
            ? data.error
            : (r.error ?? "Life couldn’t prepare this PC to move.");
        S.moveErrorCode = typeof data?.code === "string" ? data.code : "";
        S.moveStageDetail = "";
        return;
      }
      S.moveStage = CATALOG.moveStages?.leave?.length ?? S.moveStage;
      S.moveStageDetail = "";
      S.moveMode = "resting";
      await readApp();
    } finally {
      S.moveBusy = "";
      draw();
    }
  }

  async function resume() {
    stopPoll();
    S.moveBusy = "resuming";
    S.moveError = "";
    S.moveErrorCode = "";
    draw();
    try {
      const r = await command(["move", "resume"]);
      const parsed = parseMoveJson(r.out);
      const data = parsed !== null && !Array.isArray(parsed) ? parsed : null;
      if (r.code !== 0 || data?.ok !== true) {
        S.moveError =
          typeof data?.error === "string"
            ? data.error
            : (r.error ?? "Life couldn’t resume on this PC.");
        S.moveErrorCode = typeof data?.code === "string" ? data.code : "";
        discoverParked();
        return;
      }
      await readApp();
      await readState();
      S.moveMode = undefined;
      S.explicitStep = "";
      S.current = "pair";
      sessionStorage.removeItem("explicitStep");
      sessionStorage.setItem("step", "pair");
    } finally {
      S.moveBusy = "";
      draw();
    }
  }

  async function restore(takeover = false) {
    const folder = (S.moveFolder ?? "").trim();
    const key = (S.moveKey ?? "").trim();
    if (folder === "" || key === "") {
      return;
    }
    stopPoll();
    S.moveBusy = "restoring";
    S.moveError = "";
    S.moveErrorCode = "";
    S.moveStage = 0;
    S.moveStageDetail = "";
    draw();
    try {
      const args = takeover
        ? ["move", "restore", folder, "--key-stdin", "--progress", "--takeover"]
        : ["move", "restore", folder, "--key-stdin", "--progress"];
      const r = await command(args, `${key}\n`, handleProgressLine);
      const parsed = parseMoveJson(r.out);
      const data = parsed !== null && !Array.isArray(parsed) ? parsed : null;
      if (r.code !== 0 || data?.ok !== true) {
        S.moveError =
          typeof data?.error === "string"
            ? data.error
            : (r.error ?? "Life couldn’t restore from that backup.");
        S.moveErrorCode = typeof data?.code === "string" ? data.code : "";
        S.moveStageDetail = "";
        return;
      }
      S.moveStage = CATALOG.moveStages?.arrive?.length ?? S.moveStage;
      S.moveStageDetail = "";
      S.moveKey = "";
      S.moveSummary = null;
      S.moveMode = "restored";
      await readApp();
      await readState();
      await readScreen?.();
    } finally {
      S.moveBusy = "";
      draw();
      if (isListShown()) {
        void readList().finally(syncPoll);
      } else {
        syncPoll();
      }
    }
  }

  /** "Done" ends the move; "Finish later" keeps its list on the closing page. */
  async function continueAfterRestore() {
    stopPoll();
    if (isMoveDone(S.moveSummary)) {
      await command(["move", "finish"]);
      await readApp();
    }
    S.moveMode = undefined;
    finish();
  }

  return {
    continueAfterRestore,
    discover,
    discoverParked,
    leaveArrive,
    prepare,
    restore,
    resume,
    showList,
    stop: stopPoll,
    syncPoll,
  };
}

export default null;
