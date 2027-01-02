// Navigation, key recovery, and agent-account sign-in helpers for the Windows setup page (`setup-boot.js`).

import pageNow from "../page-clock.js";
import { AGENTS, parsedOf } from "./setup-agents.js";
import { reportStep } from "./setup-run.js";
import {
  aiIntegration,
  confirmYouDraft,
  creditsDone,
  enterPair,
  hasUnfinishedFirstRun,
  invalidPhone,
  invalidateYouConfirmation,
  isYouConfirmed,
  keepAfterSources,
  live,
  needsIdentity,
  nextStep,
  skipAppsDestination,
  stepAt,
  stepNow,
} from "./setup-state.js";

/**
 * @typedef {import("./setup-state.js").SetupPageState} SetupPageState
 * @typedef {import("./setup-state.js").SetupSettings} SetupSettings
 * @typedef {{
 *   S: SetupPageState,
 *   abortStreamsOutside: (page: string) => void,
 *   applyComputerProbe: (computer: { code: number, out: string }, drawnMark: string) => boolean,
 *   clearFarTimer: () => void,
 *   command: (args: string[], input?: string, onLine?: (line: string) => void, signal?: AbortSignal) => Promise<{ code: number, error?: string, out: string }>,
 *   computerScreen: {
 *     load: () => Promise<void>,
 *     read: () => Promise<void>,
 *     stop: () => void,
 *     sync: () => void
 *   },
 *   draw: () => void,
 *   finish: () => void,
 *   getActions: () => {
 *     clearCodeTimer: () => void,
 *     hideCode: (clear?: boolean) => void,
 *     maybeAutoShowCode: () => void,
 *     readApprovals: () => Promise<void>,
 *     readBackupCheck: () => Promise<void>,
 *     readFolders: (refresh?: boolean, by?: number) => Promise<void>,
 *     readFrom: () => Promise<void>,
 *     readUnsavedKey: () => Promise<void>,
 *     readVoiceKey: () => Promise<void>,
 *     readWebStatus: (background?: boolean) => Promise<void>,
 *     showCode: () => Promise<void>,
 *     stopAddressPoll: () => void
 *   },
 *   getDrawnStep: () => string,
 *   getHandlers: () => {
 *     openExplicitStep: (id: string) => void,
 *     readAgentSignIn: () => Promise<void>,
 *     tick: () => void
 *   },
 *   getWelcomeDiscovery: () => Promise<void> | undefined,
 *   go: (by: number) => void,
 *   move: {
 *     discover: (extraFolder?: string, opts?: { silent?: boolean }) => Promise<void>,
 *     discoverParked: () => void,
 *     leaveArrive: () => void,
 *     showList: () => void,
 *     syncPoll: () => void
 *   },
 *   readAgents: (isPoll?: boolean) => Promise<void>,
 *   readApp: () => Promise<void>,
 *   readSettings: () => Promise<SetupSettings | null>,
 *   readState: (quick?: boolean) => Promise<void>,
 *   saveCursor: (step: string | null) => Promise<boolean>,
 *   shownStep: () => string,
 *   startFarTimer: () => void,
 *   voice: {
 *     load: () => Promise<void>,
 *     offerOr: (otherwise: () => void) => Promise<void>,
 *     stop: () => void,
 *     sync: () => void
 *   }
 * }} SetupBootCtx
 */

/** Creates navigation, key-recovery, and agent-account helpers shared with `setup-boot.js`.
 * @param {SetupBootCtx} ctx */
