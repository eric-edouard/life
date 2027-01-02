import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { clock, MIN, realTime, SECOND } from "../../core/clock";
import {
  held,
  releasePath,
  SyncLockTimeout,
  waitToTake,
} from "../../core/lock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import {
  APP_MACHINE_DIR,
  LOGS,
  MACHINE_DIR,
  SETUP_PAGE_FILE,
  WINDOWS,
} from "../../core/platform";
import { settings, usesLocalSpeech } from "../../core/settings";
import { WINDOWS_POWERSHELL } from "../../core/windows-powershell";
import {
  computerHandoffsVersionOf,
  readComputerHandoff,
  readComputerHandoffs,
} from "../../memory/asks/computer-handoff";
import { hasParkedMarker } from "../backups/move-lease";
import { hasPairedPhone } from "../connector/oauth-store";
import { readStorageEncryptionEligibility } from "../health/storage-encryption-gate";
import { integrationsNow } from "../integrations/integrations";
import { runningImport } from "../integrations/unfinished-imports";
import { readRestartAsked } from "../platform/bridge-restart";
import {
  onLines,
  openInBrowser,
  runHelper,
  startChild,
  stopChild,
  setupPageUrlOf,
} from "../platform/children";
import {
  acknowledgeComputerHandoffs,
  clearComputerHandoffs,
} from "../platform/computer-handoffs";
import {
  isRootAlreadyEncrypted,
  storageEncryptionEligibilityOf,
} from "../platform/host-platform";
import { supervisorJob } from "../platform/job-object";
import { liftNeverSleep } from "../platform/never-sleep";
import {
  letGoOfScreenOnWindows,
  windowHelperOnWindows,
} from "../platform/screen-windows";
import { speechToRecheck } from "../platform/speech-windows";
import { readEmbedderModelStatus } from "../processes/embedder-model";
import { readVoiceFingerprint } from "../processes/voice";
import { reconcileVoiceSwitches } from "../processes/voice-switches";
import { isSetUp } from "../setup/init";
import { openComputerHandoffAction } from "../setup/open-computer-handoff";
import { readSetupCursor } from "../setup/setup-cursor";
import type { SetupCursor } from "../setup/setup-cursor";
import { mustSetupShowKey } from "../setup/setup-key-page";
import type { SetupReporter, SupervisorStage } from "../setup/setup-reporting";
import { createSetupReporter } from "../setup/setup-reporting";
import { appAnswer, hasExportableRecordings } from "../status/app-answer";
import { isLiveVoiceRunning } from "../status/live-voice-running";
import { hasNewHostUpdateRequest } from "../updates/host-update-status";
import { clearParkedUpdate } from "../updates/parked-update";
import {
  hostMigrationsLockOf,
  runStartupAdmission,
} from "../updates/startup-admission";
import { diagnosticsRecordOf } from "./diagnostics";
import { encryptNewInstall } from "./encrypt-new-install";
import { removeRunKey, writeRunKey } from "./launch-at-login";
import { recordingsJobOf } from "./recordings";
import { serveSetup } from "./setup-server";
import { answerWithin, MENU_READ_MS, supervisorOf } from "./supervisor-loop";
import type {
  RecordingsPick,
  TrayClick,
  TrayFailure,
  TrayFailureClick,
  TrayMenu,
  TrayUpdate,
  TrayUpdateAction,
} from "./tray";
import {
  clickOf,
  failureClickOf,
  handoffAckOf,
  handoffClickOf,
  handoffDismissOf,
  recordingsPickOf,
  trayMenuOf,
  trayMessageOf,
  updateActionOf,
  withFailures,
} from "./tray";
import trayBrokenIcon from "./tray-broken.ico" with { type: "file" };
import trayIcon from "./tray.ico" with { type: "file" };
import trayScript from "./tray.ps1" with { type: "file" };
import { updateLoopOf } from "./update";
import {
  isRecoveryRunning,
  outcome as updateOutcome,
  reportHelpers,
  resumeRecovery,
  windowsVersion,
} from "./windows-recovery";

// The Windows supervisor: `life.exe` with no command. It keeps the helper commands `life app` names running as its own
// children (its Mac twin is Life.app's Supervisor.swift), runs the nightly on its interval, and shows the tray
// (`tray.ps1`: the Mac's menu bar here). Windows-only: nothing but the CLI entry imports this folder.

/** The running supervisor's report (`superviseCommand` sets it; tests leave it unset): setup's progress report, which
 * sends only while setup is unfinished and `reporting.setup` is on. */
let reporter: SetupReporter | undefined;

/** What the tray's "Save diagnostics" saves: this start's stages, failures and last-read integrations. */
const diagnostics = diagnosticsRecordOf();

/** The supervisor's own log, its stages and failures one line each. A `life-` log: the process logs' one rotation rule bounds it (`process-logs.ts`). */
const SUPERVISOR_LOG = join(LOGS, "life-supervisor.log");

