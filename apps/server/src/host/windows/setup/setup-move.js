// Move Life (Windows setup UI): onboarding fork (two equal cards only when a backup is found, quiet link otherwise),
// filling L-and-computers visual + ticking stage list driven by real helper progress, resting screen, leave flow,
// restore flow with active-elsewhere guidance/auto-refresh, and the list of what is left to reconnect after it.
// Follows the owner's locked picks of 25 Dec 2026 (`docs/design/2026-12-25-move-life/README.md`).

import { esc, mark, whyLine } from "./setup-agents.js";
import SETUP_CATALOG from "./setup-catalog.js";

/**
 * What a move left to reconnect, as `life move summary` reads it (`host/status/move-summary.ts`).
 * @typedef {{ act?: string, id: string, isOptional?: boolean, name: string, state: "done" | "failed" | "todo" | "unknown", step?: string }} MoveLine
 * @typedef {{ brought: string, lines: MoveLine[] }} MoveSummary
 * @typedef {{
 *   activeHost: { hostId: string, platform: string, state: string, updatedAt: string, parkedAt?: string } | null,
 *   folder: string,
 *   hasConfig: boolean,
 *   isActiveHere?: boolean,
 *   name: string,
 *   repository: string
 * }} MoveSource
 * @typedef {{
 *   moveBusy?: "" | "discovering" | "preparing" | "resuming" | "restoring",
 *   moveError?: string,
 *   moveErrorCode?: string,
 *   moveFolder?: string,
 *   moveKey?: string,
 *   moveMode?: "arrive" | "leave" | "resting" | "restored",
 *   moveSummary?: MoveSummary | null,
 *   moveSources?: MoveSource[],
 *   moveSourcesLoaded?: boolean,
 *   moveStage?: number,
 *   moveStageDetail?: string,
 *   explicitStep?: string,
 *   current?: string,
 *   app?: { moveParked?: boolean, moveUnfinished?: boolean, started?: boolean } | null,
 *   settings?: { backup?: { repository?: string } | null }
 * }} MoveUiState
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

/** @typedef {{ arrive?: readonly string[], leave?: readonly string[] }} MoveStages */
/** @type {{ moveStages?: MoveStages }} */
const CATALOG = SETUP_CATALOG;

const ACTIVE_POLL_MS = 4000;

/** @param {string | undefined} iso */
export const formatSavedAt = (iso) => {
  if (iso === undefined || iso === "") {
    return "";
  }
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return "";
  }
  return d.toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
};

/**
 * Resolves the active Move Life mode consistently across render, Back button, and polling.
 * @param {MoveUiState} S
 * @returns {"arrive" | "leave" | "resting" | "restored"}
 */
export function effectiveMoveMode(S) {
  if (S.moveMode === "restored") {
    return "restored";
  }
  if (S.moveMode === "arrive") {
    return "arrive";
  }
  if (S.app?.moveParked === true) {
    return "resting";
  }
  return S.moveMode ?? (S.app?.started === true ? "leave" : "arrive");
}

/** @param {MoveUiState} S */
export function selectedMoveSource(S) {
  const sources = S.moveSources ?? [];
  const selected = (S.moveFolder ?? "").trim();
  if (S.moveFolder === undefined) {
    return sources[0] ?? null;
  }
  return sources.find((src) => src.folder === selected) ?? null;
}

/** @param {MoveSource | null} source */
function activeElsewhereOn(source) {
  return source?.activeHost?.state === "active" && source.isActiveHere !== true;
}

/** @param {MoveUiState} S */
export function isMoveSourceActiveElsewhere(S) {
  return (
    S.moveErrorCode === "active_elsewhere" ||
    activeElsewhereOn(selectedMoveSource(S))
  );
}

/**
 * One picture answering "where is my Life?" — two computers, the encrypted backup between them, and one filling L.
 * @param {"arrive" | "leave"} mode
 * @param {number} fillPct
 */
function movePictureHtml(mode, fillPct) {
  const isLeaving = mode === "leave";
  const pct = Math.max(0, Math.min(100, fillPct));
  const leftSolid = isLeaving && pct < 100;
  const rightSolid = !isLeaving && pct >= 100;
  return `<div class="move-pic" aria-hidden="true">
    <div class="move-node${leftSolid ? " solid" : ""}">
      <div class="move-screen">${leftSolid ? '<span class="move-l">L</span>' : ""}</div>
      <div class="move-label">${isLeaving ? "This PC" : "Other computer"}</div>
    </div>
    <div class="move-track">
      <div class="move-line"><div class="move-fill" style="width:${pct}%"></div></div>
      <div class="move-vault">Backup</div>
    </div>
    <div class="move-node${rightSolid ? " solid" : ""}">
      <div class="move-screen">${rightSolid ? '<span class="move-l">L</span>' : pct > 0 ? `<span class="move-l filling" style="opacity:${(0.3 + (pct / 100) * 0.7).toFixed(2)}">L</span>` : ""}</div>
      <div class="move-label">${isLeaving ? "New computer" : "This PC"}</div>
    </div>
  </div>`;
}

