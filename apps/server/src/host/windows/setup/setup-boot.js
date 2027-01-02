// Startup, resume routing, polling loop, and URL hash handling for the Windows setup page (`setup.js`).

import { isWebAddressSettling } from "./setup-address.js";
import { createSetupBootNav } from "./setup-boot-nav.js";
import { fetchSetupCursor, READ_TIMEOUT_MS, reportStep } from "./setup-run.js";
import {
  enterPair,
  isBackupSet,
  isFinished,
  isKeyUnread,
  isMemoryAiReady,
  isYouConfirmed,
  keepAfterSources,
  stepNow,
  STEPS,
} from "./setup-state.js";

/**
 * @typedef {import("./setup-state.js").SetupPageState} SetupPageState
 * @typedef {import("./setup-state.js").SetupSettings} SetupSettings
 * @typedef {{
 *   S: SetupPageState,
 *   abortStreamsOutside: (page: string) => void,
 *   applyComputerProbe: () => void,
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
 *     readBackupCheck: () => Promise<void>,
 *     readFolders: (refresh?: boolean, by?: number) => void,
 *     readFrom: () => Promise<void>,
 *     readVoiceKey: () => Promise<void>,
 *     readWebStatus: () => Promise<void>,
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

/** Creates the startup, polling, lifecycle, and URL-address helpers for the setup page.
 * @param {SetupBootCtx} ctx */
export function createSetupBoot(ctx) {
  const {
    S,
    applyComputerProbe,
    command,
    computerScreen,
    draw,
    getActions,
    getDrawnStep,
    getHandlers,
    getWelcomeDiscovery,
    move,
    readAgents,
    readApp,
    readSettings,
    readState,
    saveCursor,
    shownStep,
    startFarTimer,
  } = ctx;

  const nav = createSetupBootNav(ctx);

  /** Whether an answer's command runs now (the page's `S` declares no shape). */
  const isBusyNow = () => Boolean(/** @type {{ busy?: unknown }} */ (S).busy);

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
    const actions = getActions();
    const handlers = getHandlers();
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
    if (applyComputerProbe(computer, drawnMark) !== true) {
      return;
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
      void Promise.resolve(getWelcomeDiscovery()).then(move.discoverParked);
    } else if (
      getDrawnStep() === "move" &&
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
      await getHandlers().readAgentSignIn();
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
    const actions = getActions();
    if (shownStep() === "agents") {
      await readApp();
      if (!S.lost) {
        void pollAccounts();
        void pollMemoryAi();
      }
    } else {
      await readState(shownStep() === "pair");
      // Nobody looks at a hidden tab; shown again, the next poll reads.
      if (
        shownStep() === "done" &&
        S.app?.started === true &&
        !document.hidden
      ) {
        void pollAccounts();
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
        actions.readFolders(true);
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

  return {
    ...nav,
    start,
    takeAddress,
  };
}

export default null;