const supervisorLine = (line: string): void => {
  if (!reporter) {
    return;
  }
  try {
    appendFileSync(SUPERVISOR_LOG, `${clock().toISOString()} ${line}\n`);
  } catch {
    // A log that cannot be written never stops the supervisor.
  }
};

/** A stage the supervisor reached: its log's line, and setup's report (fixed words only). */
const reached = (stage: SupervisorStage): void => {
  supervisorLine(`stage ${stage}`);
  diagnostics.stage(stage, "ok");
  reporter?.supervisor("supervisor_stage", stage);
};

/** A failure at `stage`: Life's log has its error, the supervisor's log its first line, and setup's report the stage's word alone. */
const failedAt =
  (stage: SupervisorStage) =>
  (error: unknown): void => {
    const err = errorOf(error);
    log("run.error", { ...err, stage, step: "supervisor" });
    supervisorLine(`error ${stage} ${err.error}`);
    diagnostics.stage(stage, "failed");
    reporter?.supervisor("supervisor_error", stage);
  };

/** Where PowerShell reads its script and icons from: Life's own folder, beside the supervisor's other files, never the source tree. */
const TRAY_DIR = join(APP_MACHINE_DIR, "tray");

/** What Quit does, in its order (`quitOf`): the computer's parts, a test's fakes. */
export interface QuitSteps {
  exit: () => void;
  /** The tray gone from his screen (and the minute stopped). */
  hideTray: () => void;
  /** The page closed and its address removed: what tells a second start this supervisor runs (`activateExistingSupervisor`). */
  release: () => void;
  /** Every child stopped, a running nightly let end (`supervisorOf`'s `stop`). */
  stopChildren: () => Promise<void>;
}

/**
 * Quit, once however often asked: the tray goes at once, then the children stop. An update's `handoff` runs only when
 * stopping the children succeeded, while the page still holds the single-instance guard; only immediately before exit
 * is the page released, so no second supervisor starts beside a running nightly or a pending update hand-off. An update
 * that didn't happen, whether the children or the hand-off failed, runs its `restartUnchanged`: he asked for a newer
 * Life, never for a closed one.
 */
export function quitOf(steps: QuitSteps) {
  let isQuitting = false;
  return (handoff?: () => Promise<void>, restartUnchanged?: () => void) => {
    if (isQuitting) {
      return;
    }
    isQuitting = true;
    steps.hideTray();
    let stopped = false;
    void steps
      .stopChildren()
      .then(() => {
        stopped = true;
      }, failedAt("quit"))
      .then(async () => {
        let refused = !stopped;
        if (stopped) {
          try {
            await handoff?.();
          } catch (error) {
            refused = true;
            failedAt("quit")(error);
          }
        }
        steps.release();
        try {
          if (refused) {
            restartUnchanged?.();
          }
        } finally {
          steps.exit();
        }
      });
  };
}

/** Minimal local startup state that decides whether setup's browser tab should open right away. */
export interface StartupSetupState {
  /** His backup's key was made and he hasn't said he saved it. */
  isBackupKeyUnsaved: boolean;
  /** This PC is parked for migration (`move-parked.json`). */
  moveParked?: boolean;
  needsSpeechRecheck: boolean;
  phonePaired: boolean;
  /** Durable machine-local first-run cursor, or null when missing/invalid. */
  setupCursor?: SetupCursor | null;
  started: boolean;
}

/** The setup step still his to finish, if any, from minimal authoritative local state. Pure. */
export function startupPageOf(
  state: StartupSetupState
): { open: false } | { open: true; step: string | undefined } {
  if (state.moveParked === true) {
    return { open: true, step: "move" };
  }
  if (state.started && state.isBackupKeyUnsaved) {
    return { open: true, step: undefined };
  }
  if (state.started && state.needsSpeechRecheck) {
    return { open: true, step: "langs" };
  }
  if (state.started && state.phonePaired) {
    return { open: false };
  }
  if (state.started && state.setupCursor === "done") {
    return { open: false };
  }
  return { open: true, step: undefined };
}

/** Fast local check (no CLI probes, no network, no child startup) used to open setup immediately at launch. */
export function readStartupSetupState(
  machineDir = MACHINE_DIR
): StartupSetupState {
  const started = isSetUp();
  const phonePaired = hasPairedPhone();
  const needsSpeechRecheck =
    started &&
    usesLocalSpeech(settings().voice?.transcriber) &&
    speechToRecheck() !== undefined;
  return {
    isBackupKeyUnsaved: mustSetupShowKey(),
    moveParked: hasParkedMarker(machineDir),
    needsSpeechRecheck,
    phonePaired,
    setupCursor: readSetupCursor(machineDir),
    started,
  };
}

export type InitialSetupOutcome =
  | "already_handled"
  | "failed"
  | "opened"
  | "read_error"
  | "skipped";

/**
 * Coordinates the one automatic startup setup open across immediate local-state reads, slower/failed reads,
 * later reconcile recovery, and manual tray opens so setup opens as soon as state is known without duplicate tabs.
 */