/**
 * Ticking stage list rendered beneath the picture while saving or restoring (combined Pick #2 A+B).
 * If stages are missing or `currentIdx` is past the end, a non-empty `detail` still renders so the screen never goes blank.
 * @param {readonly string[] | undefined} stages
 * @param {number} currentIdx
 * @param {string | undefined} detail
 */
export function stageListHtml(stages, currentIdx, detail) {
  const list = Array.isArray(stages) ? stages : [];
  const trimmedDetail = typeof detail === "string" ? detail : "";
  const items = list.map((label, idx) => {
    const state =
      idx < currentIdx ? "done" : idx === currentIdx ? "now" : "wait";
    const glyph =
      state === "done"
        ? '<span class="stage-ok">✓</span>'
        : state === "now"
          ? '<span class="spin"></span>'
          : '<span class="stage-dot"></span>';
    const extra =
      state === "now" && trimmedDetail.length > 0 && trimmedDetail !== label
        ? ` <small>(${esc(trimmedDetail)})</small>`
        : "";
    return `<li class="move-stage ${state}">${glyph}<span>${esc(label)}${extra}</span></li>`;
  });
  if (
    (list.length === 0 || currentIdx >= list.length) &&
    trimmedDetail.length > 0
  ) {
    items.push(
      `<li class="move-stage now"><span class="spin"></span><span>${esc(trimmedDetail)}</span></li>`
    );
  }
  return items.length > 0
    ? `<ul class="move-stages">${items.join("")}</ul>`
    : "";
}

/** @param {number} stage @param {number} count */
function progressPct(stage, count) {
  if (stage <= 0 || count <= 0) {
    return 8;
  }
  return Math.min(100, Math.round((stage / count) * 100));
}

/**
 * Welcome screen extension on a new PC:
 * - No backup found on disk -> quiet "I already have a Life" link at bottom (normal welcome untouched).
 * - Backup found on disk -> two equal cards (Pick #1 B): "Start a new Life" and "Move your existing Life here".
 * @param {MoveUiState} S
 */
export function welcomeMoveHtml(S) {
  if (S.app?.started === true) {
    return "";
  }
  const sources = S.moveSources ?? [];
  if (sources.length === 0) {
    return `<div class="move-quiet"><button type="button" class="link-btn" data-move-open="arrive">I already have a Life</button></div>`;
  }
  const [primary] = sources;
  const saved = formatSavedAt(primary.activeHost?.updatedAt);
  const sub =
    primary.activeHost?.state === "parked"
      ? `${primary.name} · Ready to move (parked)`
      : saved !== ""
        ? `${primary.name} · saved ${saved}`
        : `${primary.name} · encrypted backup found`;
  return `<div class="move-fork" role="group" aria-label="Choose how to start">
    <button type="button" class="opt" data-move-start-fresh>
      <span><b>Start a new Life</b><small>Begin from scratch on this PC.</small></span>
    </button>
    <button type="button" class="opt" data-move-open="arrive" data-move-folder="${esc(primary.folder)}">
      <span><b>Move your existing Life here</b><small>${esc(sub)}</small></span>
    </button>
  </div>`;
}

const COUNT_WORDS = [
  "No",
  "One",
  "Two",
  "Three",
  "Four",
  "Five",
  "Six",
  "Seven",
  "Eight",
  "Nine",
];

/** @param {MoveSummary} summary */
function moveLeadOf({ brought, lines }) {
  if (lines.length === 0) {
    return brought;
  }
  if (isMoveDone({ brought, lines })) {
    return `${brought} ${lines.every((line) => line.state === "done") ? "Everything is reconnected." : "What’s left is up to you."}`;
  }
  const count = COUNT_WORDS[lines.length] ?? String(lines.length);
  return `${brought} ${count} ${lines.length === 1 ? "thing" : "things"} to reconnect.`;
}

/** Whether everything Life knows the old computer used works here. @param {MoveSummary | null | undefined} summary */
export const isMoveDone = (summary) =>
  summary?.lines.every(
    (line) => line.state === "done" || line.isOptional === true
  ) === true;

