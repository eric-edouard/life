// DOM wiring, click/answer dispatch, and agent-account tap handlers for the Windows setup page (`setup.js`).

import { AGENTS } from "./setup-agents.js";
import { createAgentTapHandlers } from "./setup-handlers-agents.js";
import { createWireAndAnswerHandlers } from "./setup-handlers-wire.js";
import { reportStep, runCommand, stopQueuedReports } from "./setup-run.js";
import {
  enterPair,
  integrationWithId,
  invalidateYouConfirmation,
  keepAfterSources,
  stepNow,
} from "./setup-state.js";

/**
 * @typedef {import("./setup-state.js").SetupPageState} SetupHandlersState
 * @typedef {{
 *   S: SetupHandlersState,
 *   abortStreamsOutside: (page: string) => void,
 *   actions: {
 *     cancelAiConfirm: () => void,
 *     changeAiAccount: () => void,
 *     checkPhone: () => Promise<void>,
 *     confirmAi: (choice: string) => void,
 *     disableSource: (id: string) => Promise<void>,
 *     savedKey: () => Promise<void>,
 *     saveOpenRouterKey: () => Promise<void>,
 *     connectAll: (signal?: AbortSignal) => Promise<void>,
 *     connectAnotherGoogle: (signal?: AbortSignal) => Promise<void>,
 *     answerAddress: () => Promise<void>,
 *     deferAi: () => Promise<void>,
 *     pickAi: (choice: string) => void,
 *     readBackupCheck: () => Promise<void>,
 *     readFolders: () => Promise<void>,
 *     readFrom: () => Promise<void>,
 *     readVoiceKey: () => Promise<void>,
 *     readWebStatus: () => Promise<void>,
 *     retryComputer: () => Promise<void>,
 *     runFlow: (id: string) => Promise<void>,
 *     saveOrigin: () => Promise<void>,
 *     showCode: () => Promise<void>,
 *     activityScanTap: (action:string) => Promise<void>,
 *     startBackup: () => Promise<void>,
 *     startVoiceFlow: () => void,
 *     stopBackup: () => void,
 *     typeWebName: (raw: string) => void,
 *     webTap: (action: string, name?: string) => void,
 *     writeSetting: (key: string, value: unknown) => Promise<boolean>
 *   },
 *   answer: () => string | null,
 *   bumpAgentTaps: () => void,
 *   busy: (label: string, run: (signal?: AbortSignal) => Promise<void>, cancellable?: boolean) => Promise<void>,
 *   closePage: () => void,
 *   codex: { isCodexTap: (el: HTMLElement) => boolean },
 *   computerScreen: { answered: () => Promise<void> },
 *   command: (args: string[], input?: string) => Promise<{ code: number, error?: string, out: string }>,
 *   draw: () => void,
 *   finish: () => void,
 *   go: (by: number) => void,
 *   saveCursor?: (step: string | null) => Promise<boolean>,
 *   skipApps?: () => void,
 *   retryFar?: () => void,
 *   move?: {
 *     continueAfterRestore: () => Promise<void>,
 *     discover: (extraFolder?: string, opts?: { silent?: boolean }) => Promise<void>,
 *     leaveArrive: () => void,
 *     prepare: () => Promise<void>,
 *     restore: (takeover?: boolean) => Promise<void>,
 *     resume: () => Promise<void>,
 *     showList: () => void,
 *     stop: () => void,
 *     syncPoll: () => void
 *   },
 *   providersAsk: (ask: Record<string, unknown>, isRead?: boolean) => Promise<unknown>,
 *   readApp: () => Promise<void>,
 *   readAgents: (isPoll?: boolean) => Promise<void>,
 *   readState: (quick?: boolean) => Promise<void>,
 *   setSignIn: (flow: typeof AGENTS.signIn) => void,
 *   waitForDiscovery: () => Promise<void> | undefined,
 *   startVoice: () => Promise<void>,
 * }} SetupHandlersCtx
 */