export function startupSetupOpenerOf(deps: {
  onError?: (error: unknown) => void;
  onOpened?: () => void;
  open: (step?: string) => Promise<boolean>;
  readState: () => Promise<StartupSetupState> | StartupSetupState;
}) {
  let status: "failed" | "opening" | "pending" | "settled" = "pending";
  const apply = async (
    state: StartupSetupState
  ): Promise<InitialSetupOutcome> => {
    if (status !== "pending") {
      return "already_handled";
    }
    // Life checks a saved speech model itself, and opens the page if that fails (`speech-installation.ts`).
    const decision = startupPageOf({ ...state, needsSpeechRecheck: false });
    if (!decision.open) {
      status = "settled";
      return "skipped";
    }
    status = "opening";
    try {
      const opened = await deps.open(decision.step);
      if (opened) {
        status = "settled";
        deps.onOpened?.();
        return "opened";
      }
      status = "failed";
      deps.onError?.(
        new Error("Life couldn't open the setup page in the default browser.")
      );
      return "failed";
    } catch (error) {
      status = "failed";
      deps.onError?.(error);
      return "failed";
    }
  };
  return {
    attemptInitial: async (): Promise<InitialSetupOutcome> => {
      if (status !== "pending") {
        return "already_handled";
      }
      let state: StartupSetupState;
      try {
        state = await deps.readState();
      } catch (error) {
        deps.onError?.(error);
        return "read_error";
      }
      return await apply(state);
    },
    markOpenedManually: (): void => {
      if (status === "pending") {
        status = "settled";
      }
    },
    onReconcile: async (answer: {
      backupKeyUnsaved?: boolean;
      moveParked?: boolean;
      phonePaired: boolean;
      setupCursor?: SetupCursor | null;
      started: boolean;
    }): Promise<InitialSetupOutcome> => {
      if (status !== "pending") {
        return "already_handled";
      }
      return await apply({
        isBackupKeyUnsaved: answer.backupKeyUnsaved === true,
        moveParked: answer.moveParked === true,
        needsSpeechRecheck: false,
        phonePaired: answer.phonePaired,
        setupCursor:
          answer.setupCursor !== undefined
            ? answer.setupCursor
            : readSetupCursor(),
        started: answer.started,
      });
    },
    status: () => status,
  };
}

/** Exit code `life-window.exe` returns when Microsoft Edge WebView2 Runtime is unavailable. */
const NO_WEBVIEW2_EXIT = 2;
/** How long `openLifeWindow` waits to detect an immediate WebView2-unavailable exit before returning true. */
const WINDOW_STARTUP_CHECK_MS = 1200;

/**
 * Opens Life's shared `/overview` page inside the native Windows WebView2 host window (`life-window.exe`), passing
 * the loopback URL over stdin so the local key never appears in command lines. Falls back to `openInBrowser` for
 * setup URLs, dev checkouts without `life-window.exe`, or machines lacking the WebView2 Runtime (exit code 2).
 */
export async function openLifeWindow(
  url: string,
  deps: {
    fallback?: (url: string) => Promise<boolean>;
    helper?: () => string | undefined;
    spawn?: (
      helper: string,
      url: string
    ) => Promise<"exited_ok" | "no_webview2" | "running">;
  } = {}
): Promise<boolean> {
  const fallback = deps.fallback ?? openInBrowser;
  let isOverview = false;
  try {
    isOverview = new URL(url).pathname === "/overview";
  } catch {
    return await fallback(url);
  }
  if (!isOverview) {
    return await fallback(url);
  }
  const helper = (deps.helper ?? windowHelperOnWindows)();
  if (helper === undefined) {
    return await fallback(url);
  }
  const launch =
    deps.spawn ??
    (async (
      exe: string,
      targetUrl: string
    ): Promise<"exited_ok" | "no_webview2" | "running"> => {
      try {
        const child = Bun.spawn([exe], {
          stderr: "ignore",
          stdin: "pipe",
          stdout: "ignore",
          windowsHide: true,
        });
        await child.stdin.write(`${targetUrl}\n`);
        await child.stdin.end();
        const outcome = await Promise.race([
          child.exited.then((code) =>
            code === NO_WEBVIEW2_EXIT
              ? ("no_webview2" as const)
              : ("exited_ok" as const)
          ),
          Bun.sleep(WINDOW_STARTUP_CHECK_MS).then(() => "running" as const),
        ]);
        if (outcome === "running") {
          child.unref();
        }
        return outcome;
      } catch {
        return "no_webview2";
      }
    });
  const outcome = await launch(helper, url);
  return outcome === "no_webview2" ? await fallback(url) : true;
}

/**
 * Checks whether an existing supervisor's setup server answers (`file`, probed without its key fragment); if live,
 * opens it in Life's native host window (or browser for setup) without starting a second supervisor. Returns
 * `"takeover"` when no live server answers.
 */
