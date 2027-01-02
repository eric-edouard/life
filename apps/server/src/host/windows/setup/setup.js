// Setup's page on Windows: the Mac's setup window (apps/mac/Sources/LifeApp/SetupWindow.swift), step by step, as the
// approved design draws it (docs/design/2026-11-28-onboarding). It reads the state again every 3 seconds and runs setup's
// helper commands through the supervisor (`POST /run`, allowlisted there): a step whose answer is known is skipped, and every
// answer is one command, one settings write or one page in his browser.

import {
  followDiagnostics,
  iconOf,
} from "../../status/overview/overview-draw.js";
import pageNow from "../page-clock.js";
import { createSetupActions } from "./setup-actions.js";
import { fillWebStatus, isWebAddressSettling } from "./setup-address.js";
import {
  AGENTS,
  createCodexActions,
  isAgentRows,
  parsedOf,
} from "./setup-agents.js";
import { createComputerScreen } from "./setup-computer-screen.js";
import { createSetupHandlers } from "./setup-handlers.js";
import { messagingStep } from "./setup-messaging.js";
import { createMoveActions, effectiveMoveMode } from "./setup-move.js";
import {
  json,
  READ_TIMEOUT_MS,
  readJson,
  fetchSetupCursor,
  reportStep,
  runCommand,
  SLOW_READ_TIMEOUT_MS,
  postSetupCursor,
} from "./setup-run.js";
import {
  aiIntegration,
  aiPicks,
  confirmYouDraft,
  enterPair,
  FAR,
  hasEnabledSources,
  hasPairedPendantIn,
  hasUnfinishedFirstRun,
  integrationWithId,
  isAlone,
  isAnswerOff,
  isFinished,
  isInSourceFlow,
  isMemoryAiReady,
  keepAfterSources,
  isYouConfirmed,
  invalidateYouConfirmation,
  needsIdentity,
  LANGS,
  creditsDone,
  live,
  memoryLanguage,
  messagingApps,
  nextStep,
  notePhoneOnPairStep,
  phoneOriginProblem,
  picked,
  progressDotKeyOf,
  progressSteps,
  provider,
  S as setupState,
  savedStepOf,
  skipAppsDestination,
  sources,
  STEPS,
  stepAt,
  stepNow,
} from "./setup-state.js";
import {
  createStepsUI,
  invalidPhone,
  isBackupSet,
  isKeyUnread,
  speechScopeOf,
  speechStatusOf,
  stepAnswerOf,
} from "./setup-steps.js";
import { voiceStep } from "./setup-voice.js";
import { olderChatsPart, whatsappSetup } from "./setup-whatsapp.js";

/**
 * @typedef {{ path: string, name?: string }} SetupFolder
 * @typedef {{ abort: AbortController | null, label: string, since: number }} SetupBusy
 * @typedef {{ running?: boolean, at?: number, lines?: { controller?: AbortController }[], cancellable?: boolean, done?: boolean, why?: string }} SetupFlow
 * @typedef {{ diagnosticsSince?: number | null, speechJob?: {id:string, model:string, state:string, since:number, line:string}, backupKeyUnsaved?: boolean, backupKeyWaitsForPhone?: boolean, moveParked?: boolean, owner?: { name?: string, email?: string, languages?: string[], phone?: string }, phonePaired?: boolean, phonePairProblem?: string, started?: boolean, transcriptionStatus?: string, setup?: { aiPicks?: { id: string }[] } }} SetupApp
 * @typedef {{ speech?: boolean | { model?: string, recheck?: string }, model?: string, recheck?: string, suggestedName?: string }} SetupComputer
 * @typedef {{ id: string, state?: string, group?: string, isHiddenInSetup?: boolean }} SetupIntegration
 * @typedef {{ aiDeferred?: boolean, engine?: string, sources?: string[], backup?: { repository: string } | null, voice?: { transcriber?: string }, connector?: { origin?: string } }} SetupSettings
 * @typedef {{ address?: string | null, name?: string | null, canChange?: boolean, pendingName?: string | null, refused?: string | null, customPick?: string | null, expires?: string | null, renewFailed?: string | null }} SetupWeb
 * @typedef {Object} SetupPageState
 * @property {SetupWeb | null} web
 * @property {string} webName
 * @property {{ reason?: string, status: string, suggestions?: string[] } | null} webCheck
 * @property {boolean} webOwn
 * @property {string[]} webPassed
 * @property {"later" | "making" | "picking" | "waiting"} webPhase
 * @property {string} webRefused
 * @property {string} webState
 * @property {string | null} ai
 * @property {SetupApp | null} app
 * @property {string | null} backupKey
 * @property {boolean} isKeyReadFailed
 * @property {string} backupWhy
 * @property {boolean} checkedBackup
 * @property {boolean} langsRead
 * @property {boolean} checkedFolders
 * @property {boolean} checkingFolders
 * @property {string} code
 * @property {number} codeTimer
 * @property {SetupComputer | false | null} computer
 * @property {string | null} setupCursor
 * @property {string} recoveryReturn
 * @property {boolean} recoveringKey
 * @property {boolean} sawPendingKey
 * @property {boolean} unloading
 * @property {string} current
 * @property {boolean} done
 * @property {boolean} started
 * @property {string} drawn
 * @property {boolean} endsAfterKey
 * @property {string} email
 * @property {string} explicitStep
 * @property {string} extraGoogle
 * @property {string | null} far
 * @property {{ ai?: SetupFlow, voice?: SetupFlow, voiceDone?: SetupFlow }} flows
 * @property {SetupFolder | null} folder
 * @property {SetupFolder[]} folders
 * @property {boolean} hasBackup
 * @property {SetupIntegration[]} ints
 * @property {string} key
 * @property {Record<string, boolean>} langs
 * @property {string} link
 * @property {string} markSvg
 * @property {boolean} [moveSourcesLoaded]
 * @property {string} name
 * @property {boolean} needsAI
 * @property {boolean} keepsAI
 * @property {string} openedUrl
 * @property {string} origin
 * @property {string} originWhy
 * @property {boolean} checkingPair
 * @property {boolean | undefined} pairedAtEntry
 * @property {number} pairSince
 * @property {string} phone
 * @property {Record<string, boolean>} picked
 * @property {Record<string, string | undefined>} rowWhy
 * @property {string} saveWhy
 * @property {SetupSettings} settings
 * @property {boolean} isCloudForOthers
 * @property {boolean} isAfterSources
 * @property {string} speechChoice
 * @property {string} speechProgress
 * @property {boolean} voiceKeySet
 * @property {boolean} lost
 * @property {SetupBusy | null} busy
 */