/** @param {MoveLine} line */
function moveRowHtml(line) {
  const detail =
    line.state === "failed"
      ? '<small class="flag">It didn’t come over</small>'
      : line.state === "unknown"
        ? `<small>${line.act === undefined && line.isOptional === true ? "Life can’t tell. If you used them: Settings on your phone, Terminal for plugin keys" : "Life can’t tell yet"}</small>`
        : line.state === "todo" && line.act === undefined
          ? // A plugin's keys have no page: only its owner's own command sets them (docs/use/plugins.md).
            `<small>${line.id === "plugins" ? "Add their keys again in Terminal" : "In Settings on your phone"}</small>`
          : "";
  const end =
    line.state === "done"
      ? '<span class="stage-ok" role="img" aria-label="Reconnected">✓</span>'
      : line.act === undefined
        ? ""
        : `<button type="button" class="chip sm" data-move-line="${esc(line.step ?? "")}" aria-label="${esc(`${line.act}, ${line.name}`)}">${esc(line.act)}</button>`;
  return `<li class="move-row"><span><b>${esc(line.name)}</b>${detail}</span>${end}</li>`;
}

/** What came with the move and what is left to reconnect. @param {MoveSummary | null | undefined} summary */
function moveListHtml(summary) {
  const title = `${mark()}<h2 class="q">Your Life is here</h2>`;
  const lead = summary
    ? moveLeadOf(summary)
    : "Checking what is left to reconnect…";
  const rows =
    summary && summary.lines.length > 0
      ? `<ul class="move-stages">${summary.lines.map(moveRowHtml).join("")}</ul>`
      : "";
  return `${title}<p class="lead">${esc(lead)}</p>${rows}
    <div class="chips chips-start">
      <button type="button" class="chip" data-move-continue>${isMoveDone(summary) ? "Done" : "Finish later"}</button>
    </div>`;
}

/**
 * Renders the full Move Life step (leave / resting / arrive / restored).
 * @param {MoveUiState} S
 * @param {MoveUiState} S
 * @param {MoveStages | undefined} [moveStages]
 */