export async function activateExistingSupervisor({
  file = SETUP_PAGE_FILE,
  open = openLifeWindow,
  reachPage = (url: string) =>
    fetch(url, { signal: AbortSignal.timeout(1000) }),
  urlOf = lifeUrlOf,
}: {
  file?: string;
  open?: (url: string) => Promise<boolean>;
  reachPage?: (url: string) => Promise<unknown>;
  urlOf?: (url: string) => string;
} = {}): Promise<"activated" | "activation_failed" | "takeover"> {
  let rawUrl: string;
  let probeUrl: string;
  try {
    rawUrl = readFileSync(file, "utf-8").trim();
    const parsed = new URL(rawUrl);
    parsed.hash = "";
    probeUrl = parsed.href;
  } catch {
    return "takeover";
  }
  try {
    await reachPage(probeUrl);
  } catch {
    return "takeover";
  }
  try {
    return (await open(urlOf(rawUrl))) ? "activated" : "activation_failed";
  } catch {
    return "activation_failed";
  }
}

/**
 * The two icons and the script where PowerShell reads them: the compiled exe carries them (`with { type: "file" }`), so
 * a real path is written out at every start rather than read from the source tree: written as bytes, since a copy cannot
 * read an embedded file on Windows (`~BUN` has no file to copy).
 */
function writeTrayFiles() {
  mkdirSync(TRAY_DIR, { recursive: true });
  for (const [name, source] of [
    ["tray.ps1", trayScript],
    ["tray.ico", trayIcon],
    ["tray-broken.ico", trayBrokenIcon],
  ] as const) {
    writeFileSync(join(TRAY_DIR, name), readFileSync(source));
  }
}

/** Pairing and agent accounts have their own pages, even before setup finishes; Set up Life resumes setup where a start
 * would open it (`startupPageOf`), or on a saved speech model's check, and shows the closing screen once nothing is
 * left. */
export function trayStepOf(
  click: Exclude<TrayClick, "open-life" | "quit">,
  readState: () => StartupSetupState = readStartupSetupState
): string | undefined {
  if (click === "set-up-life") {
    try {
      const page = startupPageOf(readState());
      return page.open ? page.step : undefined;
    } catch {
      // Unreadable settings: setup still opens, on its own first page.
      return undefined;
    }
  }
  const page = {
    "agent-accounts": "agents",
    "connect-google": "sources",
    "messaging-sign-in": "messaging",
    "move-life": "move",
    "pair-an-app": "pair",
    "teach-your-voice": "voice",
  } as const;
  return page[click];
}

/** What Open Life, or starting Life again by hand, shows: his window. Setup instead while it is unfinished, his backup's
 * new key isn't saved yet (the window must never let him miss it) or the settings can't be read. `url`: the page's own. */
export function lifeUrlOf(
  url: string,
  readState: () => StartupSetupState = readStartupSetupState
): string {
  try {
    const state = readState();
    const hasUnfinishedCursor =
      state.setupCursor !== null &&
      state.setupCursor !== undefined &&
      state.setupCursor !== "done" &&
      !state.phonePaired;
    if (
      state.started &&
      !state.isBackupKeyUnsaved &&
      state.moveParked !== true &&
      !hasUnfinishedCursor
    ) {
      return url.replace("/#", "/overview#");
    }
  } catch {
    // Setup says what to do, on its own first page.
  }
  return setupPageUrlOf(url, trayStepOf("set-up-life", readState));
}

/** How often the Windows supervisor checks for newly queued steps (`computer-handoffs.json`) and a bridges' restart asked. */
const HANDOFF_POLL_MS = 2 * SECOND;

/**
 * The tray's handoff acks and dismissals, written from the supervisor's one loop: each write tries the handoffs' lock
 * once, so a busy lock never freezes the page and the tray. A skipped write stays pending and is tried again on the
 * next tray line or handoff poll (`flush`); a busy streak is logged once.
 */
export function trayHandoffWritesOf(refreshTrayMenu: () => void) {
  const acks = new Set<string>();
  const dismissals = new Set<string>();
  let isBusy = false;
  const flush = (): void => {
    try {
      if (acks.size > 0) {
        acknowledgeComputerHandoffs([...acks], clock(), 0);
        acks.clear();
      }
      if (dismissals.size > 0) {
        const cleared = clearComputerHandoffs([...dismissals], 0);
        dismissals.clear();
        if (cleared > 0) {
          refreshTrayMenu();
        }
      }
      isBusy = false;
    } catch (error) {
      if (!(error instanceof SyncLockTimeout)) {
        // Not a busy lock: retrying would fail the same way.
        acks.clear();
        dismissals.clear();
        failedAt("handoff_write")(error);
      } else if (!isBusy) {
        isBusy = true;
        failedAt("handoff_write")(error);
      }
    }
  };
  return {
    ack(ids: readonly string[]) {
      for (const id of ids) {
        acks.add(id);
      }
      flush();
    },
    dismiss(id: string) {
      dismissals.add(id);
      flush();
    },
    flush,
  };
}