/** @param {unknown} rawCtx */
export function createSetupHandlers(rawCtx) {
  const ctx = /** @type {SetupHandlersCtx} */ (rawCtx);
  const {
    S,
    abortStreamsOutside,
    actions,
    answer,
    bumpAgentTaps,
    busy,
    closePage,
    codex,
    command,
    draw,
    finish,
    go,
    providersAsk,
    readAgents,
    readApp,
    readState,
    retryFar,
    saveCursor,
    setSignIn,
    skipApps,
    startVoice,
  } = ctx;

  const { agentTap, readAgentSignIn } = createAgentTapHandlers({
    S,
    bumpAgentTaps,
    busy,
    draw,
    providersAsk,
    readAgents,
    setSignIn,
  });

  /** A source's tick: toggles while it is off, and turns off one that never finished ('connecting', or waiting on him).
   * One that works, or broke after it did, stays.
   * @param {string} id */
  function toggleSource(id) {
    const x = /** @type {{ state?: string } | undefined} */ (
      /** @type {unknown} */ (integrationWithId(id))
    );
    if (
      (x?.state === "connecting" || x?.state === "waiting_on_user") &&
      id.startsWith("source:")
    ) {
      S.rowWhy[id] = undefined;
      S.picked[id] = false;
      void busy("Saving your choices…", () => actions.disableSource(id));
      return;
    }
    if (x?.state !== "off") {
      return;
    }
    S.rowWhy[id] = undefined;
    S.picked[id] = !S.picked[id];
    draw();
  }

  /** @param {string} step */
  function openExplicitStep(step) {
    S.done = false;
    if (
      S.returnStep === "move" ||
      (S.returnStep === "voice" && step !== "langs")
    ) {
      S.returnStep = "";
    }
    keepAfterSources(false);
    S.saveWhy = "";
    reportStep(step);
    sessionStorage.removeItem("done");
    S.current = step;
    S.explicitStep = step;
    sessionStorage.setItem("step", step);
    sessionStorage.setItem("explicitStep", step);
    if (step === "pair") {
      enterPair(S.app);
    }
    draw();
  }

  /** @param {DOMStringMap} data */
  function handleSpeechTap(data) {
    if (data.cancel === "speech" || data.cancel === "retry-speech") {
      const cancelAction = data.cancel;
      const job = S.app?.speechJob;
      if (job !== undefined) {
        void busy("Updating speech…", async () => {
          await command(
            cancelAction === "speech"
              ? ["cancel-speech", job.id]
              : ["retry-speech", job.id]
          );
          await readApp();
        });
      }
      return true;
    }
    if (data.speech !== undefined && data.speech !== "") {
      if (data.speech === "hybrid") {
        S.isCloudForOthers = true;
        S.speechChoice =
          S.speechChoice === "mai" ? "ultra" : S.speechChoice || "ultra";
      } else {
        S.speechChoice = data.speech;
        if (data.onlyHere !== undefined) {
          S.isCloudForOthers = false;
        }
      }
      S.saveWhy = "";
      draw();
      return true;
    }
    return false;
  }

  /** @param {DOMStringMap} data */
  function handleStepControlTap(data) {
    if (data.review !== undefined) {
      S.done = false;
      S.recoveringKey = false;
      S.recoveryReturn = "";
      sessionStorage.removeItem("done");
      S.explicitStep = "";
      S.current = "computer";
      abortStreamsOutside("computer");
      sessionStorage.setItem("step", S.current);
      if (S.app?.started !== true) {
        void saveCursor?.(null);
      }
      reportStep(String(stepNow()));
      draw();
      return true;
    }
    if (data.skipSources !== undefined) {
      if (skipApps) {
        skipApps();
      } else {
        S.picked = {};
        S.rowWhy = {};
        go(1);
      }
      return true;
    }
    if (data.skip !== undefined) {
      go(1);
      return true;
    }
    return false;
  }

  /** @param {DOMStringMap} data */
  function handleFieldChoiceTap(data) {
    if (data.aiConfirm !== undefined && data.aiConfirm !== "") {
      actions.confirmAi(data.aiConfirm);
      return true;
    }
    if (data.aiCancelConfirm !== undefined) {
      actions.cancelAiConfirm();
      return true;
    }
    if (data.openrouterKeySave !== undefined) {
      void actions.saveOpenRouterKey();
      return true;
    }
    if (data.aiChange !== undefined) {
      actions.changeAiAccount();
      return true;
    }
    if (data.resumeAi !== undefined && data.resumeAi !== "") {
      actions.confirmAi(data.resumeAi);
      return true;
    }
    if (data.deferAi !== undefined) {
      void busy("Setting up Life…", actions.deferAi);
      return true;
    }
    if (data.ai !== undefined && data.ai !== "") {
      actions.pickAi(data.ai);
      return true;
    }
    if (data.bk !== undefined && data.bk !== "") {
      S.folder = S.folders.find((f) => f.path === data.bk) ?? null;
      draw();
      return true;
    }
    if (data.far !== undefined && data.far !== "") {
      S.far = data.far;
      draw();
      return true;
    }
    if (data.lang !== undefined && data.lang !== "") {
      if (
        S.langs[data.lang] &&
        Object.values(S.langs).filter(Boolean).length === 1
      ) {
        return true;
      }
      S.langs[data.lang] = !S.langs[data.lang];
      draw();
      return true;
    }
    if (data.src !== undefined && data.src !== "") {
      toggleSource(data.src);
      return true;
    }
    return false;
  }

  /** Copies `text` to the clipboard and updates the button label honestly on success or failure.
   * @param {HTMLElement} el
   * @param {string} text */
  async function copyWithFeedback(el, text) {
    const prev = el.textContent || "Copy";
    try {
      await navigator.clipboard.writeText(text);
      el.textContent = "Copied";
    } catch {
      el.textContent = "Couldn’t copy";
    }
    setTimeout(() => {
      if (el.isConnected) {
        el.textContent = prev;
      }
    }, 1500);
  }

  /** @param {boolean} wanted */
  function saveReporting(wanted) {
    if (S.reportSaving === true) return;
    S.reportWanted = wanted;
    S.reportFailed = false;
    if (!wanted) void writeReporting(false);
    else draw();
  }

  // This bounded write belongs to setup, not the page Start is leaving.
  /** @param {boolean} on */
  async function writeReporting(on) {
    if (S.reportSaving === true) return;
    stopQueuedReports();
    S.reportSaving = true;
    draw();
    try {
      const result = await runCommand(
        ["settings", "set", "reporting.setup", String(on), "--setup"],
        undefined,
        () => undefined,
        AbortSignal.timeout(20000)
      );
      S.reportFailed = result.code !== 0;
    } catch {
      S.reportFailed = true;
    } finally {
      S.reportSaving = false;
    }
    if (!S.reportFailed) {
      S.settings.reporting = { ...S.settings.reporting, setup: on };
      S.reportWanted = null;
      if (on) reportStep("computer", true);
    }
    if (stepNow() === "computer") draw();
  }

  /** @param {DOMStringMap} data
   * @param {HTMLElement} el */
  function handleActionButtonTap(data, el) {
    if (data.editDetails !== undefined) {
      go(-1);
      return;
    }
    if (data.clearPhone !== undefined) {
      S.phone = "";
      S.drawn = "";
      invalidateYouConfirmation();
      draw();
      return;
    }
    if (data.retryComputer !== undefined) {
      void actions.retryComputer();
      return;
    }
    if (data.retryReport !== undefined) {
      void writeReporting(S.reportWanted === true);
      return;
    }
    if (data.retryWeb !== undefined) {
      void actions
        .readWebStatus()
        .then(draw)
        .catch(() => draw());
      return;
    }
    if (data.stopBackup !== undefined) {
      actions.stopBackup();
      return;
    }
    if (data.checkFar !== undefined) {
      if (retryFar) {
        retryFar();
      } else {
        S.checkingFar = true;
        S.farTimedOut = false;
        draw();
        void readState().finally(() => {
          S.checkingFar = false;
          draw();
        });
      }
      return;
    }
    if (data.checkPair !== undefined) {
      void actions.checkPhone();
      return;
    }
    if (data.reloadQr !== undefined) {
      S.qrFailed = false;
      draw();
      return;
    }
    if (data.copyText !== undefined) {
      void copyWithFeedback(el, data.copyText);
      return;
    }
    if (data.addGoogle !== undefined) {
      const field = document.querySelector("#extra-google");
      if (field instanceof HTMLInputElement) S.extraGoogle = field.value;
      void busy(
        "Finish signing in to Google in your browser…",
        actions.connectAnotherGoogle,
        true
      );
    } else if (data.code !== undefined) {
      void actions.showCode();
    } else if (data.copy !== undefined) {
      void copyWithFeedback(el, S.backupKey ?? "");
    } else if (data.voiceOpenrouter !== undefined) {
      actions.startVoiceFlow();
    } else if (data.retry !== undefined && data.retry !== "") {
      void actions.runFlow(data.retry);
    } else if (data.saveOrigin !== undefined) {
      void busy("Saving the address…", actions.saveOrigin);
    } else if (data.refreshFolders !== undefined) {
      void actions.readFolders();
    } else if (data.checkAgents !== undefined) {
      void busy("Checking accounts…", async () => {
        await readState();
        await readAgents();
      });
    }
  }

  function startComputer() {
    if (S.reportSaving !== true && S.reportFailed !== true) {
      if (S.reportWanted === true) void writeReporting(true);
      else if (S.reportWanted !== false && Boolean(S.settings.reporting?.setup))
        reportStep("computer", true);
    }
    go(1);
  }

  /** @param {HTMLElement} el */
  function tap(el) {
    if (
      S.busy !== null &&
      (stepNow() === "sources" || stepNow() === "computer")
    ) {
      return;
    }
    const data = el.dataset;
    if (data.activityScan !== undefined) {
      void actions.activityScanTap(data.activityScan);
      return;
    }
    if (data.closePage !== undefined) {
      closePage();
      return;
    }
    if (
      data.moveOpen === "arrive" ||
      data.moveOpen === "leave" ||
      data.moveOpen === "resting"
    ) {
      S.moveMode = data.moveOpen;
      if (data.moveFolder !== undefined && data.moveFolder !== "") {
        S.moveFolder = data.moveFolder;
      }
      openExplicitStep("move");
      if (data.moveOpen === "arrive") {
        void ctx.move?.discover(S.moveFolder);
      }
      return;
    }
    if (data.moveStartFresh !== undefined) {
      startComputer();
      return;
    }
    if (data.movePick !== undefined) {
      S.drawn = "";
      S.moveFolder = data.movePick;
      S.moveError = "";
      S.moveErrorCode = "";
      draw();
      return;
    }
    if (data.moveDiscover !== undefined) {
      void ctx.move?.discover(S.moveFolder);
      return;
    }
    if (data.movePrepare !== undefined) {
      void ctx.move?.prepare();
      return;
    }
    if (data.moveResume !== undefined) {
      void ctx.move?.resume();
      return;
    }
    if (data.moveRestore !== undefined) {
      void ctx.move?.restore(false);
      return;
    }
    if (data.moveTakeover !== undefined) {
      void ctx.move?.restore(true);
      return;
    }
    if (data.moveContinue !== undefined) {
      void ctx.move?.continueAfterRestore();
      return;
    }
    if (data.moveList !== undefined) {
      S.done = false;
      sessionStorage.removeItem("done");
      ctx.move?.showList();
      return;
    }
    if (data.moveLine !== undefined && data.moveLine !== "") {
      openExplicitStep(data.moveLine);
      // Its end, or Back, comes back to the list.
      S.returnStep = "move";
      draw();
      return;
    }
    if (data.openStep !== undefined && data.openStep !== "") {
      if (data.openStep === "move") {
        S.moveMode = undefined;
      }
      openExplicitStep(data.openStep);
      if (data.openStep === "backup") {
        void actions.readFolders();
      } else if (data.openStep === "langs") {
        void actions.readVoiceKey().then(draw);
      } else if (data.openStep === "move" && S.app?.started !== true) {
        void ctx.move?.discover();
      }
      return;
    }
    if (data.web === "open" || data.accounts !== undefined) {
      if (data.accounts !== undefined) {
        S.returnStep = stepNow() === "ai" ? "ai" : "";
      }
      openExplicitStep(data.web === "open" ? "address" : "agents");
      return;
    }
    if (data.web !== undefined && data.web !== "") {
      actions.webTap(data.web, data.name);
      return;
    }
    if (agentTap(el) || handleSpeechTap(data)) {
      return;
    }
    if (data.cancel === "ai" && S.flows.ai !== undefined) {
      // Taken at once, also while the pick's own command runs before the first line: it ends the setup after it.
      S.flows.ai.cancelled = true;
      S.flows.ai.lines?.[S.flows.ai.at ?? 0]?.controller?.abort();
      draw();
    }
    if (
      codex.isCodexTap(el) ||
      handleStepControlTap(data) ||
      handleFieldChoiceTap(data)
    ) {
      return;
    }
    handleActionButtonTap(data, el);
  }

  /** Submits an input's primary action on plain Enter without double-submit.
   * @param {HTMLInputElement} input
   * @param {string} buttonSelector */
  const wireHandlers = createWireAndAnswerHandlers({
    S,
    actions,
    answer,
    busy,
    closePage,
    computerScreen: ctx.computerScreen,
    draw,
    finish,
    go,
    move: ctx.move,
    readAgents,
    readState,
    saveReporting,
    startComputer,
    startVoice,
    tap,
    waitForDiscovery: ctx.waitForDiscovery,
  });

  return {
    ...wireHandlers,
    openExplicitStep,
    readAgentSignIn,
  };
}

export default null;
