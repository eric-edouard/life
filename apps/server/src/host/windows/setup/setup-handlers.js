// DOM wiring, click/answer dispatch, and agent-account tap handlers for the Windows setup page (`setup.js`).

import pageNow from "../page-clock.js";
import {
  AGENTS,
  defaultBackupModelOf,
  isAgentRows,
  isAgentStep,
} from "./setup-agents.js";
import { reportStep, runCommand, stopQueuedReports } from "./setup-run.js";
import {
  enterPair,
  hasEnabledSources,
  integrationWithId,
  invalidateYouConfirmation,
  isAnswerOff,
  keepAfterSources,
  picked,
  sources,
  stepAt,
  stepNow,
  needsIdentity,
} from "./setup-state.js";
import {
  elapsedOf,
  invalidPhone,
  isBackupSet,
  isKeyUnread,
  progressOf,
} from "./setup-steps.js";

/**
 * @typedef {{
 *   agentAccess: string | null,
 *   ai: string | null,
 *   app: { backupKeyUnsaved?: boolean, phonePaired?: boolean, speechJob?: { id: string }, started?: boolean } | null,
 *   backupKey: string | null,
 *   checkingFar?: boolean,
 *   busy: { abort: AbortController | null, label: string, since: number } | null,
 *   current: string,
 *   done: boolean,
 *   draftReplies: boolean,
 *   drawn?: string,
 *   email: string,
 *   explicitStep: string,
 *   extraGoogle: string,
 *   far: string | null,
 *   flows: Record<string, { at?: number, cancelled?: boolean, lines?: { controller?: AbortController }[] } | undefined>,
 *   folder: { path: string } | null,
 *   folders: { path: string }[],
 *   langs: Record<string, boolean>,
 *   moveError?: string,
 *   moveErrorCode?: string,
 *   lost?: boolean,
 *   moveFolder?: string,
 *   moveKey?: string,
 *   moveMode?: "arrive" | "leave" | "resting" | "restored",
 *   name: string,
 *   openRouterKey?: string,
 *   origin: string,
 *   pendingAi: string | null,
 *   phone: string,
 *   picked: Record<string, boolean>,
 *   qrFailed?: boolean,
 *   reportFailed: boolean,
 *   reportSaving: boolean,
 *   reportWanted?: boolean | null,
 *   returnStep: string,
 *   rowWhy: Record<string, string | undefined>,
 *   saveWhy: string,
 *   savingOpenRouterKey?: boolean,
 *   settings: { reporting?: { setup?: boolean | [string, number] } },
 *   isCloudForOthers: boolean,
 *   speechChoice: string,
 *   speechProgress: string,
 *   web: { address?: string | null, customPick?: string | null } | null,
 *   webName: string
 * }} SetupHandlersState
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
 *     answerApproval: (id: string, option: string) => Promise<void>,
 *     continueApproval: (id: string) => Promise<void>,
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

const TAP_SELECTOR =
  "[data-accounts],[data-activity-scan],[data-agent-access],[data-ai-change],[data-approval-answer],[data-approval-continue],[data-defer-ai],[data-check-far],[data-check-pair],[data-clear-phone],[data-edit-details],[data-close-page],[data-copy-text],[data-move-continue],[data-move-discover],[data-move-line],[data-move-list],[data-move-open],[data-move-pick],[data-move-prepare],[data-move-restore],[data-move-resume],[data-move-start-fresh],[data-move-takeover],[data-open-step],[data-openrouter-key-save],[data-reload-qr],[data-retry-computer],[data-retry-report],[data-retry-web],[data-web],[data-agent-add-account],[data-agent-backup-account],[data-agent-backup-back],[data-agent-backup-cancel],[data-agent-backup-clear],[data-agent-backup-confirm],[data-agent-backup-model],[data-agent-backup-open],[data-agent-backup-review],[data-agent-cancel],[data-agent-drop],[data-agent-finish],[data-agent-install],[data-agent-keep],[data-agent-off],[data-agent-leave],[data-agent-remove],[data-agent-stay],[data-agent-on],[data-agent-sign-in],[data-agent-sign-out],[data-agent-update],[data-add-google],[data-ai-cancel-confirm],[data-ai-confirm],[data-check-agents],[data-refresh-folders],[data-resume-ai],[data-review],[data-ai],[data-bk],[data-cancel],[data-code],[data-codex-cancel],[data-codex-model],[data-codex-models],[data-codex-remove],[data-codex-retry],[data-codex-update],[data-copy],[data-far],[data-lang],[data-speech],[data-retry],[data-save-origin],[data-skip],[data-skip-sources],[data-stop-backup],[data-src],[data-voice-openrouter]";

/** Each plain control's T3 ask, by the data attribute its chip carries. */
const PLAIN_AGENT_TAPS = [
  ["agentAddAccount", "add-account"],
  ["agentOn", "enable"],
  ["agentOff", "disable"],
  ["agentInstall", "install"],
  ["agentLeave", "sign-out"],
  ["agentDrop", "remove-account"],
  ["agentUpdate", "update"],
];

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

  /** The tab reserved on his Sign in tap (a browser blocks a later open), kept until T3 names the page or the sign-in ends.
   * @type {Window | null} */
  let signInTab = null;

  const closeSignInTab = () => {
    signInTab?.close();
    signInTab = null;
  };

  /** A sign-in's step from T3: its page opened in the reserved tab, kept until it ends; the tab closed when the sign-in
   * ends or goes on with no page to show.
   * @param {string} instanceId
   * @param {unknown} step */
  function showSignIn(instanceId, step) {
    if (!isAgentStep(step)) {
      setSignIn(undefined);
      closeSignInTab();
      return;
    }
    const isOver = ["idle", "succeeded", "cancelled", "failed"].includes(
      step.phase
    );
    if (step.phase === "failed" || step.phase === "idle") {
      AGENTS.why =
        step.message !== undefined && step.message !== ""
          ? step.message
          : "Sign-in ended. Choose Sign in again to get a new code.";
    }
    if (!isOver && step.url !== undefined && signInTab !== null) {
      signInTab.location.href = step.url;
      signInTab = null;
    } else if (isOver || step.phase !== "starting") {
      closeSignInTab();
    }
    if (isOver) {
      AGENTS.popupBlocked = false;
      if (step.phase === "succeeded") {
        window.focus();
      }
    }
    setSignIn(isOver ? undefined : { instanceId, step });
    draw();
  }

  /** A running sign-in's state from T3, read on the page's poll: its page or code once T3 has it. */
  async function readAgentSignIn() {
    const flow = AGENTS.signIn;
    if (flow === undefined || S.busy !== null) {
      return;
    }
    const step = await providersAsk(
      { instanceId: flow.instanceId, op: "sign-in-state" },
      true
    );
    // A failed read ends nothing: only a step T3 returned does.
    if (isAgentStep(step) && AGENTS.signIn === flow && ctx.S.busy === null) {
      showSignIn(flow.instanceId, step);
    }
  }

  /** @param {NonNullable<typeof AGENTS.signIn>} flow */
  function buildAgentFinishRun(flow) {
    /** @type {HTMLInputElement | null} */
    const paste = document.querySelector("#agent-paste");
    /** @type {NodeListOf<HTMLInputElement>} */
    const fields = document.querySelectorAll("[data-agent-field]");
    const values = Object.fromEntries(
      [...fields].map((f) => [f.dataset.agentField ?? "", f.value])
    );
    const pasted = paste === null ? "" : paste.value.trim();
    if (fields.length === 0 && pasted === "") {
      paste?.focus();
      return undefined;
    }
    return async () => {
      const step = await providersAsk({
        flowId: flow.step.flowId,
        instanceId: flow.instanceId,
        op: "finish-sign-in",
        ...(fields.length > 0
          ? { interactionId: flow.step.interactionId, values }
          : { callback: pasted }),
      });
      // A refused answer (a wrong paste) ends nothing: T3's sign-in still waits for the right one.
      if (isAgentStep(step)) {
        showSignIn(flow.instanceId, step);
      }
    };
  }

  /** What a tap on the agents page asks of T3, or undefined when it asks nothing (or isn't the page's).
   * @param {DOMStringMap} d
   * @returns {(() => Promise<unknown>) | undefined} */
  function agentRunOf(d) {
    const flow = AGENTS.signIn;
    const signInId = d.agentSignIn;
    if (signInId !== undefined) {
      AGENTS.backupDraft = undefined;
      S.confirmingDeepSeek = false;
      closeSignInTab();
      signInTab = window.open("", "_blank");
      AGENTS.popupBlocked = signInTab === null;
      if (signInTab !== null) {
        signInTab.opener = null;
      }
      return async () =>
        showSignIn(
          signInId,
          await providersAsk({ instanceId: signInId, op: "sign-in" })
        );
    }
    if (
      d.agentBackupConfirm !== undefined &&
      flow === undefined &&
      AGENTS.backupDraft?.confirming === true
    ) {
      const { instanceId, model } = AGENTS.backupDraft;
      return async () => {
        const reply = await providersAsk({
          confirmed: true,
          instanceId,
          model,
          op: "set-backup",
        });
        if (isAgentRows(reply)) {
          AGENTS.backupDraft = undefined;
        }
      };
    }
    if (d.agentBackupClear !== undefined && flow === undefined) {
      return async () => {
        const reply = await providersAsk({ op: "clear-backup" });
        if (isAgentRows(reply)) {
          AGENTS.backupDraft = undefined;
        }
      };
    }
    if (d.agentFinish !== undefined && flow !== undefined) {
      return buildAgentFinishRun(flow);
    }
    if (d.agentCancel !== undefined && flow !== undefined) {
      return async () => {
        AGENTS.popupBlocked = false;
        setSignIn(undefined);
        closeSignInTab();
        if (flow.step.flowId !== undefined) {
          await providersAsk({
            flowId: flow.step.flowId,
            instanceId: flow.instanceId,
            op: "cancel-sign-in",
          });
        }
      };
    }
    const plain = PLAIN_AGENT_TAPS.find(([key]) => d[key] !== undefined);
    if (plain === undefined) {
      return undefined;
    }
    const [key, op] = plain;
    AGENTS.signingOut = undefined;
    AGENTS.removing = undefined;
    return () => providersAsk({ instanceId: d[key], op });
  }

  /** A tap whose ask failed outside T3's answer (the page lost its server): said on the page.
   * @param {unknown} error */
  function reportAgentTapFailure(error) {
    AGENTS.why = String(error);
    draw();
  }

  /** Handles UI-only backup picker and confirmation state transitions.
   * @param {DOMStringMap} d */
  function backupUiTap(d) {
    if (AGENTS.signIn !== undefined || S.busy !== null) {
      return false;
    }
    const rows = AGENTS.rows ?? [];
    const eligible = rows.filter((a) => (a.backupModels?.length ?? 0) > 0);
    if (d.agentBackupOpen !== undefined) {
      const cur = rows.find((a) => Boolean(a.backupModel));
      const init =
        eligible.find((a) => a.instanceId === cur?.instanceId) ??
        eligible.at(0);
      if (init !== undefined) {
        const keep =
          cur?.instanceId === init.instanceId &&
          init.backupModels?.some((m) => m.id === cur.backupModel) === true;
        AGENTS.signingOut = undefined;
        AGENTS.removing = undefined;
        AGENTS.backupDraft = {
          confirming: false,
          instanceId: init.instanceId,
          model:
            (keep ? cur.backupModel : undefined) ??
            defaultBackupModelOf(init)?.id ??
            "",
        };
        draw();
      }
      return true;
    }
    if (d.agentBackupAccount !== undefined) {
      const picked = eligible.find(
        (a) => a.instanceId === d.agentBackupAccount
      );
      if (picked !== undefined) {
        AGENTS.backupDraft = {
          confirming: false,
          instanceId: picked.instanceId,
          model: defaultBackupModelOf(picked)?.id ?? "",
        };
        draw();
      }
      return true;
    }
    if (d.agentBackupCancel !== undefined) {
      AGENTS.backupDraft = undefined;
      draw();
      return true;
    }
    const draft = AGENTS.backupDraft;
    if (draft === undefined) {
      return false;
    }
    if (d.agentBackupModel !== undefined) {
      AGENTS.backupDraft = {
        ...draft,
        confirming: false,
        model: d.agentBackupModel,
      };
    } else if (d.agentBackupReview !== undefined) {
      AGENTS.backupDraft = { ...draft, confirming: true };
    } else if (d.agentBackupBack !== undefined) {
      AGENTS.backupDraft = { ...draft, confirming: false };
    } else {
      return false;
    }
    draw();
    return true;
  }

  /** A tap on an agent account's control: one ask of T3, then the accounts read again. Whether the tap was the page's.
   * @param {HTMLElement} el */
  function agentTap(el) {
    const d = el.dataset;
    // Sign out signs him out across this PC, and Remove drops an added account: each asks once, in the row.
    if (d.agentSignOut !== undefined || d.agentStay !== undefined) {
      AGENTS.signingOut = d.agentSignOut;
      draw();
      return true;
    }
    if (d.agentRemove !== undefined || d.agentKeep !== undefined) {
      AGENTS.removing = d.agentRemove;
      draw();
      return true;
    }
    if (backupUiTap(d)) {
      return true;
    }
    const isAgentControl = Object.keys(d).some((k) => k.startsWith("agent"));
    if (!isAgentControl) {
      return false;
    }
    if (S.busy !== null) {
      return true;
    }
    const run = agentRunOf(d);
    if (run === undefined) {
      return true;
    }
    bumpAgentTaps();
    busy("Asking your agents…", async () => {
      // A tap starts afresh; what went wrong stays until his next one, never cleared by a read.
      AGENTS.why = "";
      await run();
      await readAgents();
    }).catch(reportAgentTapFailure);
    return true;
  }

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
    if (data.agentAccess === "full" || data.agentAccess === "ask") {
      S.agentAccess = data.agentAccess;
      draw();
      return true;
    }
    if (
      data.approvalAnswer !== undefined &&
      typeof data.approvalId === "string" &&
      data.approvalId !== "" &&
      typeof data.approvalOption === "string" &&
      data.approvalOption !== ""
    ) {
      void actions.answerApproval(data.approvalId, data.approvalOption);
      return true;
    }
    if (
      data.approvalContinue !== undefined &&
      typeof data.approvalId === "string" &&
      data.approvalId !== ""
    ) {
      void actions.continueApproval(data.approvalId);
      return true;
    }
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
    if (S.reportSaving) return;
    S.reportWanted = wanted;
    S.reportFailed = false;
    if (!wanted) void writeReporting(false);
    else draw();
  }

  // This bounded write belongs to setup, not the page Start is leaving.
  /** @param {boolean} on */
  async function writeReporting(on) {
    if (S.reportSaving) return;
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
    if (!S.reportSaving && !S.reportFailed) {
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
  function submitOnEnter(input, buttonSelector) {
    input.onkeydown = (event) => {
      if (
        event.key !== "Enter" ||
        event.isComposing ||
        event.repeat ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        S.busy !== null
      ) {
        return;
      }
      const button = document.querySelector(buttonSelector);
      if (
        button instanceof HTMLButtonElement &&
        button.hidden === false &&
        !button.disabled
      ) {
        event.preventDefault();
        button.click();
      }
    };
  }

  /** @param {HTMLElement} body */
  function wireWebInput(body) {
    const restore = body.querySelector("[data-move-restore]");
    const syncRestore = () => {
      if (restore instanceof HTMLButtonElement) {
        restore.disabled =
          S.lost === true ||
          !(S.moveFolder ?? "").trim() ||
          !(S.moveKey ?? "").trim();
      }
    };
    const moveFolderInput = body.querySelector("[data-move-folder-input]");
    if (moveFolderInput instanceof HTMLInputElement) {
      // patch() can reuse an edited input when the original tile is selected again.
      const folder = S.moveFolder ?? moveFolderInput.value;
      if (moveFolderInput.value !== folder) moveFolderInput.value = folder;
      const warning = body.querySelector("[data-move-active-elsewhere]");
      if (warning instanceof HTMLElement) warning.hidden = false;
      const originalFolder = folder.trim();
      if (folder !== "") S.moveFolder = folder;
      syncRestore();
      moveFolderInput.oninput = () => {
        const changed = moveFolderInput.value.trim() !== originalFolder;
        if (changed && S.moveErrorCode === "active_elsewhere") {
          S.moveErrorCode = "";
          S.moveError = "";
        }
        if (warning instanceof HTMLElement) warning.hidden = changed;
        S.moveFolder = moveFolderInput.value;
        syncRestore();
      };
    }
    const moveKeyInput = body.querySelector("[data-move-key-input]");
    if (moveKeyInput instanceof HTMLInputElement) {
      moveKeyInput.oninput = () => {
        S.moveKey = moveKeyInput.value;
        syncRestore();
      };
    }
    const openRouterKeyInput = body.querySelector(
      "[data-openrouter-key-input]"
    );
    if (openRouterKeyInput instanceof HTMLInputElement) {
      openRouterKeyInput.oninput = () => {
        S.openRouterKey = openRouterKeyInput.value;
        const btn = body.querySelector("[data-openrouter-key-save]");
        if (btn instanceof HTMLButtonElement) {
          btn.disabled =
            S.savingOpenRouterKey === true ||
            openRouterKeyInput.value.trim().length === 0;
        }
      };
    }
    const webInput = body.querySelector("#web-name");
    if (!(webInput instanceof HTMLInputElement)) {
      return;
    }
    // Set here and not in the markup, so a redraw while he types never replaces the field.
    const show = () => {
      if (webInput.value !== S.webName) {
        webInput.value = S.webName;
      }
    };
    show();
    webInput.oninput = () => {
      actions.typeWebName(webInput.value);
      show();
    };
    submitOnEnter(webInput, "#go");
  }

  /** ArrowUp/ArrowDown/ArrowLeft/ArrowRight navigation between radio `.opt` cards in a `role="radiogroup"`.
   * @param {HTMLElement} body */
  function wireRadioGroups(body) {
    for (const group of body.querySelectorAll('[role="radiogroup"]')) {
      if (!(group instanceof HTMLElement)) {
        continue;
      }
      group.onkeydown = (event) => {
        if (
          !["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft"].includes(
            event.key
          )
        ) {
          return;
        }
        const radios = [
          ...group.querySelectorAll('.opt[role="radio"]:not(:disabled)'),
        ].filter((el) => el instanceof HTMLButtonElement);
        const current =
          event.target instanceof Element
            ? event.target.closest('.opt[role="radio"]')
            : null;
        const at =
          current instanceof HTMLButtonElement ? radios.indexOf(current) : -1;
        if (at === -1 || radios.length < 2) {
          return;
        }
        event.preventDefault();
        const step =
          event.key === "ArrowDown" || event.key === "ArrowRight" ? 1 : -1;
        const nextIndex = (at + step + radios.length) % radios.length;
        radios[nextIndex]?.click();
        const updated = [
          ...body.querySelectorAll(
            '[role="radiogroup"] .opt[role="radio"]:not(:disabled)'
          ),
        ][nextIndex];
        if (updated instanceof HTMLElement) {
          updated.focus();
        }
      };
    }
  }

  /** Every control of the step it draws: each a tap on one command or one answer. */
  function wire() {
    /** @type {HTMLElement | null} */
    const body = document.querySelector("#body");
    if (body === null) {
      return;
    }
    /** @type {NodeListOf<HTMLElement>} */
    const all = body.querySelectorAll(TAP_SELECTOR);
    for (const el of all) {
      el.onclick = () => tap(el);
    }
    wireWebInput(body);
    wireRadioGroups(body);
    const syncGo = () => {
      /** @type {HTMLButtonElement | null} */
      const goButton = document.querySelector("#go");
      if (goButton === null) {
        return;
      }
      const label = answer();
      goButton.hidden = label === null || label === "";
      goButton.disabled = isAnswerOff();
      goButton.textContent = label ?? "";
    };
    /** @type {HTMLInputElement | null} */
    const draftReplies = body.querySelector("[data-draft-replies]");
    if (draftReplies !== null) {
      draftReplies.onchange = () => {
        S.draftReplies = draftReplies.checked;
      };
    }
    /** @type {HTMLInputElement | null} */
    const setupReport = body.querySelector("[data-setup-report]");
    if (setupReport !== null) {
      setupReport.onchange = () => {
        saveReporting(setupReport.checked);
      };
    }
    /** @type {HTMLInputElement | null} */
    const name = body.querySelector("#name");
    if (name !== null) {
      name.oninput = () => {
        S.name = name.value;
        invalidateYouConfirmation();
        syncGo();
      };
      submitOnEnter(name, "#go");
    }
    /** @type {HTMLInputElement | null} */
    const email = body.querySelector("#email");
    if (email !== null) {
      email.oninput = () => {
        S.email = email.value;
        invalidateYouConfirmation();
      };
      submitOnEnter(email, "#go");
    }
    /** @type {HTMLInputElement | null} */
    const phone = body.querySelector("#phone");
    if (phone !== null) {
      phone.oninput = () => {
        S.phone = phone.value;
        invalidateYouConfirmation();
        const bad = invalidPhone(S.phone);
        phone.setAttribute("aria-invalid", bad ? "true" : "false");
        /** @type {HTMLElement | null} */
        const why = body.querySelector("#phone-why");
        if (why !== null) {
          why.hidden = !bad;
        }
        syncGo();
      };
      submitOnEnter(phone, "#go");
    }
    /** @type {HTMLInputElement | null} */
    const extraGoogle = body.querySelector("#extra-google");
    if (extraGoogle !== null) {
      extraGoogle.oninput = () => {
        S.extraGoogle = extraGoogle.value;
      };
      submitOnEnter(extraGoogle, "[data-add-google]");
    }
    /** @type {HTMLInputElement | null} */
    const origin = body.querySelector("#origin");
    if (origin !== null) {
      origin.oninput = () => {
        S.origin = origin.value;
      };
      submitOnEnter(origin, "[data-save-origin]");
    }
  }

  /** Cancel stops Google's sign-in alone: the foot stays busy until the other ticked sources are saved. */
  function cancelAnswer() {
    const abort = S.busy?.abort ?? null;
    const isGoogle = stepNow() === "sources" && abort !== null;
    abort?.abort();
    if (isGoogle) {
      S.rowWhy.google = "Sign-in stopped. You can connect Google later.";
      draw();
    }
  }

  async function answerSources() {
    const list = /** @type {{ id: string, state: string }[]} */ (sources());
    const fresh = list.filter((x) => S.picked[x.id] && x.state === "off");
    if (fresh.length === 0) {
      go(1);
      return;
    }
    await busy(
      fresh.some((x) => x.id === "google")
        ? "Finish signing in to Google in your browser…"
        : "Connecting…",
      actions.connectAll,
      true
    );
  }

  /** @type {Record<string, (() => void | Promise<void>) | undefined>} */
  const STEP_ANSWER_HANDLERS = {
    address: () => actions.answerAddress(),
    agents: async () => {
      S.confirmingDeepSeek = false;
      if (S.app?.started === false) {
        go(-stepAt());
        return;
      }
      if (S.returnStep !== "") {
        const backTo = S.returnStep;
        S.returnStep = "";
        if (backTo === "move") {
          ctx.move?.showList();
          return;
        }
        S.explicitStep = backTo;
        S.current = backTo;
        sessionStorage.setItem("explicitStep", backTo);
        sessionStorage.setItem("step", backTo);
        await readState();
        await readAgents();
        draw();
        return;
      }
      finish();
    },
    ai: () => {
      if (S.confirmingDeepSeek === true) {
        if (S.app?.started === false) {
          S.confirmingDeepSeek = false;
          S.pendingAi = "openrouter";
          if (S.agentAccess !== null) {
            actions.confirmAi("openrouter");
          } else {
            draw();
          }
        } else {
          actions.confirmAi("openrouter");
        }
      } else if (S.app?.started === false && S.flows.ai === undefined) {
        if (S.agentAccess !== null && S.pendingAi !== null) {
          actions.confirmAi(S.pendingAi);
        }
      } else {
        go(1);
      }
    },
    backup: async () => {
      if (S.backupKey !== null && S.backupKey !== "") {
        await busy("Saving…", actions.savedKey);
        return;
      }
      if (isKeyUnread(S)) {
        return;
      }
      if (isBackupSet(S)) {
        go(1);
        return;
      }
      await busy("Setting up the copy…", actions.startBackup);
      // No key to save: a phone keeps it.
      if (stepNow() === "backup" && isBackupSet(S)) {
        go(1);
      }
    },
    computer: async () => {
      const lookup = ctx.waitForDiscovery();
      if (lookup !== undefined) {
        await busy("Looking for a Life backup…", () => lookup);
      }
      if (
        stepNow() === "computer" &&
        answer() !== null &&
        !S.done &&
        !isAnswerOff()
      ) {
        startComputer();
      }
    },
    computer_screen: () => ctx.computerScreen.answered(),
    far: async () => {
      if (hasEnabledSources() !== true) {
        go(1);
        return;
      }
      if (picked() === null) {
        return;
      }
      await busy("Saving…", actions.readFrom);
    },
    langs: () => busy("Saving…", startVoice),
    pair: () => go(-stepAt()),
    sources: answerSources,
    identity: () => go(1),
  };

  /** The foot's one answer, by the step it is on. */
  async function answered() {
    if (S.busy !== null) {
      return;
    }
    if (S.done) {
      if (S.app?.phonePaired === true) closePage();
      else window.location.assign("/overview");
      return;
    }
    const rawStep = /** @type {unknown} */ (
      needsIdentity() ? "identity" : stepNow()
    );
    if (typeof rawStep === "string") {
      await STEP_ANSWER_HANDLERS[rawStep]?.();
    }
  }

  /** The long step's progress block, filled in place from the latest line: a `(NN%)` line fills the bar to that share,
   * any other line runs it as indeterminate with the line as its label. */
  function fillProgress() {
    const block = document.querySelector("#progress");
    if (block === null) {
      return;
    }
    const { label, pct } = progressOf(S.speechProgress);
    const longer = /longer than usual/i.test(label);
    block.classList.toggle("slow", longer);
    const labelEl = block.querySelector(".plabel");
    if (labelEl !== null) {
      labelEl.textContent = label;
    }
    const bar = block.querySelector(".bar");
    if (bar !== null) {
      bar.classList.toggle("indet", pct === null);
      /** @type {HTMLElement | null} */
      const fill = bar.querySelector("i");
      if (fill !== null) {
        fill.style.width = pct === null ? "" : `${pct}%`;
      }
    }
    const pctEl = block.querySelector(".ppct");
    if (pctEl !== null) {
      pctEl.textContent = pct === null ? "" : `${Math.round(pct)}%`;
    }
  }

  /** Every second: each clock on the page shows how long its step has run, and a note held for a long wait shows once
   * its time comes. Nothing is redrawn. */
  function tick() {
    const now = pageNow();
    for (const el of document.querySelectorAll("[data-since]")) {
      el.textContent = elapsedOf(
        now - Number(/** @type {HTMLElement} */ (el).dataset.since)
      );
    }
    for (const el of document.querySelectorAll("[data-show-after]")) {
      /** @type {HTMLElement} */ (el).hidden =
        now < Number(/** @type {HTMLElement} */ (el).dataset.showAfter);
    }
  }

  return {
    answered,
    cancelAnswer,
    fillProgress,
    openExplicitStep,
    readAgentSignIn,
    tick,
    wire,
  };
}

export default null;