/** Routes one line emitted by `tray.ps1` (menu click, failure retry/dismiss, recordings folder, handoff ack/click/dismiss, or update prompt action). Pure dispatch. */
export function dispatchTrayLine(
  line: string,
  handlers: {
    onClick: (click: TrayClick) => void;
    onFailureClick: (click: TrayFailureClick) => void;
    onHandoffAck: (ids: string[]) => void;
    onHandoffClick: (id: string) => void;
    onHandoffDismiss: (id: string) => void;
    onRecordingsPick: (pick: RecordingsPick) => void;
    onUpdateAction: (action: TrayUpdateAction) => void;
  }
): void {
  const click = clickOf(line);
  if (click) {
    handlers.onClick(click);
    return;
  }
  const failureClick = failureClickOf(line);
  if (failureClick) {
    handlers.onFailureClick(failureClick);
    return;
  }
  const recordingsPick = recordingsPickOf(line);
  if (recordingsPick) {
    handlers.onRecordingsPick(recordingsPick);
    return;
  }
  const ack = handoffAckOf(line);
  if (ack) {
    handlers.onHandoffAck(ack);
    return;
  }
  const dismissId = handoffDismissOf(line);
  if (dismissId !== undefined) {
    handlers.onHandoffDismiss(dismissId);
    return;
  }
  const handoffId = handoffClickOf(line);
  if (handoffId !== undefined) {
    handlers.onHandoffClick(handoffId);
    return;
  }
  const updateAction = updateActionOf(line);
  if (updateAction !== undefined) {
    handlers.onUpdateAction(updateAction);
  }
}

/** Handles clicking a handed-off row in the Windows tray: opens setup pages, else delegates to `openAction`. */
export function handleWindowsHandoffClick(
  id: string,
  {
    openAction = openComputerHandoffAction,
    openPage,
    readHandoff = readComputerHandoff,
  }: {
    openAction?: (handoffId: string) => Promise<unknown>;
    openPage: (step?: string) => void;
    readHandoff?: typeof readComputerHandoff;
  }
): void {
  const handoff = readHandoff(id);
  if (!handoff) {
    return;
  }
  if (handoff.action.kind === "setup-page") {
    openPage(handoff.action.page);
    return;
  }
  openAction(id).catch(failedAt("handoff_open"));
}

/** The integrations couldn't be read: the Mac's words. */
const CONNECTIONS_UNREAD: TrayFailure = {
  canRetry: true,
  id: "integrations",
  reason: "Life couldn’t read its connection status.",
};

/** The tray's clicks and handoff acknowledgements, one JSON line each on its stdout. */
async function readClicks(
  stream: ReadableStream<Uint8Array>,
  handlers: Parameters<typeof dispatchTrayLine>[1]
) {
  await onLines(stream, (line) => dispatchTrayLine(line, handlers));
}

/**
 * Writes to the tray until it is closed or gone. A tray that died (EPIPE, thrown or rejected) costs its icon, never
 * Life: `onGone` hears it once, nothing more is written, and opening Life again still reaches this supervisor.
 */
export function trayWriterOf(
  write: (line: string) => unknown,
  onGone: (error: unknown) => void
) {
  let isOpen = true;
  const lose = (error: unknown) => {
    if (isOpen) {
      isOpen = false;
      onGone(error);
    }
  };
  return {
    close: () => {
      isOpen = false;
    },
    send: async (line: string) => {
      if (!isOpen) {
        return;
      }
      try {
        await write(line);
      } catch (error) {
        lose(error);
      }
    },
  };
}

/** Whether the startup EFS pass should run: never during an unfinished/unconfirmed update, and only when eligible or already encrypted. */
export const shouldRunStoragePassAtStart = (input: {
  alreadyEncrypted: boolean;
  eligible: boolean;
  updateInProgress: boolean;
}): boolean =>
  !input.updateInProgress && (input.eligible || input.alreadyEncrypted);

/** Adds one plain tray status row while the startup EFS encryption child is running. */
export const withEncryptingRow = (
  menu: TrayMenu,
  encrypting: boolean
): TrayMenu =>
  encrypting
    ? {
        ...menu,
        rows: [
          { dot: "connecting", text: "Encrypting Life’s files…" },
          ...menu.rows,
        ],
      }
    : menu;