const S = /** @type {SetupPageState} */ (/** @type {unknown} */ (setupState));

// MARK: - The supervisor
/** A helper command (`runCommand`); a page it opened in his browser (`open: <url>`) is drawn at once: the supervisor
 * opened it there, and the step says so.
 * @param {string[]} args
 * @param {string | undefined} input
 * @param {((line: string) => void) | undefined} onLine
 * @param {AbortSignal | undefined} signal */
function command(args, input, onLine, signal) {
  if (S.unloading === true) {
    return Promise.resolve({
      aborted: true,
      code: -1,
      error: "Cancelled.",
      lines: [],
      out: "",
    });
  }
  // Each command's stream belongs to the page it started on: leaving that page (or the tab) aborts it, so a stream the
  // page no longer shows never holds one of the browser's few connections to this host.
  const own = new AbortController();
  const running = { own, page: shownStep() };
  RUNNING.add(running);
  return runCommand(
    args,
    input,
    /** @param {string} line */ (line) => {
      if (line.startsWith("open: ")) {
        S.openedUrl = line.slice(6).trim();
        draw();
      }
      onLine?.(line);
    },
    signal ? AbortSignal.any([signal, own.signal]) : own.signal
  ).finally(() => {
    RUNNING.delete(running);
  });
}
/** The commands whose streams are open, each with the page it started on.
 * @type {Set<{own: AbortController, page: string}>} */
const RUNNING = new Set();
/** Aborts every open command stream but those of `page` (all of them when `page` is empty: the tab is going). Called on
 * his own moves only (Back, an answer that moves on, Skip, the closing screen, Review, the tab going): a step that
 * changes under a running command (its answer landing in a poll) never cuts it. */
function abortStreamsOutside(page) {
  for (const running of RUNNING) {
    if (running.page === page) {
      continue;
    }
    running.own.abort();
    RUNNING.delete(running);
  }
}
addEventListener("pagehide", () => {
  S.unloading = true;
  actions.clearActivityScan();
  document.querySelector("#activity-qr")?.replaceChildren();
  clearFarTimer();
  move.stop();
  abortStreamsOutside("");
});

/** Bounded 5-second loading timer for History ("How far back") counting. */
const FAR_LOAD_LIMIT_MS = 5000;
let farTimer = 0;
function clearFarTimer() {
  clearTimeout(farTimer);
  farTimer = 0;
}
function startFarTimer() {
  clearFarTimer();
  S.farTimedOut = false;
  S.farSince = pageNow();
  farTimer = Number(
    setTimeout(() => {
      farTimer = 0;
      const choices = aiIntegration()?.howFarBack?.choices ?? [];
      if (stepNow() === "far" && choices.length === 0) {
        S.farTimedOut = true;
        draw();
      }
    }, FAR_LOAD_LIMIT_MS)
  );
}
function retryFar() {
  S.checkingFar = true;
  startFarTimer();
  draw();
  void readState().finally(() => {
    S.checkingFar = false;
    draw();
  });
}

/** Persists the durable first-run cursor on the authenticated setup server.
 * @param {string | null} step */
