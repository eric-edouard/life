// Setup's page on Windows: the Mac's setup window (apps/mac/Sources/LifeApp/SetupWindow.swift), step by step, as the
// approved design draws it (docs/design/2026-11-28-onboarding). It reads the state again every 3 seconds and runs setup's
// helper commands through the supervisor (`POST /run`, allowlisted there): a step whose answer is known is skipped, and every
// answer is one command, one settings write or one page in his browser.

import { followDiagnostics } from "../../status/overview/overview-draw.js";
import pageNow from "../page-clock.js";
import { createSetupActions } from "./setup-actions.js";
import { AGENTS, createCodexActions, isAgentRows } from "./setup-agents.js";
import { createSetupBoot } from "./setup-boot.js";
import { createComputerScreen } from "./setup-computer-screen.js";
import { createSetupDrawer } from "./setup-draw.js";
import { createSetupHandlers } from "./setup-handlers.js";
import { messagingStep } from "./setup-messaging.js";
import { createMoveActions } from "./setup-move.js";
import {
  json,
  readJson,
  reportStep,
  runCommand,
  SLOW_READ_TIMEOUT_MS,
  postSetupCursor,
} from "./setup-run.js";
import {
  aiIntegration,
  aiPicks,
  FAR,
  hasEnabledSources,
  hasPairedPendantIn,
  integrationWithId,
  isFinished,
  LANGS,
  memoryLanguage,
  messagingApps,
  needsIdentity,
  notePhoneOnPairStep,
  phoneOriginProblem,
  picked,
  provider,
  S as setupState,
  savedStepOf,
  sources,
  stepNow,
} from "./setup-state.js";
import { createStepsUI, speechScopeOf, stepAnswerOf } from "./setup-steps.js";
import { voiceStep } from "./setup-voice.js";
import { olderChatsPart, whatsappSetup } from "./setup-whatsapp.js";

/**
 * @typedef {import("./setup-state.js").SetupApp} SetupApp
 * @typedef {import("./setup-state.js").SetupIntegration} SetupIntegration
 * @typedef {import("./setup-state.js").SetupPageState} SetupPageState
 * @typedef {import("./setup-state.js").SetupSettings} SetupSettings
 */

const S = /** @type {SetupPageState} */ (/** @type {unknown} */ (setupState));

// MARK: - The supervisor
/** A helper command (`runCommand`); a page it opened in his browser (`open: <url>`) is drawn at once: the supervisor
 * opened it there, and the step says so.
 * @param {string[]} args
 * @param {string} [input]
 * @param {(line: string) => void} [onLine]
 * @param {AbortSignal} [signal] */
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
        if (Array.isArray(integrations)) {
          S.ints = /** @type {SetupIntegration[]} */ (
            /** @type {unknown} */ (integrations)
          );
        }
      }),
  ]);
  boot.settleFailedAi();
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
    boot.interruptForKeyRecovery();
    await actions.readUnsavedKey();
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
  syncContact();
}