/** The supervisor itself: `life.exe` with no command, until he quits it from the tray. Windows only. */
export async function superviseCommand(): Promise<number> {
  if (!WINDOWS) {
    console.error(
      "supervise is the Windows supervisor's: Life.app is the Mac's"
    );
    return 2;
  }
  // One start at a time, until its page answers: a second one waits here, then finds it.
  mkdirSync(LOGS, { recursive: true });
  const startLock = join(LOGS, "start.lock");
  const starting = await waitToTake(startLock, undefined, 250);
  // The page decides: a running supervisor's answers, so this start only opens it and leaves.
  if ((await activateExistingSupervisor()) !== "takeover") {
    releasePath(startLock, starting);
    return 0;
  }
  // Never before the check above: a second start would overwrite the files the running tray reads.
  writeTrayFiles();
  // Before setup can write anything of his.
  encryptNewInstall();
  reporter = createSetupReporter();
  reached("started");
  let reconcileOnMutate = () => undefined;
  let isSetupAdmitted = () => false;
  let retryPart = (_part: string): Promise<boolean> => Promise.resolve(false);
  let aroundMoveTask = <T>(task: () => Promise<T>): Promise<T> => task();
  // Setup's page, on a port of the system's choosing, its key in the address's fragment.
  let page: ReturnType<typeof serveSetup> | undefined;
  try {
    page = serveSetup(
      runHelper,
      () => reconcileOnMutate(),
      reporter,
      () => isSetupAdmitted(),
      { retry: (part) => retryPart(part) },
      undefined,
      (task) => aroundMoveTask(task)
    );
    writeFileSync(SETUP_PAGE_FILE, page.url);
    reached("page_served");
  } catch (error) {
    page?.close();
    failedAt("page_served")(error);
    return 1;
  } finally {
    releasePath(startLock, starting);
  }

  // Open setup from minimal local state only after startup admission completes so unmigrated settings never fail reads.
  const initialSetup = startupSetupOpenerOf({
    onError: failedAt("open_page"),
    onOpened: () => reached("open_page"),
    open: (step) => page.open(step),
    readState: readStartupSetupState,
  });

  try {
    resumeRecovery();
  } catch (error) {
    log("run.error", { ...errorOf(error), step: "windows-update.resume" });
  }

  const supervisor = supervisorOf({
    prepareStorage: () => {
      const updateInProgress =
        updateOutcome()?.phase === "checking" || isRecoveryRunning();
      const eligible = storageEncryptionEligibilityOf(
        readStorageEncryptionEligibility()
      ).eligible;
      return shouldRunStoragePassAtStart({
        alreadyEncrypted: isRootAlreadyEncrypted(),
        eligible,
        updateInProgress,
      })
        ? startChild("encrypt-storage", ["encrypt-storage"])
        : undefined;
    },
    onStorageStateChange: () => tell(lastMenu),
    admit: async () => {
      await runStartupAdmission();
    },
    app: () => {
      const answer = appAnswer();
      if (answer.started) {
        page.keepSpeech();
      }
      return Promise.resolve(answer);
    },
    applyOpenAtLogin: (on) => {
      const result = on ? writeRunKey() : removeRunKey();
      page.setStartupRegistration(
        result.ok ? (on ? "registered" : "off") : "failed"
      );
      if (!result.ok) {
        log("run.error", {
          code: result.code,
          error: result.stderr || `reg exited ${result.code}`,
          step: on
            ? "windows.open_at_login.add"
            : "windows.open_at_login.remove",
        });
        return false;
      }
      return true;
    },
    fingerprints: async () => {
      const [server, identity, embedder] = await Promise.all([
        readVoiceFingerprint("server"),
        readVoiceFingerprint("identity"),
        readVoiceFingerprint("embedder"),
      ]);
      const restart = readRestartAsked();
      return {
        ...(restart !== undefined && { "bridge run": restart }),
        ...(server !== undefined && { "voice run server": server }),
        ...(identity !== undefined && { "voice run identity": identity }),
        ...(embedder !== undefined && { "voice run embedder": embedder }),
      };
    },
    letGoOfScreen: () => letGoOfScreenOnWindows(),
    menu: async () =>
      trayMenuOf(
        diagnostics.integrations(await integrationsNow()),
        readComputerHandoffs(),
        undefined,
        readEmbedderModelStatus(),
        {
          showExportRecordings: hasExportableRecordings(),
        }
      ),
    start: (name, args, fingerprint) => {
      const child = startChild(
        name,
        // The runner says back which restart it was started for.
        name === "bridge run" && fingerprint !== undefined
          ? [...args, fingerprint]
          : args
      );
      if (name === "gateway") {
        reached("gateway_started");
      }
      if (name === "voice run server") {
        reconcileVoiceSwitches(settings(), {
          tries: 10,
          waitMs: SECOND,
        }).catch(failedAt("voice_switches"));
      }
      return child;
    },
    now: realTime,
    onFailures: () => tell(lastMenu),
    stop: stopChild,
    wait: (ms) => Bun.sleep(ms),
  });
  reconcileOnMutate = () => {
    supervisor.reconcile().catch(failedAt("reconcile"));
  };
  isSetupAdmitted = () => supervisor.isAdmitted();
  retryPart = supervisor.retry;
  aroundMoveTask = supervisor.whileAllStopped;

  const tray = Bun.spawn(
    [
      WINDOWS_POWERSHELL,
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-WindowStyle",
      "Hidden",
      "-File",
      join(TRAY_DIR, "tray.ps1"),
      "-Icon",
      join(TRAY_DIR, "tray.ico"),
      "-BrokenIcon",
      join(TRAY_DIR, "tray-broken.ico"),
      // What its "Restart Life" ends and starts again when this supervisor stops writing (`tray.ps1`).
      "-SupervisorPid",
      String(process.pid),
      "-Exe",
      process.execPath,
      // Where it logs its own state (`tray.log`).
      "-Logs",
      LOGS,
    ],
    { stderr: "ignore", stdin: "pipe", stdout: "pipe", windowsHide: true }
  );
  // In the job like the children: a supervisor that crashed leaves no tray icon behind. The one process a refusal
  // leaves running (never `containOrEnd`): ended, Life would have no Quit, and a tray outside the job only leaves a dead
  // icon after a crash, never a second set of children.
  supervisorJob.add(tray.pid);
  reached("tray_started");
  // The last menu told: re-told every minute even when the minute failed, as the tray reads three silent minutes as a
  // frozen supervisor. Any current update offer is merged on every write so menu refreshes never clear it.
  let lastMenu: TrayMenu = {
    broken: false,
    rows: [],
    showExportRecordings: false,
    showTeachVoice: false,
  };
  const trayWriter = trayWriterOf(
    (line) => tray.stdin.write(line),
    (error) => {
      log("run.error", { ...errorOf(error), step: "windows.tray" });
    }
  );
  /** The integrations' last read failed or never answered: the menu shows the ones before it. */
  let isMenuUnread = false;
  const recordings = recordingsJobOf({
    onChange: () => tell(lastMenu),
    onError: (error) => {
      log("run.error", { ...errorOf(error), step: "windows.recordings" });
    },
    run: runHelper,
    whileServerStopped: (task) =>
      supervisor.whileStopped("voice run server", task),
  });
  let readUpdate: () => TrayUpdate | undefined = () => undefined;
  const tell = (menu: TrayMenu) => {
    const base: TrayMenu = {
      broken: menu.broken,
      rows: menu.rows,
      showExportRecordings: menu.showExportRecordings,
      showTeachVoice: menu.showTeachVoice,
    };
    lastMenu = base;
    const update = readUpdate();
    const { moveParked, phonePaired, started } = supervisor.latestAnswer();
    const message: TrayMenu = {
      ...withFailures(
        withEncryptingRow(base, supervisor.isPreparingStorage()),
        [
          ...supervisor.failures(),
          ...(isMenuUnread ? [CONNECTIONS_UNREAD] : []),
          ...recordings.failures(),
        ]
      ),
      ...(moveParked === true && { moveParked: true }),
      ...(recordings.isRunning() && { recordingsRunning: true }),
      ...(started && { started: true }),
      ...(update === undefined ? {} : { update }),
    };
    void trayWriter.send(
      `${trayMessageOf(message, diagnostics.summary({ phonePaired, started }))}\n`
    );
  };

  let requestTimer: Timer | undefined;
  let updateTimer: Timer | undefined;
  let startupHeartbeat: Timer | undefined;
  let timer: Timer | undefined;
  let handoffTimer: Timer | undefined;
  const quit = quitOf({
    exit: () => process.exit(0),
    hideTray: () => {
      clearInterval(startupHeartbeat);
      clearInterval(timer);
      clearInterval(handoffTimer);
      clearInterval(requestTimer);
      clearInterval(updateTimer);
      // The minute that starts an update can finish after this: it writes nothing more.
      trayWriter.close();
      tray.kill();
    },
    release: () => {
      page.close();
      rmSync(SETUP_PAGE_FILE, { force: true });
    },
    stopChildren: () => supervisor.stop(),
  });
  /** This same Life again, after an update that didn't happen; one the recovery script holds is started by that script. */
  const restartUnchanged = () => {
    if (isRecoveryRunning()) {
      return;
    }
    const program = process.execPath;
    Bun.spawn([program], {
      detached: true,
      windowsHide: true,
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    }).unref();
  };

  // Velopack's update: checked at start and every six hours; prompts via the tray and only downloads/applies after
  // acceptance for that version, at the first idle minute (setup done, no nightly or import running).
  const updates = updateLoopOf({
    busyReason: () => {
      if (supervisor.isNightlyRunning()) {
        return "nightly";
      }
      if (runningImport() !== null) {
        return "import";
      }
      if (isLiveVoiceRunning()) {
        return "liveVoice";
      }
      if (recordings.isRunning()) {
        return "voice";
      }
      if (readComputerHandoffs().length > 0) {
        return "ownerStep";
      }
      if (supervisor.latestAnswer().backupKeyUnsaved === true) {
        return "recoveryKey";
      }
      return undefined;
    },
    isIdle: () =>
      supervisor.isIdle() &&
      isSetUp() &&
      held(hostMigrationsLockOf()) === null &&
      !recordings.isRunning(),
    onActiveChange: (active) => supervisor.setUpdateActive(active),
    onChange: () => {
      tell(lastMenu);
      updates.heartbeat();
    },
    onError: (error) => {
      log("run.error", { ...errorOf(error), step: "windows-update" });
    },
    quit: (handoff) => quit(handoff, restartUnchanged),
  });
  readUpdate = () => {
    const update = updates.trayUpdate();
    return update && updates.deferred() === true
      ? { ...update, deferred: true }
      : update;
  };
  updates.heartbeat();
  updateTimer = setInterval(() => {
    try {
      if (supervisor.isAdmitted()) {
        clearParkedUpdate(windowsVersion);
      }
    } catch (error) {
      log("run.error", { ...errorOf(error), step: "windows-update.clear" });
    }
    updates.heartbeat();
    try {
      const helpers = supervisor.helperPids();
      reportHelpers(
        helpers,
        supervisor.isNightlyRunning(),
        supervisor
          .latestAnswer()
          .supervised.every((args) => helpers[args.join(" ")] !== undefined)
      );
    } catch (error) {
      failedAt("reconcile")(error);
    }
  }, 5 * SECOND);
  requestTimer = setInterval(() => {
    if (hasNewHostUpdateRequest()) {
      updates.heartbeat();
    }
  }, SECOND);

  // The menu reads the integrations, some over the network: one that fails or never answers keeps the tray's last menu.
  const menuNow = async (): Promise<TrayMenu> => {
    try {
      let isLate = false;
      const menu = await answerWithin(supervisor.menu(), MENU_READ_MS, () => {
        isLate = true;
        failedAt("menu_timeout")(new Error("tray menu read timed out"));
        return lastMenu;
      });
      isMenuUnread = isLate;
      return menu;
    } catch (error) {
      isMenuUnread = true;
      failedAt("menu_read")(error);
      return lastMenu;
    }
  };
  const refreshTrayMenu = () => {
    menuNow().then(tell).catch(failedAt("menu_read"));
  };

  const handoffWrites = trayHandoffWritesOf(refreshTrayMenu);
  const clicking = readClicks(tray.stdout, {
    onClick: (click) => {
      if (click === "quit") {
        // Never sleep's guard stops with Life: Life's own hold goes once its children have stopped (never refused; a
        // stop that fails skips it, and the next start matches never sleep at once).
        quit(() => liftNeverSleep().then(() => undefined, failedAt("quit")));
      } else {
        initialSetup.markOpenedManually();
        void (click === "open-life"
          ? openLifeWindow(lifeUrlOf(page.url))
          : page.open(trayStepOf(click)));
      }
    },
    onFailureClick: ({ action, id }) => {
      if (action === "dismiss") {
        recordings.dismiss(id);
      } else {
        void supervisor
          .retry(id)
          .catch(failedAt("reconcile"))
          .then(refreshTrayMenu);
      }
    },
    onHandoffAck: (ids) => handoffWrites.ack(ids),
    onHandoffClick: (id) => {
      handleWindowsHandoffClick(id, {
        openPage: (step) => {
          initialSetup.markOpenedManually();
          void page.open(step);
        },
      });
    },
    onHandoffDismiss: (id) => handoffWrites.dismiss(id),
    onRecordingsPick: (pick) => {
      void recordings.start(pick);
    },
    onUpdateAction: (action) => {
      if (
        action.prompt !== updates.trayUpdate()?.prompt ||
        action.deferred !== updates.deferred()
      ) {
        return;
      }
      if (action.action === "accept") {
        void updates.accept(action.version);
      } else {
        updates.later(action.version);
      }
    },
  });

  // The menu's own items (Set up, Pair, Quit) before the first reconcile, which may take a while (e.g. first EFS pass):
  // keep heartbeating the tray every minute so tray.ps1 never mistakes a long first pass for a frozen supervisor.
  tell(lastMenu);
  startupHeartbeat = setInterval(() => tell(lastMenu), MIN);
  let lastRestart = readRestartAsked();
  // If minimal startup state couldn't be read, the first successful reconcile recovers and opens setup once.
  const first = await supervisor.reconcile().catch((error: unknown) => {
    failedAt("first_reconcile")(error);
  });
  clearInterval(startupHeartbeat);
  startupHeartbeat = undefined;
  if (first !== undefined) {
    reached("first_reconcile");
    void initialSetup.onReconcile(first);
  }
  let lastHandoffsVersion = computerHandoffsVersionOf(readComputerHandoffs());
  tell(await menuNow());
  reached("menu_told");
  supervisor.nightly();
  void updates.look();
  handoffTimer = setInterval(() => {
    handoffWrites.flush();
    const restart = readRestartAsked();
    if (restart !== undefined && restart !== lastRestart) {
      lastRestart = restart;
      reconcileOnMutate();
    }
    const version = computerHandoffsVersionOf(readComputerHandoffs());
    if (version !== lastHandoffsVersion) {
      lastHandoffsVersion = version;
      refreshTrayMenu();
    }
  }, HANDOFF_POLL_MS);
  timer = setInterval(() => {
    diagnostics.minute();
    // A minute that failed changes nothing: the next one reconciles again, and the tray keeps its last rows.
    supervisor
      .minute()
      .then((answer) => {
        void initialSetup.onReconcile(answer);
        lastHandoffsVersion = computerHandoffsVersionOf(readComputerHandoffs());
        return menuNow();
      })
      .then(tell)
      .catch((error: unknown) => {
        failedAt("minute")(error);
        tell(lastMenu);
      });
    updates.tick();
  }, MIN);

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => quit());
  }
  await clicking;
  // Until he quits: the tray's click or a signal ends it (`quit`).
  return await new Promise<number>(() => undefined);
}