async function saveCursor(step) {
  S.setupCursor = step;
  return await postSetupCursor(step);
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
const codex = createCodexActions({ command, draw, json, readState, state: S });
async function readSettings() {
  const settings = /** @type {SetupSettings | null} */ (
    /** @type {unknown} */ (await readJson("/settings"))
  );
  if (settings !== null) S.settings = settings;
}

/** The whole state a fresh look gives: what `life app` and `life settings` answer (`/app`, `/settings`: read in the page's
 * own process), and the integrations. */
async function readState(quick = false) {
  // Each read lands on its own (each with its own timeout): a slow one never holds the others, and `/app` alone
  // decides whether Life answers and whether his phone paired.
  await Promise.all([
    readApp(),
    readSettings(),
    !quick &&
      readJson("/integrations", SLOW_READ_TIMEOUT_MS).then((integrations) => {
        if (integrations) {
          S.ints = integrations;
        }
      }),
  ]);
  settleFailedAi();
  // A backup that landed after he left pairing for later: no phone is coming for its key.
  if (S.done === true && S.app?.backupKeyWaitsForPhone === true) {
    await actions.stopWaitingForPhone();
  }
  await actions.readUnsavedKey();
  if (
    S.app?.started === true &&
    S.app.backupKeyUnsaved === true &&
    S.app.moveParked !== true &&
    (S.done === true ? S.backupKey !== null : stepNow() !== "backup")
  ) {
    // A backup he stopped waiting for was made, or its key can be read again: recovery temporarily interrupts routing.
    interruptForKeyRecovery();
    await actions.readUnsavedKey();
  }
}
/** Memory works on the pick he saved: a sign-in or a payment that landed after its failure, whose old words must go.
 * DeepSeek's needs its credits seen, and says nothing of Claude's sign-in: the first two lines of "Claude and
 * DeepSeek". */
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
let appReads = 0;
let appTaken = 0;
/** Reads `/app`. An answer that comes after a later read's is dropped: a hung read never undoes a newer good one. */
async function readApp() {
  appReads += 1;
  const read = appReads;
  const app = /** @type {SetupApp | null} */ (
    /** @type {unknown} */ (await readJson("/app"))
  );
  if (read > appTaken) {
    appTaken = read;
    takeApp(app);
  }
}
/** `/app`'s answer, or null when Life didn't answer in time: then the page says Life stopped answering.
 * @param {SetupApp | null} app */
function takeApp(app) {
  S.lost = app === null;
  if (app) {
    S.app = app;
    followDiagnostics(app.diagnosticsSince);
    if (app.backupKeyUnsaved === true) {
      S.sawPendingKey = true;
    } else if (
      app.backupKeyUnsaved === false &&
      S.sawPendingKey === true &&
      (S.backupKey !== null || S.recoveringKey === true)
    ) {
      // Authoritative pending -> cleared observed (e.g. saved on phone): release key and continue.
      S.backupKey = null;
      S.sawPendingKey = false;
      leaveKey();
    }
    const { speechJob: job } = app;
    S.speechProgress = job?.state === "running" ? job.line : "";
    if (
      job?.state === "installed" &&
      job.model !== "recognition" &&
      S.computer !== null &&
      S.computer !== false &&
      Boolean(S.computer.speech) &&
      typeof S.computer.speech === "object"
    ) {
      Object.assign(S.computer.speech, {
        model: job.model,
        recheck: undefined,
      });
    }
    if (app.owner) {
      if (!S.name && typeof app.owner.name === "string") {
        S.name = app.owner.name;
      }
      if (!S.email && typeof app.owner.email === "string") {
        S.email = app.owner.email;
      }
      if (!S.phone && typeof app.owner.phone === "string") {
        S.phone = app.owner.phone;
      }
    }
    if (!S.langsRead) {
      S.langsRead = true;
      const saved = app.owner?.languages ?? [];
      if (saved.length > 0) {
        S.langs = Object.fromEntries(saved.map((name) => [name, true]));
      }
    }
    watchPhone();
  }
  // Here and not in `draw`: a redraw waits while he types, and for the slower reads.
  syncContact();
}

/** A page opened from the move's list goes back to it. */
function returnToMoveList() {
  if (S.returnStep !== "move") {
    return false;
  }
  S.returnStep = "";
  abortStreamsOutside("move");
  actions.hideCode(false);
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
  handlers.openExplicitStep("voice");
  return true;
}

/** @param {number} by */
function go(by) {
  let keepExplicit = "";
  const from = stepNow();
  if (by === 1) {
    if (needsIdentity()) {
      if (!S.name.trim() || invalidPhone(S.phone)) {
        return;
      }
      confirmYouDraft();
      draw();
      return;
    }
    if (returnToMoveList() || returnToVoice()) {
      return;
    }
    const next = nextStep();
    if (next === null) {
      finish();
      return;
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
    return;
  } else if (
    by === -1 &&
    from === "ai" &&
    S.app?.started === false &&
    isYouConfirmed()
  ) {
    invalidateYouConfirmation();
    draw();
    return;
  } else if (by === -1 && from === "move") {
    move.leaveArrive();
    return;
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
  abortStreamsOutside(S.current);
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
    actions.readVoiceKey().then(draw);
  } else if (S.current === "pair") {
    enterPair(S.app);
  } else if (S.current === "backup") {
    actions.readFolders(false, by);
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

// MARK: - Drawing

const stepContext = {
  aiIntegration,
  aiPicks,
  FAR,
  hasEnabledSources,
  integrationWithId,
  LANGS,
  phoneOriginProblem,
  picked,
  provider,
  S,
  sources,
};
/** The page shown: the closing screen once setup is done, else the step he is on. */
const shownStep = () =>
  S.done ? "done" : needsIdentity() ? "identity" : stepNow();
/** @type {ReturnType<typeof voiceStep>} */
const voice = voiceStep({
  busy,
  command,
  draw,
  leave: finish,
  open: (step) => {
    if (step === "langs") {
      S.returnStep = "voice";
    }
    handlers.openExplicitStep(step);
    if (step === "langs") {
      void actions.readVoiceKey().then(draw);
    }
  },
  shown: () => String(shownStep()),
});
const computerScreen = createComputerScreen({
  busy,
  command: (args) => command(args),
  draw,
  finish,
  go,
  json,
  refresh: () => readState(true),
  writeSetting: (key, value) => actions.writeSetting(key, value),
});
const whatsapp = whatsappSetup(draw);
const messaging = messagingStep({
  apps: messagingApps,
  command,
  draw,
  hasMessaging: () =>
    S.settings.sources?.includes("whatsapp") === true ||
    messagingApps().some((x) => x.state !== "off"),
  leave: () => go(1),
  olderChats: () => olderChatsPart(whatsapp.view),
  refresh: () => readState().then(draw),
});
const move = createMoveActions({
  command,
  draw,
  finish,
  readApp,
  readScreen: () => computerScreen.read(),
  readState,
  S,
  shownStep,
});
const STEPS_UI = createStepsUI({
  ...stepContext,
  computerScreenPage: computerScreen.page,
  messagingPage: messaging.page,
  voicePage: voice.page,
});
/** The one cream answer at the foot, or none while the step has nothing to answer. */
const answer = () => {
  const quiet = quietStep();
  return quiet ? quiet.answers().go : stepAnswerOf(shownStep(), stepContext);
};
/** The step whose quiet answer has words of its own, or none.
 * @returns {{ answers: () => { go: string | null, isOff?: boolean, skip: string | null } } | undefined} */
const quietStep = () =>
  ({ computer_screen: computerScreen, messaging, voice })[shownStep()];

/** @type {Promise<void> | undefined} */
let welcomeDiscovery;
function enterDrawnStep(step) {
  if (step === "address") {
    actions.enterAddress();
  } else if (step === "agents") {
    void loadAccounts();
  } else if (step === "ai" && S.app?.started === true) {
    void readAgents(true).then(draw);
  } else if (step === "backup") {
    void actions.readBackupCheck().then(draw);
  } else if (step === "computer") {
    if (S.app?.started !== true && S.moveSourcesLoaded !== true) {
      welcomeDiscovery = move
        .discover(undefined, { silent: true })
        .finally(() => {
          welcomeDiscovery = undefined;
        });
    }
  } else if (step === "move") {
    if (S.started && S.app?.started !== true && S.moveSourcesLoaded !== true) {
      void move.discover();
    }
  } else if (step === "computer_screen") {
    void computerScreen.enter();
  } else if (step === "done") {
    if (S.ints.length === 0) {
      void readState(false).then(draw);
    }
    if (S.app?.started === true) {
      void readAgents(true).then(draw);
      void actions.readBackupCheck().then(draw);
      if (S.app.phonePaired !== true) {
        void actions.readApprovals().then(draw);
      }
    }
    if (S.app?.phonePaired === true) {
      void actions
        .readWebStatus()
        .then(draw)
        .catch(() => undefined);
    }
  } else if (step === "pair") {
    actions.maybeAutoShowCode();
  } else if (step === "voice") {
    voice.enter();
  }
}

function syncFooter() {
  const dots = document.querySelector("#dots");
  const dotsSteps = S.done ? [] : progressSteps();
  const currentIdx = Math.max(
    0,
    dotsSteps.indexOf(progressDotKeyOf(String(stepNow())))
  );
  dots.hidden = S.done || dotsSteps.length <= 1;
  if (!dots.hidden) {
    dots.setAttribute("role", "progressbar");
    dots.setAttribute("aria-valuemin", "1");
    dots.setAttribute("aria-valuemax", String(dotsSteps.length));
    dots.setAttribute("aria-valuenow", String(currentIdx + 1));
    dots.setAttribute(
      "aria-label",
      `Step ${currentIdx + 1} of ${dotsSteps.length}`
    );
  } else {
    dots.removeAttribute("role");
    dots.removeAttribute("aria-valuemin");
    dots.removeAttribute("aria-valuemax");
    dots.removeAttribute("aria-valuenow");
    dots.removeAttribute("aria-label");
  }
  const dotsHtml = dotsSteps
    .map(
      (_step, i) =>
        `<i aria-hidden="true" class="${i === currentIdx ? "on" : ""}"></i>`
    )
    .join("");
  if (dots.innerHTML !== dotsHtml) {
    dots.innerHTML = dotsHtml;
  }
  /** @type {HTMLButtonElement} */
  const back = document.querySelector("#back");
  const claudeRunning =
    stepNow() === "ai" &&
    (S.ai === "claude" || S.ai === "both") &&
    S.flows.ai !== undefined &&
    S.flows.ai.running === true;
  const canBackOnMove =
    shownStep() === "move" &&
    effectiveMoveMode(S) === "arrive" &&
    (S.moveBusy ?? "") === "";
  const backupKeyHeld =
    shownStep() === "backup" &&
    (Boolean(S.backupKey) || isKeyUnread(S) || S.recoveringKey === true);
  back.hidden =
    backupKeyHeld ||
    (!canBackOnMove &&
      ((S.returnStep !== "move" && S.returnStep !== "voice") ||
        Boolean(S.busy) ||
        S.done) &&
      ((shownStep() !== "voice" &&
        !isInSourceFlow() &&
        !(shownStep() === "computer_screen" && S.screenAt > 0) &&
        ((S.current !== "far" && stepAt() <= 0) ||
          isAlone() ||
          S.explicitStep === "sources")) ||
        (S.app?.started !== true && S.explicitStep === "pair") ||
        claudeRunning ||
        Boolean(S.busy) ||
        S.done));
  /** @type {HTMLButtonElement} */
  const goButton = document.querySelector("#go");
  const label = answer();
  goButton.hidden = !(label || S.busy);
  goButton.disabled = isAnswerOff() || quietStep()?.answers().isOff === true;
  if (S.busy) {
    // Built once per answer: a poll that rebuilt it would blank the clock and restart the spinner.
    const key = `${S.busy.since} ${S.busy.label}`;
    if (goButton.dataset.busy !== key || !goButton.querySelector(".clock")) {
      goButton.dataset.busy = key;
      goButton.innerHTML = `<span class="spin"></span>${escHtml(S.busy.label)}<span class="clock" data-since="${S.busy.since}"></span>`;
    }
  } else {
    goButton.textContent = label ?? "";
  }
  /** @type {HTMLButtonElement} */
  const cancel = document.querySelector("#cancel");
  cancel.hidden = S.busy === null || S.busy.abort === null;
  /** @type {HTMLButtonElement} */
  const pairLater = document.querySelector("[data-pair-later]");
  pairLater.hidden =
    shownStep() !== "pair" ||
    S.app?.started !== true ||
    S.pairedAtEntry === true;
  pairLater.disabled = S.checkingPair === true || S.busy !== null;
  /** @type {HTMLButtonElement} */
  const skip = document.querySelector("#skip");
  const quiet = quietStep();
  const isQuiet = quiet !== undefined;
  const skipWords = quiet ? quiet.answers().skip : "Skip for now";
  skip.textContent = skipWords;
  skip.classList.toggle("quiet", isQuiet);
  skip.hidden = isQuiet
    ? skipWords === null || Boolean(S.busy)
    : shownStep() !== "backup" || Boolean(S.backupKey) || isBackupSet(S);
  skip.disabled = S.busy !== null || S.lost === true;
  /** @type {HTMLElement} */
  const status = document.querySelector("#status");
  status.hidden = !S.lost;
  const statusHtml = S.lost
    ? '<span>Life stopped answering. Right-click the Life icon in the taskbar → Quit Life, then open Life from the Start menu.</span><button type="button" class="chip sm" data-retry-connection>Try again</button>'
    : "";
  if (status.innerHTML !== statusHtml) {
    status.innerHTML = statusHtml;
  }
}

/** The page's controls that work without Life: what he copies, his own typing and closing the page. */
const WORKS_ALONE =
  '[data-copy], [data-copy-text], [data-clear-phone], [data-close-page], [data-activity-scan="back"]';

/** The foot, and every control in the step that needs Life: off while it doesn't answer, back on at its next answer. */
function syncContact() {
  syncFooter();
  const isLost = S.lost === true;
  /** @type {NodeListOf<HTMLButtonElement | HTMLInputElement>} */
  const controls = document.querySelectorAll(
    "#body button, #body [data-setup-report], #body [data-draft-replies]"
  );
  for (const el of controls) {
    if (isLost && !el.disabled && !el.matches(WORKS_ALONE)) {
      el.disabled = true;
      el.dataset.lost = "";
    } else if (!isLost && el.dataset.lost !== undefined) {
      el.disabled = false;
      delete el.dataset.lost;
    }
  }
}

/** What the page shows: the step, Back, the dots and the one answer. */
function draw() {
  actions.syncActivityScan(shownStep());
  const now = snapshot();
  if (now === S.drawn) {
    return;
  }
  S.drawn = now;
  /** @type {HTMLElement} */
  const body = document.querySelector("#body");
  const step = shownStep();
  const entering = step !== drawnStep;
  drawnStep = step;
  if (entering) {
    voice.stop();
    messaging.stop();
    move.stop();
    enterDrawnStep(step);
  }
  if (step === "move") {
    move.syncPoll();
  }
  patch(body, STEPS_UI[step]() + speechStatusOf(S.app?.speechJob), entering);
  for (const slot of body.querySelectorAll("[data-glyph]:empty")) {
    if (slot instanceof HTMLElement)
      slot.append(iconOf(slot.dataset.glyph ?? "", 22));
  }
  whatsapp.wire(body);
  messaging.refill(body);
  handlers.fillProgress();
  syncContact();
  handlers.tick();
  const drawnMark = body.querySelector(".mark");
  if (drawnMark && !drawnMark.firstChild) {
    drawnMark.innerHTML = S.markSvg;
  }
  fillWebStatus(body, S);
  handlers.wire();
  if (stepNow() === "pair" && !phoneOriginProblem()) {
    actions.showActivityQr();
    if (S.link) actions.showQr();
  }
  if (entering) {
    const heading = body.querySelector("h2.q");
    if (heading instanceof HTMLElement) {
      heading.setAttribute("tabindex", "-1");
      heading.focus({ preventScroll: true });
    }
  }
}
/** The step last drawn: only a new step plays the entrance, never a redraw of the same one. */
let drawnStep = "";
/** Each drawn block's markup as the step drew it (not as the page changed it since: a QR, the mark, a filled bar). */
let drawnSources = [];
let enterTimer = 0;
const escHtml = (text) =>
  String(text ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

/** Draws `html` into `body`. A new step replaces everything and plays its entrance once; a redraw of the same step
 * replaces only the blocks whose markup changed, so nothing else flickers, replays or loses focus. */
function patch(body, html, entering) {
  const root = /** @type {HTMLElement} */ (body);
  const active =
    entering !== true &&
    document.activeElement instanceof HTMLElement &&
    root.contains(document.activeElement)
      ? document.activeElement
      : null;
  const activeId = active?.id ?? "";
  const activeSelection =
    active instanceof HTMLInputElement
      ? [active.selectionStart, active.selectionEnd]
      : null;
  const template = document.createElement("template");
  template.innerHTML = html;
  const next = [...template.content.children];
  const nextSources = next.map((el) => el.outerHTML);
  const drawn = drawnSources;
  if (entering !== true) {
    // A panel he opened stays open: what he pressed in it answers there.
    const panels = [
      .../** @type {HTMLElement} */ (body).querySelectorAll("details"),
    ];
    for (const [i, el] of template.content
      .querySelectorAll("details")
      .entries()) {
      el.open ||=
        i < panels.length &&
        panels[i].open &&
        panels[i].className === el.className;
    }
  }
  // The entrance is decoration only: it never plays in a hidden tab, and its class goes after 0.7 s whatever the
  // browser did with the animation, so a throttled or frozen timeline can never leave a step invisible.
  if (entering) {
    clearTimeout(enterTimer);
    body.classList.toggle("enter", !document.hidden);
    enterTimer = setTimeout(() => body.classList.remove("enter"), 700);
  }
  if (entering || next.length !== body.children.length) {
    body.replaceChildren(...next);
  } else {
    for (const [i, el] of next.entries()) {
      if (drawn[i] !== nextSources[i]) {
        body.children[i].replaceWith(el);
      }
    }
  }
  drawnSources = nextSources;
  if (active !== null && !active.isConnected && activeId !== "") {
    const replacement = root.querySelector(`#${CSS.escape(activeId)}`);
    const isDisabled =
      (replacement instanceof HTMLInputElement ||
        replacement instanceof HTMLButtonElement ||
        replacement instanceof HTMLTextAreaElement ||
        replacement instanceof HTMLSelectElement) &&
      replacement.disabled;
    if (replacement instanceof HTMLElement && !isDisabled) {
      replacement.focus({ preventScroll: true });
      if (
        activeSelection !== null &&
        replacement instanceof HTMLInputElement &&
        activeSelection[0] !== null &&
        activeSelection[1] !== null
      ) {
        try {
          replacement.setSelectionRange(activeSelection[0], activeSelection[1]);
        } catch {
          // Input types without text selection reject setSelectionRange.
        }
      }
    }
  }
}

/** An answer that runs a command: the foot says what is running and for how long, the answer can't be pressed twice,
 * and a command that waits on him elsewhere (a browser sign-in) can be cancelled. */
async function busy(label, run, cancellable = false) {
  if (S.busy) {
    return;
  }
  const abort = cancellable ? new AbortController() : null;
  const operation = { abort, label, since: pageNow() };
  S.busy = operation;
  draw();
  try {
    await run(abort?.signal);
  } finally {
    if (S.busy === operation) {
      S.busy = null;
      draw();
    }
  }
}

/** The state as one string: what a redraw depends on (the page's and the agents page's), so a poll that changed
 * nothing keeps his focus and his scroll. */
function snapshot() {
  return JSON.stringify(
    [S, AGENTS, whatsapp.view, voice.view, messaging.view],
    (key, value) =>
      key === "drawn" ||
      typeof value === "function" ||
      value instanceof AbortController
        ? undefined
        : value
  );
}

/** The key is saved: continue unfinished first run at its saved destination (Backup advances to Pair),
 * otherwise return to the interrupted visit or close. Never marks recovery explicit. */
function leaveKey() {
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

const actions = createSetupActions({
  S,
  codex,
  command,
  draw,
  finish,
  go,
  isFinished,
  json,
  leaveKey,
  readAgents,
  readApp,
  readState,
  saveCursor,
});

const { writeSetting } = actions;

/** The voice step when Life doesn't know his voice, else `otherwise`: never over a backup key he hasn't saved.
 * @param {() => void} otherwise */
async function offerVoiceOr(otherwise) {
  if (S.app?.backupKeyUnsaved === true) {
    otherwise();
  } else {
    await voice.offerOr(otherwise);
  }
}

async function startVoice() {
  S.saveWhy = "";
  const scope = speechScopeOf(S);
  const model = S.speechChoice || "ultra";
  const names = JSON.stringify(
    Object.keys(S.langs).filter((name) => S.langs[name])
  );
  // Nothing on the page can stop it, so one that hangs ends by itself (its twin in `setup-server.ts` ends the helper).
  const limit = AbortSignal.timeout(120_000);
  const saved = await command(
    ["setup-languages", names, scope],
    undefined,
    undefined,
    limit
  );
  if (saved.code !== 0) {
    S.saveWhy = limit.aborted
      ? "Life took too long to save that."
      : saved.error || "Life could not save that.";
    draw();
    return;
  }
  const listed = S.settings.sources ?? [];
  if (
    !(
      listed.includes("voice") ||
      (await writeSetting("sources", [...listed, "voice"]))
    )
  ) {
    draw();
    return;
  }
  if (scope !== "mai") {
    const install = await command(["install-speech", model]);
    if (install.code !== 0) {
      S.saveWhy = install.error || "Life could not start speech setup.";
      draw();
      return;
    }
  }
  if (S.returnStep === "voice") {
    go(1);
    return;
  }
  // Only offer voice training when a pendant is paired.
  if (S.app?.showTeachVoice === true || hasPairedPendantIn(S.ints)) {
    await offerVoiceOr(() => go(1));
  } else {
    go(1);
  }
}

// MARK: - Agent accounts

/** Whether an answer's command runs now (the page's `S` declares no shape). */
const isBusyNow = () => Boolean(/** @type {{ busy?: unknown }} */ (S).busy);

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
/** How many taps on the agents page have asked T3 for a change: a poll's list read before one is older than its answer. */
let agentTaps = 0;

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
  if (instanceId !== null && instanceId !== "" && AGENTS.signIn === undefined) {
    setSignIn({ instanceId, step: { phase: "starting" } });
    await handlers.readAgentSignIn();
  }
  await readAgents(true);
  draw();
}
/** The accounts as T3 lists them now; a sign-in he started ends once T3 says that account is signed in. A poll's list
 * is dropped when a tap asked T3 for a change while it was read, so an older list never overwrites a newer one. */
async function readAgents(isPoll = false) {
  const taps = agentTaps;
  if (isPoll && isBusyNow()) {
    return;
  }
  const rows = await providersAsk({ op: "list" }, true);
  if (!isAgentRows(rows) || (isPoll && taps !== agentTaps)) {
    return;
  }
  // A first list after none could be read (agents were off) clears why; a tap's failure stays.
  if (AGENTS.rows === undefined) {
    AGENTS.why = "";
  }
  AGENTS.rows = rows;
  const flow = AGENTS.signIn;
  if (
    flow !== undefined &&
    rows.some((a) => a.instanceId === flow.instanceId && a.signedIn)
  ) {
    AGENTS.popupBlocked = false;
    setSignIn(undefined);
    window.focus();
  }
}

const handlers = createSetupHandlers({
  S,
  abortStreamsOutside,
  actions,
  answer,
  waitForDiscovery: () => welcomeDiscovery,
  bumpAgentTaps: () => {
    agentTaps += 1;
  },
  busy,
  move,
  closePage,
  codex,
  command,
  computerScreen,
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
});

document.addEventListener("click", (event) => {
  const button =
    event.target instanceof Element ? event.target.closest("button") : null;
  if (button === null || button.hidden || button.disabled) {
    return;
  }
  if (
    (shownStep() === "voice" && voice.tap(button)) ||
    (shownStep() === "messaging" && messaging.tap(button))
  ) {
    return;
  }
  const { screenAsk } = button.dataset;
  if (screenAsk !== undefined) {
    void computerScreen.ask(screenAsk);
  } else if (button.id === "go") {
    handlers.answered();
  } else if (button.id === "back") {
    if (shownStep() !== "computer_screen" || !computerScreen.back()) {
      go(-1);
    }
  } else if (button.dataset.pairLater !== undefined) {
    void leavePairing();
  } else if (button.id === "skip") {
    if (shownStep() === "computer_screen") {
      void computerScreen.notNow();
    } else {
      go(1);
    }
  } else if (button.id === "cancel") {
    handlers.cancelAnswer();
  } else if (button.dataset.retryConnection !== undefined) {
    void readState(true).then(draw);
  }
});

// MARK: - His phone
/** The pairing step ends the setup: his phone paired, the page shows the closing screen and stays open. */
function watchPhone() {
  // Only once the page entered its step (`start`): `enterPair` must first note a phone paired before he came here
  // (the tray's "Pair an app…" for a second app), or that phone would end the setup at once.
  if (!S.started || stepNow() !== "pair" || S.done) {
    return;
  }
  if (notePhoneOnPairStep(S.app)) {
    // His phone asks for the rest, his voice too: this page never asks for the same thing beside it.
    finish();
  }
}

/** "Pair later": a backup made in this setup has its key shown first, since no phone keeps it now. */
async function leavePairing() {
  if (S.app?.backupKeyWaitsForPhone !== true) {
    finish();
    return;
  }
  await busy("Getting your recovery key…", actions.stopWaitingForPhone);
  // Paired meanwhile: that phone keeps the key, and the next look ends setup.
  if (S.app.phonePaired === true) return;
  if (S.app.backupKeyUnsaved !== true) {
    S.pairCheckNote = "Life couldn’t show your recovery key. Try again.";
    draw();
    return;
  }
  S.endsAfterKey = true;
  await readState(true);
  draw();
}

/** Setup is over (his phone paired, or he chose to pair later): the closing screen, reported as the `done` step. */
function finish() {
  if (returnToMoveList() || returnToVoice()) {
    return;
  }
  clearFarTimer();
  abortStreamsOutside("done");
  actions.hideCode();
  const isFirstRunFinish =
    S.explicitStep === "" &&
    S.recoveringKey !== true &&
    S.app?.started === true;
  S.done = true;
  S.recoveringKey = false;
  S.recoveryReturn = "";
  S.explicitStep = "";
  sessionStorage.removeItem("step");
  sessionStorage.removeItem("explicitStep");
  S.youConfirmed = false;
  S.confirmedDraft = null;
  S.youReviewNotice = "";
  // A reload keeps the closing screen, also when he chose to pair later.
  sessionStorage.setItem("done", "1");
  if (isFirstRunFinish) {
    void saveCursor("done");
  }
  reportStep("done");
  draw();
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

// MARK: - Reading again, and starting
/** The AI step opened from outside setup (the tray, his phone): once Life has a configured Memory AI, that is AI accounts,
 * as on the Mac. Deferred Memory AI stays on provider setup. Setup's own AI step keeps its place, a reload of it too. */
async function openAccountsForAi() {
  if (sessionStorage.getItem("openedStep") !== "ai") {
    return;
  }
  await Promise.all([readApp(), readSettings()]);
  sessionStorage.removeItem("openedStep");
  const hasMemoryAi =
    S.settings.aiDeferred !== true &&
    typeof S.settings.engine === "string" &&
    S.settings.engine !== "";
  if (S.app?.started === true && hasMemoryAi) {
    S.current = "agents";
    S.explicitStep = "agents";
    sessionStorage.setItem("step", "agents");
    sessionStorage.setItem("explicitStep", "agents");
  }
}

async function startFastStep() {
  await openAccountsForAi();
  // Draw the accounts and follow sign-in even if the PC or integration checks stall.
  const accounts = S.explicitStep === "agents";
  if (accounts) {
    S.started = true;
    draw();
    reportStep("agents");
    setTimeout(() => {
      void poll();
    }, 3000);
    void readApp()
      .then(draw)
      .catch(() => undefined);
    void pollMemoryAi();
  }
  // Pairing from the tray needs only the local app and settings. The other checks can take a minute.
  const pairing = S.explicitStep === "pair";
  if (pairing) {
    await readState(true);
    enterPair(S.app);
    S.started = true;
    draw();
  }
  return { accounts, pairing };
}

function initSpeechChoice() {
  if (
    S.computer === null ||
    S.computer === false ||
    S.computer.speech === undefined ||
    typeof S.computer.speech !== "object" ||
    S.speechChoice !== ""
  ) {
    return;
  }
  S.isCloudForOthers = S.settings.voice?.transcriber === "hybrid";
  S.speechChoice =
    S.settings.voice?.transcriber === "mai"
      ? "mai"
      : (S.app?.speechJob?.model ??
        S.computer.speech.model ??
        S.computer.speech.recheck ??
        "ultra");
}

/** The window opened: what this PC is, drawn at once, then the helper's answers, and a read every 3 seconds after. */
async function start() {
  const hadExplicitLaunch = S.explicitStep !== "";
  const { accounts, pairing } = await startFastStep();
  const [computer, drawnMark] = await Promise.all([
    command(
      ["computer"],
      undefined,
      undefined,
      AbortSignal.timeout(READ_TIMEOUT_MS)
    ),
    fetch("/life-l.svg", { signal: AbortSignal.timeout(READ_TIMEOUT_MS) })
      .then((reply) => (reply.ok ? reply.text() : ""))
      .catch(() => ""),
  ]);
  if (S.unloading === true) {
    return;
  }
  S.markSvg = drawnMark;
  S.computer = computer.code === 0 ? (json(computer.out) ?? false) : false;
  if (
    !S.name &&
    S.computer !== false &&
    S.computer !== null &&
    typeof S.computer.suggestedName === "string" &&
    S.computer.suggestedName.trim() !== ""
  ) {
    S.name = S.computer.suggestedName.trim();
  }
  draw();
  reportStep(stepNow());
  if (!pairing && !accounts) {
    const [cursor] = await Promise.all([
      fetchSetupCursor(),
      readState(),
      actions.readVoiceKey(),
      actions.readBackupCheck(),
    ]);
    S.setupCursor = cursor;
  } else {
    void actions
      .readVoiceKey()
      .then(draw)
      .catch(() => undefined);
    void fetchSetupCursor()
      .then((cursor) => {
        S.setupCursor = cursor;
      })
      .catch(() => undefined);
  }
  initSpeechChoice();
  // "Teach Life your voice…" in the tray before Life is set up: setup itself goes on.
  if (S.explicitStep === "voice" && S.app && S.app.started !== true) {
    S.explicitStep = "";
    S.current = "computer";
    sessionStorage.removeItem("explicitStep");
    sessionStorage.setItem("step", S.current);
  }
  // Parked computer always opens on the resting Move screen.
  if (S.app?.moveParked === true) {
    S.done = false;
    S.recoveringKey = false;
    S.explicitStep = "move";
    S.current = "move";
  } else if (S.app?.started === true && S.app.backupKeyUnsaved === true) {
    // Recovery temporarily interrupts routing without marking recovery explicit.
    if (S.explicitStep !== "" && S.explicitStep !== "backup") {
      S.recoveryReturn = S.explicitStep;
    }
    if (!hadExplicitLaunch) {
      S.explicitStep = "";
      sessionStorage.removeItem("explicitStep");
    }
    S.done = false;
    S.recoveringKey = true;
    S.sawPendingKey = true;
    await actions.readUnsavedKey();
  } else if (!pairing && !accounts && !hadExplicitLaunch) {
    // Automatic resume reads the durable machine-local cursor before stale sessionStorage.
    S.explicitStep = "";
    sessionStorage.removeItem("explicitStep");
    if (isFinished(S.app)) {
      S.done = true;
    } else if (S.app?.started === true) {
      if (S.setupCursor === "done") {
        S.done = true;
      } else if (S.setupCursor === null) {
        // No cursor on a previously started install preserves prior behavior without replaying Apps.
        S.done = false;
        S.current = "pair";
      } else if (
        S.setupCursor === "ai" &&
        (S.settings.aiDeferred === true || isMemoryAiReady())
      ) {
        // Authentication completed before the page could advance.
        S.done = false;
        S.current = "computer_screen";
        S.current = stepNow();
        await saveCursor(S.current);
      } else {
        S.done = false;
        S.current = S.setupCursor;
        S.current = stepNow();
      }
      if (!S.done) {
        sessionStorage.removeItem("done");
        sessionStorage.setItem("step", S.current);
      }
    }
  } else if (
    !pairing &&
    !accounts &&
    (sessionStorage.getItem("explicitStep") ?? "") === "" &&
    isFinished(S.app)
  ) {
    S.done = true;
  }
  if (stepNow() === "backup") {
    await actions.readFolders(false, 1);
  }
  if (stepNow() === "far") {
    startFarTimer();
  }
  if (!pairing && stepNow() === "pair") {
    enterPair(S.app);
  }
  if (S.app?.started !== true && S.current === "ai" && !isYouConfirmed()) {
    S.youReviewNotice =
      "This page reloaded. Review your details before continuing.";
  }
  if (stepNow() === "ai" || accounts) {
    const pending = sessionStorage.getItem("aiPending") ?? "";
    if (pending !== "") {
      sessionStorage.removeItem("aiPending");
      S.aiInterrupted = pending;
    }
    if (S.app?.started === true && !accounts) {
      await readAgents(true);
    }
  }
  S.started = true;
  if (S.app?.moveParked === true) {
    void Promise.resolve(welcomeDiscovery).then(move.discoverParked);
  } else if (
    drawnStep === "move" &&
    S.current === "move" &&
    S.app?.started !== true &&
    S.moveSourcesLoaded !== true
  ) {
    void move.discover();
  }
  draw();
  if (stepNow() === "pair" && !S.done) {
    actions.maybeAutoShowCode();
  }
  setInterval(handlers.tick, 1000);
  if (!accounts) {
    void poll();
  }
}
const isTyping = () => document.activeElement instanceof HTMLInputElement;
/** Whether the poll's account reads still wait on T3. */
let isReadingAccounts = false;
/** His accounts and a running sign-in, read beside the poll: these reads have no timeout. */
async function pollAccounts() {
  if (isReadingAccounts) {
    return;
  }
  isReadingAccounts = true;
  try {
    await handlers.readAgentSignIn();
    await readAgents(true);
  } finally {
    isReadingAccounts = false;
  }
  if (!isTyping()) {
    draw();
  }
}
/** Whether the poll's read of the memory AI still waits on its checks. */
let isReadingMemoryAi = false;
/** The memory AI on the accounts page, read beside the poll: its checks can take a minute, and never hold the accounts. */
async function pollMemoryAi() {
  if (isReadingMemoryAi) {
    return;
  }
  isReadingMemoryAi = true;
  try {
    await readState();
  } finally {
    isReadingMemoryAi = false;
  }
  if (!isTyping()) {
    draw();
  }
}
/** The state again, one read after another, so a slow read never stacks up behind another. */
async function poll() {
  if (shownStep() === "agents") {
    await readApp();
    if (!S.lost) {
      void pollAccounts();
      void pollMemoryAi();
    }
  } else {
    await readState(shownStep() === "pair");
    // Nobody looks at a hidden tab; shown again, the next poll reads.
    if (shownStep() === "done" && S.app?.started === true && !document.hidden) {
      void pollAccounts();
      if (S.app.phonePaired !== true) {
        void actions.readApprovals().then(draw);
      }
    }
    if (shownStep() === "computer_screen" && !isBusyNow()) {
      await computerScreen.read();
    }
    if (
      shownStep() === "backup" &&
      S.folders.length === 0 &&
      !isBackupSet(S) &&
      !isKeyUnread(S)
    ) {
      void actions.readFolders(true);
    }
    if (shownStep() === "address" && isWebAddressSettling(S)) {
      void actions
        .readWebStatus()
        .then(draw)
        .catch(() => undefined);
    }
    if (
      shownStep() === "done" &&
      S.app?.phonePaired === true &&
      !(
        typeof S.web?.address === "string" &&
        S.web.address !== "" &&
        typeof S.web.expires === "string" &&
        S.web.expires !== ""
      )
    ) {
      void actions
        .readWebStatus()
        .then(draw)
        .catch(() => undefined);
    }
  }
  if (!isTyping()) {
    draw();
  }
  setTimeout(() => {
    void poll();
  }, 3000);
}
/** The key and the step from the page's own address (`/#<key>&step=pair`), then neither in the address bar. */
function takeAddress() {
  const parts = location.hash.slice(1).split("&").filter(Boolean);
  const key = parts[0]?.includes("=") ? "" : (parts[0] ?? "");
  const step = parts.find((p) => p.startsWith("step="))?.slice(5) ?? "";
  if (key) {
    sessionStorage.removeItem("explicitStep");
    sessionStorage.removeItem("openedStep");
    sessionStorage.setItem("key", key);
  }
  if (step && STEPS.includes(step)) {
    S.done = false;
    keepAfterSources(false);
    sessionStorage.removeItem("done");
    sessionStorage.setItem("explicitStep", step);
    sessionStorage.setItem("step", step);
    sessionStorage.setItem("openedStep", step);
  }
  if (location.hash) {
    history.replaceState(null, "", location.pathname);
  }
}

// A browser can reuse this tab for a link whose fragment alone changed.
addEventListener("hashchange", () => {
  if (location.hash) {
    takeAddress();
    location.reload();
  }
});
takeAddress();
S.key = sessionStorage.getItem("key") ?? "";
S.current = savedStepOf(sessionStorage.getItem("step")) ?? "computer";
S.explicitStep = savedStepOf(sessionStorage.getItem("explicitStep")) ?? "";
S.langs[memoryLanguage()] = true;
start();
