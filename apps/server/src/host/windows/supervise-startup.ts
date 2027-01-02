import { readFileSync } from "node:fs";

import { clock } from "../../core/clock";
import { SyncLockTimeout } from "../../core/lock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { MACHINE_DIR, SETUP_PAGE_FILE } from "../../core/platform";
import { settings, usesLocalSpeech } from "../../core/settings";
import { readComputerHandoff } from "../../memory/asks/computer-handoff";
import { hasParkedMarker } from "../backups/move-lease";
import { hasPairedPhone } from "../connector/oauth-store";
import { openInBrowser, setupPageUrlOf } from "../platform/children";
import {
  acknowledgeComputerHandoffs,
  clearComputerHandoffs,
} from "../platform/computer-handoffs";
import { windowHelperOnWindows } from "../platform/screen-windows";
import { speechToRecheck } from "../platform/speech-windows";
import { isSetUp } from "../setup/init";
import { openComputerHandoffAction } from "../setup/open-computer-handoff";
import type { SetupCursor } from "../setup/setup-cursor";
import { readSetupCursor } from "../setup/setup-cursor";
import { mustSetupShowKey } from "../setup/setup-key-page";
import type {
  RecordingsPick,
  TrayClick,
  TrayFailureClick,
  TrayMenu,
  TrayUpdateAction,
} from "./tray";
import {
  clickOf,
  failureClickOf,
  handoffAckOf,
  handoffClickOf,
  handoffDismissOf,
  recordingsPickOf,
  updateActionOf,
} from "./tray";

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

/**
 * The tray's handoff acks and dismissals, written from the supervisor's one loop: each write tries the handoffs' lock
 * once, so a busy lock never freezes the page and the tray. A skipped write stays pending and is tried again on the
 * next tray line or handoff poll (`flush`); a busy streak is logged once.
 */
export function trayHandoffWritesOf(
  refreshTrayMenu: () => void,
  onError: (error: unknown) => void = (error) => {
    log("run.error", {
      ...errorOf(error),
      stage: "handoff_write",
      step: "supervisor",
    });
  }
) {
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
        onError(error);
      } else if (!isBusy) {
        isBusy = true;
        onError(error);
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

/** Handles clicking a handed-off row in the Windows tray: opens setup pages, else delegates to `openAction`. */
export function handleWindowsHandoffClick(
  id: string,
  {
    onError = (error: unknown) => {
      log("run.error", {
        ...errorOf(error),
        stage: "handoff_open",
        step: "supervisor",
      });
    },
    openAction = openComputerHandoffAction,
    openPage,
    readHandoff = readComputerHandoff,
  }: {
    onError?: (error: unknown) => void;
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
  openAction(id).catch(onError);
}