export function createSetupBootNav(ctx) {
  const {
    S,
    abortStreamsOutside,
    clearFarTimer,
    command,
    draw,
    finish,
    getActions,
    getHandlers,
    go,
    move,
    readAgents,
    saveCursor,
    startFarTimer,
    voice,
  } = ctx;

  /** One ask of his agent accounts on the embedded T3 (`agent-service providers`, the ask on stdin): T3's answer, or
   * null with why in `AGENTS.why`. A failed read (the poll) says why only while no accounts show, so a passing hiccup
   * never sits under healthy rows.
   * @param {Record<string, unknown>} ask
   * @returns {Promise<unknown>} */
  async function providersAsk(ask, isRead = false) {
    const out = /** @type {{ code: number, error?: string, out: string }} */ (
      await command(["agent-service", "providers"], JSON.stringify(ask))
    );
    if (out.code !== 0) {
      if (!isRead || AGENTS.rows === undefined) {
        AGENTS.why =
          [out.error, out.out.trim()].find(
            (why) => why !== undefined && why !== ""
          ) ?? "Life could not reach your agents.";
      }
      return null;
    }
    return parsedOf(out.out);
  }

  // The helper owns sign-in. Remember only which account this tab asked for, never the URL or code.
  /** @param {typeof AGENTS.signIn} flow */
  function setSignIn(flow) {
    if (flow?.step.phase === "starting") {
      const previous = AGENTS.signIn;
      flow.startedAt =
        previous?.instanceId === flow.instanceId &&
        previous.step.flowId === flow.step.flowId
          ? (previous.startedAt ?? pageNow())
          : pageNow();
      flow.delayed = pageNow() - flow.startedAt >= 15000;
    }
    AGENTS.signIn = flow;
    if (flow) {
      sessionStorage.setItem("signingIn", flow.instanceId);
    } else {
      sessionStorage.removeItem("signingIn");
    }
  }

  async function loadAccounts() {
    const instanceId = sessionStorage.getItem("signingIn");
    if (
      instanceId !== null &&
      instanceId !== "" &&
      AGENTS.signIn === undefined
    ) {
      setSignIn({ instanceId, step: { phase: "starting" } });
      await getHandlers().readAgentSignIn();
    }
    await readAgents(true);
    draw();
  }

  /** The key is saved: continue unfinished first run at its saved destination (Backup advances to Pair),
   * otherwise return to the interrupted visit or close. Never marks recovery explicit. */
  function leaveKey() {
    const actions = getActions();
    const wasRecovering = S.recoveringKey === true;
    S.recoveringKey = false;
    S.sawPendingKey = false;
    const opened =
      S.recoveryReturn !== ""
        ? S.recoveryReturn
        : (sessionStorage.getItem("afterKey") ?? "");
    S.recoveryReturn = "";
    sessionStorage.removeItem("afterKey");
    if (S.endsAfterKey) {
      S.endsAfterKey = false;
      S.explicitStep = "";
      finish();
      return;
    }
    if (!wasRecovering && S.explicitStep === "backup") {
      finish();
      return;
    }
    if (S.setupCursor !== null && hasUnfinishedFirstRun()) {
      const dest =
        S.setupCursor === "backup" || (!wasRecovering && S.current === "backup")
          ? "pair"
          : S.setupCursor;
      S.explicitStep = "";
      sessionStorage.removeItem("explicitStep");
      S.current = dest;
      sessionStorage.setItem("step", dest);
      void saveCursor(dest);
      if (dest === "pair") {
        enterPair(S.app);
      } else if (dest === "far") {
        startFarTimer();
      }
      reportStep(dest);
      draw();
      if (dest === "pair") {
        actions.maybeAutoShowCode();
      }
      return;
    }
    if (opened !== "") {
      S.done = false;
      S.current = opened;
      S.explicitStep = opened;
      sessionStorage.setItem("step", opened);
      sessionStorage.setItem("explicitStep", opened);
      reportStep(opened);
      draw();
      return;
    }
    if (wasRecovering || S.explicitStep === "backup") {
      finish();
      return;
    }
    go(1);
  }

  /** Temporarily interrupts routing for unsaved backup key recovery without marking recovery explicit. */
  function interruptForKeyRecovery() {
    if (S.app?.moveParked === true) {
      return;
    }
    if (
      S.explicitStep !== "" &&
      S.explicitStep !== "backup" &&
      S.recoveryReturn === ""
    ) {
      S.recoveryReturn = S.explicitStep;
    }
    S.done = false;
    S.recoveringKey = true;
    S.sawPendingKey = true;
  }

  /** Memory works on the pick he saved: a sign-in or a payment that landed after its failure, whose old words must go. */
  function settleFailedAi() {
    const flow = S.flows.ai;
    const ai = /** @type {{ state?: string } | undefined} */ (aiIntegration());
    if (
      flow !== undefined &&
      (flow.why ?? "") !== "" &&
      flow.running !== true &&
      S.needsAI !== true &&
      S.app?.started === true &&
      ai?.state === "working" &&
      (!["both", "openrouter"].includes(S.ai) || creditsDone()) &&
      (S.ai !== "both" || flow.at >= 2)
    ) {
      Object.assign(flow, { done: true, why: "" });
    }
  }

  /** A page opened from the move's list goes back to it. */
  function returnToMoveList() {
    if (S.returnStep !== "move") {
      return false;
    }
    S.returnStep = "";
    abortStreamsOutside("move");
    getActions().hideCode(false);
    move.showList();
    return true;
  }

  /** Transcription opened from the voice step returns to voice setup when done, skipped, or backed out. */
  function returnToVoice() {
    if (S.returnStep !== "voice") {
      return false;
    }
    S.returnStep = "";
    abortStreamsOutside("voice");
    getHandlers().openExplicitStep("voice");
    return true;
  }

  /** Advances or rewinds setup navigation, returning `keepExplicit` when the caller should commit the move.
   * @param {number} by */
  function navigateStep(by) {
    const actions = getActions();
    let keepExplicit = "";
    const from = stepNow();
    if (by === 1) {
      if (needsIdentity()) {
        if (!S.name.trim() || invalidPhone(S.phone)) {
          return null;
        }
        confirmYouDraft();
        draw();
        return null;
      }
      if (returnToMoveList() || returnToVoice()) {
        return null;
      }
      const next = nextStep();
      if (next === null) {
        finish();
        return null;
      }
      S.current = next;
      if (S.explicitStep !== "") {
        keepExplicit = next;
        keepAfterSources(
          from === "sources" || (from === "messaging" && S.isAfterSources)
        );
      } else {
        keepAfterSources(false);
        if (S.app?.started === true) {
          void saveCursor(next);
        }
      }
    } else if (by === -1 && (returnToMoveList() || returnToVoice())) {
      return null;
    } else if (
      by === -1 &&
      from === "ai" &&
      S.app?.started === false &&
      isYouConfirmed()
    ) {
      invalidateYouConfirmation();
      draw();
      return null;
    } else if (by === -1 && from === "move") {
      move.leaveArrive();
      return null;
    } else if (by === -1 && S.explicitStep !== "") {
      if (from === "far" && S.isAfterSources) {
        S.current = "messaging";
        keepExplicit = "messaging";
        keepAfterSources(true);
      } else if (from === "messaging" && S.isAfterSources) {
        S.current = "sources";
        keepExplicit = "sources";
        keepAfterSources(false);
      }
    } else {
      const all = live();
      const at = Math.max(0, Math.min(all.length - 1, stepAt() + by));
      S.current = all[at] ?? "computer";
    }
    if (from === "pair" && S.current !== "pair") {
      actions.hideCode(false);
    }
    if (from === "far" && S.current !== "far") {
      clearFarTimer();
    }
    return keepExplicit;
  }

  /** @param {string} keepExplicit @param {number} by */
  function finishGo(keepExplicit, by) {
    const actions = getActions();
    S.saveWhy = "";
    S.explicitStep = keepExplicit;
    if (keepExplicit !== "") {
      sessionStorage.setItem("explicitStep", keepExplicit);
    } else {
      sessionStorage.removeItem("explicitStep");
    }
    sessionStorage.setItem("step", S.current);
    reportStep(stepNow());
    if (S.current === "langs") {
      void actions
        .readVoiceKey()
        .then(draw)
        .catch(() => undefined);
    } else if (S.current === "pair") {
      enterPair(S.app);
    } else if (S.current === "backup") {
      void actions.readFolders(false, by);
    } else if (S.current === "far") {
      startFarTimer();
    }
    draw();
    if (S.current === "pair") {
      actions.maybeAutoShowCode();
    }
  }

  /** "Set up later" on Sources: bypasses the rest of Apps and History to Backup in first run, or ends an explicit visit. */
  function skipApps() {
    const actions = getActions();
    S.picked = {};
    S.rowWhy = {};
    const dest = skipAppsDestination();
    if (dest === null) {
      finish();
      return;
    }
    abortStreamsOutside(dest);
    S.saveWhy = "";
    S.explicitStep = "";
    keepAfterSources(false);
    sessionStorage.removeItem("explicitStep");
    S.current = dest;
    sessionStorage.setItem("step", dest);
    if (S.app?.started === true) {
      void saveCursor(dest);
    }
    reportStep(dest);
    if (dest === "backup") {
      void actions.readFolders(false, 1);
    } else if (dest === "pair") {
      enterPair(S.app);
    }
    draw();
    if (dest === "pair") {
      actions.maybeAutoShowCode();
    }
  }

  /** The voice step when Life doesn't know his voice, else `otherwise`: never over a backup key he hasn't saved.
   * @param {() => void} otherwise */
  async function offerVoiceOr(otherwise) {
    if (S.app?.backupKeyUnsaved === true) {
      otherwise();
    } else {
      await voice.offerOr(otherwise);
    }
  }

  /** "Done": closes the tab; a tab his browser opened itself cannot be closed by the page, so it says the tab is his to close. */
  function closePage() {
    window.close();
    setTimeout(() => {
      const closed = document.querySelector("#closed");
      if (closed instanceof HTMLElement && !window.closed) {
        closed.hidden = false;
      }
    }, 300);
  }

  return {
    closePage,
    finishGo,
    interruptForKeyRecovery,
    leaveKey,
    loadAccounts,
    navigateStep,
    offerVoiceOr,
    providersAsk,
    returnToMoveList,
    returnToVoice,
    setSignIn,
    settleFailedAi,
    skipApps,
  };
}

export default null;