/** @param {number} by */
function go(by) {
  const keepExplicit = boot.navigateStep(by);
  if (keepExplicit === null) {
    return;
  }
  abortStreamsOutside(S.current);
  boot.finishGo(keepExplicit, by);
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
  apps: /** @type {() => import("./setup-messaging.js").App[]} */ (
    /** @type {unknown} */ (messagingApps)
  ),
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

const LOST_STATUS_HTML =
  '<span>Life stopped answering. Right-click the Life icon in the taskbar → Quit Life, then open Life from the Start menu.</span><button type="button" class="chip sm" data-retry-connection>Try again</button>';

/** Each drawn block's markup as the step drew it (not as the page changed it since: a QR, the mark, a filled bar). */
let drawnSources = [];
let enterTimer = 0;

/** Draws `html` into `body`. A new step replaces everything and plays its entrance once; a redraw of the same step
 * replaces only the blocks whose markup changed, so nothing else flickers, replays or loses focus.
 * @param {HTMLElement} body
 * @param {string} html
 * @param {boolean} [entering] */
function patch(body, html, entering) {
  const root = body;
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
  if (entering === true) {
    clearTimeout(enterTimer);
    body.classList.toggle("enter", !document.hidden);
    enterTimer = setTimeout(() => body.classList.remove("enter"), 700);
  }
  if (entering === true || next.length !== body.children.length) {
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
        : /** @type {unknown} */ (value)
  );
}

const isBusyNow = () => Boolean(/** @type {{ busy?: unknown }} */ (S).busy);
/** @param {Record<string, unknown>} ask
 * @param {boolean} [isRead] */
function providersAsk(ask, isRead = false) {
  return boot.providersAsk(ask, isRead);
}
/** @param {{ instanceId: string, step: import("./setup-agents.js").AgentStep, startedAt?: number, delayed?: boolean } | undefined} flow */
function setSignIn(flow) {
  boot.setSignIn(flow);
}
let agentTaps = 0;
async function readAgents(isPoll = false) {
  const taps = agentTaps;
  if (isPoll && isBusyNow()) {
    return;
  }
  const rows = await providersAsk({ op: "list" }, true);
  if (!isAgentRows(rows) || (isPoll && taps !== agentTaps)) {
    return;
  }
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

/** @param {{ code: number, out: string }} computer
 * @param {string} drawnMark */
function applyComputerProbe(computer, drawnMark) {
  if (S.unloading === true) {
    return false;
  }
  S.markSvg = drawnMark;
  const parsed = computer.code === 0 ? json(computer.out) : null;
  S.computer =
    typeof parsed === "object" && parsed !== null
      ? /** @type {SetupPageState["computer"]} */ (parsed)
      : false;
  if (
    !S.name &&
    S.computer !== false &&
    S.computer !== null &&
    typeof S.computer.suggestedName === "string" &&
    S.computer.suggestedName.trim() !== ""
  ) {
    S.name = S.computer.suggestedName.trim();
  }
  return true;
}

const drawer = createSetupDrawer({
  LOST_STATUS_HTML,
  S,
  STEPS_UI,
  answer,
  computerScreen,
  getActions: () => actions,
  getHandlers: () => handlers,
  loadAccounts: () => boot.loadAccounts(),
  messaging,
  move,
  patch,
  quietStep,
  readAgents,
  readState,
  shownStep,
  snapshot,
  voice,
  whatsapp,
});
function draw() {
  drawer.draw();
}
/** @param {string} label
 * @param {(signal?: AbortSignal) => Promise<void>} run
 * @param {boolean} [cancellable] */
function busy(label, run, cancellable = false) {
  return drawer.busy(label, run, cancellable);
}
function syncContact() {
  drawer.syncContact();
}
function leaveKey() {
  boot.leaveKey();
}
/** @param {() => void} otherwise */
function offerVoiceOr(otherwise) {
  return boot.offerVoiceOr(otherwise);
}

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
  await busy("Getting your recovery key…", async () => {
    await actions.stopWaitingForPhone();
  });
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
  if (boot.returnToMoveList() || boot.returnToVoice()) {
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

const boot = createSetupBoot({
  S,
  abortStreamsOutside,
  applyComputerProbe,
  clearFarTimer,
  command,
  computerScreen,
  draw,
  finish,
  getActions: () => actions,
  getDrawnStep: drawer.getDrawnStep,
  getHandlers: () => handlers,
  getWelcomeDiscovery: drawer.getWelcomeDiscovery,
  go,
  move,
  readAgents,
  readApp,
  readSettings,
  readState,
  saveCursor,
  shownStep,
  startFarTimer,
  voice,
});

const actions = createSetupActions({
  S,
  codex,
  command,
  draw,
  finish,
  go,
  isFinished,
  json,
  leaveKey: boot.leaveKey,
  readAgents,
  readApp,
  readState,
  saveCursor,
});

const { writeSetting } = actions;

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

const handlers = createSetupHandlers({
  S,
  abortStreamsOutside,
  actions,
  answer,
  waitForDiscovery: drawer.getWelcomeDiscovery,
  bumpAgentTaps: () => {
    agentTaps += 1;
  },
  busy,
  move,
  closePage: boot.closePage,
  codex,
  command,
  computerScreen,
  draw,
  finish,
  go,
  providersAsk: boot.providersAsk,
  readAgents,
  readApp,
  readState,
  retryFar,
  saveCursor,
  setSignIn: boot.setSignIn,
  skipApps: boot.skipApps,
  startVoice,
});

drawer.wireDocumentClicks({ go, leavePairing });

// A browser can reuse this tab for a link whose fragment alone changed.
addEventListener("hashchange", () => {
  if (location.hash) {
    boot.takeAddress();
    location.reload();
  }
});
boot.takeAddress();
S.key = sessionStorage.getItem("key") ?? "";
S.current = savedStepOf(sessionStorage.getItem("step")) ?? "computer";
S.explicitStep = savedStepOf(sessionStorage.getItem("explicitStep")) ?? "";
S.langs[memoryLanguage()] = true;
void boot.start();

export default null;