export function movePageHtml(S, moveStages = CATALOG.moveStages) {
  const mode = effectiveMoveMode(S);

  if (mode === "restored") {
    return moveListHtml(S.moveSummary);
  }

  if (mode === "resting") {
    const busy = S.moveBusy === "resuming";
    const repository = S.settings?.backup?.repository;
    const here = S.moveSources?.find(
      (src) =>
        src.repository === repository &&
        src.activeHost?.state === "active" &&
        src.isActiveHere === true
    );
    const resume = `<button type="button" class="chip quiet" data-move-resume${busy ? " disabled" : ""}>${busy ? "Resuming…" : "Resume on this PC"}</button>`;
    const back = `<button type="button" class="chip${here ? "" : " quiet"}" data-move-open="arrive"${here ? ` data-move-folder="${esc(here.folder)}"` : ""}${busy ? " disabled" : ""}>Move Life back here</button>`;
    return `${mark()}<h2 class="q">${here ? "Life is resting on this PC" : "Life is ready to move"}</h2>
      <p class="lead">${here ? "If your move was interrupted, choose Move Life back here and enter your recovery key." : "This PC is resting so your Life never runs in two places at once. Keep this PC on until your cloud drive finishes uploading."}</p>
      ${movePictureHtml("leave", 100)}
      ${here ? "" : '<div class="tile"><div class="say">Open Life on your other computer to pick up right where you left off. If you changed your mind, you can resume here instead.</div></div>'}
      <div class="chips chips-start">
        ${here ? back + resume : resume + back}
      </div>
      ${whyLine(S.moveError ?? "")}`;
  }

  if (mode === "leave") {
    const hasBackup =
      typeof S.settings?.backup?.repository === "string" &&
      S.settings.backup.repository.length > 0;
    if (!hasBackup) {
      return `${mark()}<h2 class="q">Set up a backup first</h2>
        <p class="lead">Moving Life between computers uses your encrypted backup so both computers never need to be on at the same time.</p>
        <div class="chips chips-start">
          <button type="button" class="chip" data-open-step="backup">Set up backup</button>
        </div>`;
    }
    const busy = S.moveBusy === "preparing";
    const stage = S.moveStage ?? 0;
    const leaveStages = moveStages?.leave ?? [];
    const pct = busy ? progressPct(stage, leaveStages.length) : 0;
    return `${mark()}<h2 class="q">Move to another computer</h2>
      <p class="lead">Life will save a fresh encrypted backup of your memory, archive and voice recordings, then rest on this PC.</p>
      ${movePictureHtml("leave", pct)}
      ${busy ? stageListHtml(leaveStages, stage, S.moveStageDetail) : '<div class="tile"><div class="say">Messages deleted for everyone while Life is resting can’t be kept, so open Life on your new computer soon after.</div><div class="say">Connected Lives, saved logins and bridges, and your Unlock password stay on this PC. You can set them up again on your new computer.</div></div>'}
      <div class="chips chips-start">
        <button type="button" class="chip" data-move-prepare${busy ? " disabled" : ""}>${busy ? "Saving and resting…" : "Prepare to move"}</button>
      </div>
      ${whyLine(S.moveError ?? "")}`;
  }

  // Arrive / Restore mode
  const sources = S.moveSources ?? [];
  const selected = S.moveFolder ?? selectedMoveSource(S)?.folder ?? "";
  const busy = S.moveBusy === "restoring";
  const stage = S.moveStage ?? 0;
  const arriveStages = moveStages?.arrive ?? [];
  const pct = busy ? progressPct(stage, arriveStages.length) : 0;
  const sourceCards =
    sources.length > 0
      ? `<div class="opts">${sources
          .map((src) => {
            const chosen = selected.trim() === src.folder;
            const saved = formatSavedAt(src.activeHost?.updatedAt);
            const note = activeElsewhereOn(src)
              ? "Still running on another computer"
              : src.isActiveHere === true
                ? "On this PC"
                : src.activeHost?.state === "parked"
                  ? "Ready to move (parked)"
                  : saved !== ""
                    ? `Last saved ${saved}`
                    : "Encrypted Life backup";
            return `<button type="button" class="opt${chosen ? " on" : ""}" data-move-pick="${esc(src.folder)}">
              <span><b>${esc(src.name)}</b><small>${esc(note)}</small></span>
            </button>`;
          })
          .join("")}</div>`
      : `<div class="tile"><div class="say">No Life backup was found in OneDrive or Google Drive yet. Moving requires an encrypted backup: set one up on your old computer, wait for it to sync, or enter its folder path below.</div></div>`;

  const activeElsewhere = isMoveSourceActiveElsewhere(S);
  const canTakeover = (S.moveKey ?? "").trim().length > 0 && !busy;
  const takeoverBlock = activeElsewhere
    ? `<div class="tile" data-move-active-elsewhere><div class="say"><b>Still running on another computer</b></div><div class="say">On your old computer, open the Life menu, choose Move to another computer…, then click Prepare to move. This screen updates automatically once it finishes.</div>
         <div class="chips chips-start">
           <button type="button" class="chip sm" data-move-discover${S.moveBusy === "discovering" ? " disabled" : ""}>${S.moveBusy === "discovering" ? "Checking…" : "Check again"}</button>
           <button type="button" class="chip sm quiet" data-move-takeover${canTakeover ? "" : " disabled"}>My old computer is gone</button>
         </div></div>`
    : "";

  const canRestore =
    selected.trim().length > 0 && (S.moveKey ?? "").trim().length > 0;

  return `${mark()}<h2 class="q">Move your Life here</h2>
    <p class="lead">Life restores your memory, archive and recordings on this PC. Choose the newest verified backup that includes your changes. Items you removed after that backup can return.</p>
    ${busy ? `${movePictureHtml("arrive", pct)}${stageListHtml(arriveStages, stage, S.moveStageDetail)}` : sourceCards}
    ${
      busy
        ? ""
        : `${takeoverBlock}
           <div class="field"><label for="move-folder">Backup folder (or external drive)</label><input id="move-folder" type="text" data-move-folder-input value="${esc(selected)}" placeholder="C:\\Users\\you\\OneDrive"></div>
           <div class="field"><label for="move-key">Recovery key</label><input id="move-key" type="password" data-move-key-input value="${esc(S.moveKey ?? "")}" placeholder="Paste your backup recovery key" autocomplete="off"></div>
           <div class="priv">Connected Lives, saved logins and bridges, and your Unlock password stay on your old computer. You can set them up again here.</div>
           <div class="chips chips-start">
             <button type="button" class="chip" data-move-restore${canRestore ? "" : " disabled"}>Move Life here</button>
             <button type="button" class="chip quiet" data-move-discover${S.moveBusy === "discovering" ? " disabled" : ""}>${S.moveBusy === "discovering" ? "Checking…" : "Check again"}</button>
           </div>`
    }
    ${S.moveErrorCode === "active_elsewhere" ? "" : whyLine(S.moveError ?? "")}`;
}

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
