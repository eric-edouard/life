import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { clock, MIN, realTime, SECOND } from "../../core/clock";
import { SyncLockTimeout } from "../../core/lock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import {
  APP_MACHINE_DIR,
  LOGS,
  SETUP_PAGE_FILE,
  WINDOWS,
} from "../../core/platform";
import { settings } from "../../core/settings";
import {
  computerHandoffsVersionOf,
  readComputerHandoff,
  readComputerHandoffs,
} from "../../memory/asks/computer-handoff";
import { integrationsNow } from "../integrations/integrations";
import { liftNeverSleep } from "../platform/never-sleep";
import {
  NIGHTLY_EVERY_MINUTES,
  RESTART_AFTER_SECONDS,
} from "../processes/supervised";
import { readVoiceServerFingerprint } from "../processes/voice";
import { reconcileVoiceSwitches } from "../processes/voice-switches";
import {
  acknowledgeComputerHandoffs,
  clearComputerHandoffs,
} from "../setup/computer-handoffs";
import { enableWhatsapp } from "../setup/connect-whatsapp";
import { openComputerHandoffAction } from "../setup/open-computer-handoff";
import type { SetupReporter, SupervisorStage } from "../setup/setup-reporting";
import { createSetupReporter } from "../setup/setup-reporting";
import { appAnswer } from "../status/app-answer";
import { publishLinkFailure } from "../status/whatsapp-link-health";
import type { Child } from "./children";
import {
  onLines,
  openInBrowser,
  runHelper,
  startChild,
  stopChild,
} from "./children";
import { supervisorJob } from "./job-object";
import { removeRunKey, writeRunKey } from "./launch-at-login";
import { serveSetup } from "./setup-server";
import {
  readSpeechModel,
  speechPaths,
  speechToRecheck,
} from "./speech-windows";
import type { TrayClick, TrayMenu, TrayUpdate, TrayUpdateAction } from "./tray";
import {
  clickOf,
  handoffAckOf,
  handoffClickOf,
  handoffDismissOf,
  trayMenuOf,
  trayMessageOf,
  updateActionOf,
} from "./tray";
import trayBrokenIcon from "./tray-broken.ico" with { type: "file" };
import trayIcon from "./tray.ico" with { type: "file" };
import trayScript from "./tray.ps1" with { type: "file" };
import { updateLoopOf } from "./update";
import { whatsappLive } from "./whatsapp-live";
import { outcome, reportHelpers } from "./windows-recovery";

// The Windows supervisor: `life.exe` with no command. It keeps the helper commands `life app` names running as its own
// children (its Mac twin is Life.app's Supervisor.swift), runs the nightly on its interval, and shows the tray
// (`tray.ps1`: the Mac's menu bar here). Windows-only: nothing but the CLI entry imports this folder.

/** The running supervisor's report (`superviseCommand` sets it; tests leave it unset): setup's progress report, which
 * sends only while setup is unfinished and `reporting.setup` is on. */
let reporter: SetupReporter | undefined;

/** The supervisor's own log, its stages and failures one line each, so the tray's "Copy diagnostics…" names the stuck
 * step. A `life-` log: the process logs' one rotation rule bounds it (`process-logs.ts`). */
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
  reporter?.supervisor("supervisor_stage", stage);
};

/** A failure at `stage`: Life's log has its error, the supervisor's log its first line, and setup's report the stage's word alone. */
const failedAt =
  (stage: SupervisorStage) =>
  (error: unknown): void => {
    const err = errorOf(error);
    log("run.error", { ...err, stage, step: "supervisor" });
    supervisorLine(`error ${stage} ${err.error}`);
    reporter?.supervisor("supervisor_error", stage);
  };

/** Where PowerShell reads its script and icons from: Life's own folder, beside the supervisor's other files, never the source tree. */
const TRAY_DIR = join(APP_MACHINE_DIR, "tray");

/** How long Quit lets a running nightly end on its own before stopping it: it may be writing memory. */
export const QUIT_WAITS_FOR_NIGHTLY_MS = 30 * MIN;

/** `life app`'s answer as the supervisor needs it: what to keep running, and how often to run the nightly and restart a child. */
export interface SupervisorAnswer {
  gatewayFingerprint?: string;
  nightlyEveryMinutes: number;
  openAtLogin?: boolean;
  /** No phone paired yet: setup's page opens by itself, as the Mac's window does. */
  phonePaired: boolean;
  restartAfterSeconds: number;
  /** Setup done: before it, no child runs at all (only the setup page and the tray). */
  started: boolean;
  supervised: string[][];
}

/** What the supervisor does to this computer, and what it starts: a test gives its own, with its own clock. */
export interface SupervisorMachine {
  /** `life app`'s answer, read in process (`appAnswer`). */
  app: () => Promise<SupervisorAnswer>;
  applyOpenAtLogin?: (on: boolean) => boolean | void;
  /** Effective launch fingerprints by child name (e.g. `"voice run server"`): a change restarts that child. */
  fingerprints?: () => Promise<Partial<Record<string, string>>>;
  /** The tray's menu: the integrations now (`trayMenuOf`). */
  menu: () => Promise<TrayMenu>;
  /** Now in ms, for how long a child ran: the wall clock, or a test's own. */
  now: () => number;
  /** Starts `args` as the child `name`, as a child of this same program. */
  start: (name: string, args: string[]) => Child;
  /** Ends a child with everything it started. */
  stop: (child: Child) => void;
  /** Resolves after `ms`: the wall clock, or a test's own. */
  wait: (ms: number) => Promise<void>;
}

/** The longest a crashed child waits to start again, as the Mac's `CommandBackoff`. */
const RESTART_MAX_SECONDS = 300;
/** A run this long was healthy: the child's next crash waits the answer's delay again. */
export const HEALTHY_RUN_MS = 30 * SECOND;

/** A crashed child's delay after `crashes` crashes in a row: the answer's delay, doubled each time, up to 5 minutes. */
const restartDelaySecondsOf = (base: number, crashes: number) =>
  Math.min(
    Math.max(base, 1) * 2 ** Math.max(crashes - 1, 0),
    RESTART_MAX_SECONDS
  );

/** How long the tray's menu read may take: it reads the integrations, some over the network, and the minute's loop
 * waits on it. */
export const MENU_READ_MS = 30 * SECOND;

/** `read`'s answer, or `fallback` once `ms` passed without one (the read itself may still finish, unheard). */
export async function answerWithin<T>(
  read: Promise<T>,
  ms: number,
  fallback: () => T
): Promise<T> {
  let timer: Timer | undefined;
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => resolve("late"), ms);
  });
  try {
    const first = await Promise.race([read, late]);
    return first === "late" ? fallback() : first;
  } finally {
    clearTimeout(timer);
  }
}

/** The supervisor's decisions, apart from the machine: what to keep running when, and what the tray shows. */
export function supervisorOf(machine: SupervisorMachine) {
  const children = new Map<string, Child>();
  const childFingerprints = new Map<string, string | undefined>();
  /** Crashes in a row by child, and the children waiting out their delay: a reconcile never starts one early. */
  const crashes = new Map<string, number>();
  const backingOff = new Set<string>();
  let wanted = new Map<string, string[]>();
  let answer: SupervisorAnswer = {
    nightlyEveryMinutes: NIGHTLY_EVERY_MINUTES,
    phonePaired: false,
    restartAfterSeconds: RESTART_AFTER_SECONDS,
    started: false,
    supervised: [],
  };
  let nightly: Child | null = null;
  let minutes = 0;
  let queue: Promise<unknown> = Promise.resolve();
  /** Quit began: no read of `life app` starts anything again. */
  let isQuitting = false;
  let appliedLogin: boolean | undefined;

  const applyLogin = (on: boolean) => {
    if (appliedLogin === on) {
      return;
    }
    if (machine.applyOpenAtLogin?.(on) !== false) {
      appliedLogin = on;
    }
  };
  const nameOf = (args: string[]) => args.join(" ");

  /** Starts `args` as `name`, and again after its backoff (`restartDelaySecondsOf`) when it stops, while it is still wanted. */
  function keep(name: string, args: string[]) {
    const startedAt = machine.now();
    const child = machine.start(name, args);
    children.set(name, child);
    child.exited.then(async () => {
      // Stopped on purpose: it is no child of ours any more.
      if (children.get(name) !== child) {
        return;
      }
      children.delete(name);
      if (!wanted.has(name)) {
        return;
      }
      const count =
        machine.now() - startedAt >= HEALTHY_RUN_MS
          ? 1
          : (crashes.get(name) ?? 0) + 1;
      crashes.set(name, count);
      backingOff.add(name);
      await machine.wait(
        restartDelaySecondsOf(answer.restartAfterSeconds, count) * 1000
      );
      backingOff.delete(name);
      if (wanted.has(name) && !children.has(name)) {
        keep(name, args);
      }
    });
  }

  /** Whether `name`'s launch changed: both fingerprints known and different (one not read this turn never restarts it). */
  const isRelaunchDue = (name: string, next: string | undefined) => {
    const prev = childFingerprints.get(name);
    return next !== undefined && prev !== undefined && next !== prev;
  };

  async function readSupervisorFingerprints(
    next: SupervisorAnswer
  ): Promise<Partial<Record<string, string>>> {
    return {
      ...(next.gatewayFingerprint ? { gateway: next.gatewayFingerprint } : {}),
      ...(await machine.fingerprints?.()),
    };
  }

  /** The set of children as `life app` answers it now: what went is stopped, what changed config is restarted, what came is started. */
  async function reconcileNow(): Promise<SupervisorAnswer> {
    const next = await machine.app();
    const nextFingerprints = await readSupervisorFingerprints(next);
    // A read that was under way when Quit began: what it answers is no longer wanted.
    if (isQuitting) {
      return answer;
    }
    applyLogin(next.openAtLogin !== false);
    answer = next;
    wanted = new Map(
      (answer.started ? answer.supervised : []).map((args) => [
        nameOf(args),
        args,
      ])
    );
    let stopError: { value: unknown } | undefined;
    for (const [name, child] of [...children]) {
      if (!(!wanted.has(name) || isRelaunchDue(name, nextFingerprints[name]))) {
        continue;
      }
      try {
        machine.stop(child);
        children.delete(name);
        childFingerprints.delete(name);
        crashes.delete(name);
      } catch (error) {
        stopError ??= { value: error };
      }
    }
    for (const [name, args] of wanted) {
      if (backingOff.has(name)) {
        continue;
      }
      if (!children.has(name)) {
        childFingerprints.set(name, nextFingerprints[name]);
        keep(name, args);
      } else if (
        childFingerprints.get(name) === undefined &&
        nextFingerprints[name] !== undefined
      ) {
        childFingerprints.set(name, nextFingerprints[name]);
      }
    }
    if (stopError) {
      throw stopError.value;
    }
    return answer;
  }

  /** Serializes concurrent reconciles (`minute` and setup mutations) so an older read never overwrites a newer one. */
  function reconcile(): Promise<SupervisorAnswer> {
    const run = queue.then(reconcileNow, reconcileNow);
    // The caller observes its rejection; the next reconcile handles either completion above.
    queue = run;
    return run;
  }

  /** The nightly's due run: one that still runs is left to finish (its own lock would refuse a second). */
  function nightlyNow() {
    if (isQuitting || !answer.started || nightly) {
      return;
    }
    const child = machine.start("memory nightly", ["memory", "nightly"]);
    nightly = child;
    child.exited.then(() => {
      if (nightly === child) {
        nightly = null;
      }
    });
  }

  /** The supervisor's minute: the set again, the nightly on its interval, and the tray's rows. */
  async function minute(): Promise<SupervisorAnswer> {
    minutes += 1;
    const now = await reconcile();
    if (minutes % Math.max(1, now.nightlyEveryMinutes) === 0) {
      nightlyNow();
    }
    return now;
  }

  /** The tray's menu: nothing while Life isn't set up. */
  async function menu(): Promise<TrayMenu> {
    return answer.started ? await machine.menu() : { broken: false, rows: [] };
  }

  /**
   * The supervisor quits: every child of its own stops at once, but a running nightly, which may be writing memory, is
   * left `QUIT_WAITS_FOR_NIGHTLY_MS` to end on its own (as an update waits for it); past that it is stopped too, and
   * the next run resumes (every step caches). Resolves once no child of its own runs.
   */
  async function stop() {
    isQuitting = true;
    let stopError: { value: unknown } | undefined;
    for (const [name, child] of [...children]) {
      try {
        machine.stop(child);
        children.delete(name);
        childFingerprints.delete(name);
      } catch (error) {
        stopError ??= { value: error };
      }
    }
    wanted = new Map();
    answer = { ...answer, started: false, supervised: [] };
    const running = nightly;
    if (running) {
      const hasEnded = await Promise.race([
        running.exited.then(() => true),
        machine.wait(QUIT_WAITS_FOR_NIGHTLY_MS).then(() => false),
      ]);
      if (hasEnded) {
        nightly = null;
      } else {
        try {
          machine.stop(running);
          nightly = null;
        } catch (error) {
          stopError ??= { value: error };
        }
      }
    }
    if (stopError) {
      throw stopError.value;
    }
  }

  /** Whether a nightly still runs: an update waits for it (`update.ts`'s own loop). */
  const isNightlyRunning = () => nightly !== null;

  return {
    isNightlyRunning,
    helperPids: () =>
      Object.fromEntries(
        [...children].map(([name, child]) => [name, child.pid])
      ),
    latestAnswer: () => answer,
    menu,
    minute,
    nightly: nightlyNow,
    reconcile,
    stop,
  };
}

/** What Quit does, in its order (`quitOf`): the computer's parts, a test's fakes. */
export interface QuitSteps {
  exit: () => void;
  /** The tray gone from his screen (and the minute stopped). */
  hideTray: () => void;
  /** The page closed and its address removed: what tells a second start this supervisor runs (`isAnotherSupervisorRunning`). */
  release: () => void;
  restartUnchanged?: () => void;
  /** Every child stopped, a running nightly let end (`supervisorOf`'s `stop`). */
  stopChildren: () => Promise<void>;
}

/**
 * Quit, once however often asked: the tray goes at once, then the children stop. An update's `handoff` runs only when
 * stopping the children succeeded, while the page still holds the single-instance guard; only immediately before exit
 * is the page released, so no second supervisor starts beside a running nightly or a pending update hand-off.
 */
export function quitOf(steps: QuitSteps) {
  let isQuitting = false;
  return (handoff?: () => Promise<void>) => {
    if (isQuitting) {
      return;
    }
    isQuitting = true;
    steps.hideTray();
    let stopped = false;
    steps
      .stopChildren()
      .then(() => {
        stopped = true;
      }, failedAt("quit"))
      .then(async () => {
        let refused = false;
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
            steps.restartUnchanged?.();
          }
        } finally {
          steps.exit();
        }
      });
  };
}

/** Whether another supervisor runs: its page answers (`setup.url`, read without the key). No file, a refused connection
 * or no answer in a second means none does, and this start takes over (a pid outlives its process and gets reused). */
export async function isAnotherSupervisorRunning(
  file = SETUP_PAGE_FILE,
  reachPage: (url: string) => Promise<unknown> = (url) =>
    fetch(url, { signal: AbortSignal.timeout(1000) })
): Promise<boolean> {
  try {
    // The page's address without its key fragment: the key is for the browser, never for this check.
    const url = new URL(readFileSync(file, "utf-8").trim());
    url.hash = "";
    await reachPage(url.href);
    return true;
  } catch {
    return false;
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

/** Pairing and agent accounts have their own pages, even before setup finishes; Set up Life resumes setup. */
export function trayStepOf(click: Exclude<TrayClick, "quit">) {
  return {
    "agent-accounts": "agents",
    "pair-an-app": "pair",
    "set-up-life": undefined,
  }[click];
}

/** How often the Windows supervisor checks `computer-handoffs.json` for newly queued steps so ack latency stays under ~2s. */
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

/** Routes one line emitted by `tray.ps1` (menu click, handoff ack/click/dismiss, or update prompt action). Pure dispatch. */
export function dispatchTrayLine(
  line: string,
  handlers: {
    onClick: (click: TrayClick) => void;
    onHandoffAck: (ids: string[]) => void;
    onHandoffClick: (id: string) => void;
    onHandoffDismiss: (id: string) => void;
    onUpdateAction: (action: TrayUpdateAction) => void;
  }
): void {
  const click = clickOf(line);
  if (click) {
    handlers.onClick(click);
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

/** The tray's clicks and handoff acknowledgements, one JSON line each on its stdout. */
async function readClicks(
  stream: ReadableStream<Uint8Array>,
  handlers: Parameters<typeof dispatchTrayLine>[1]
) {
  await onLines(stream, (line) => dispatchTrayLine(line, handlers));
}

/** The supervisor itself: `life.exe` with no command, until he quits it from the tray. Windows only. */
export async function superviseCommand(): Promise<number> {
  if (!WINDOWS) {
    console.error(
      "supervise is the Windows supervisor's: Life.app is the Mac's"
    );
    return 2;
  }
  // The page decides: a running supervisor's answers, so this start only shows it and leaves.
  if (await isAnotherSupervisorRunning()) {
    try {
      // Awaited: this process leaves now, and the browser would never be told.
      await openInBrowser(readFileSync(SETUP_PAGE_FILE, "utf-8").trim());
    } catch {
      // The page answered, so there is one to open; a browser that would not start shows nothing.
    }
    return 0;
  }
  // Never before the check above: a second start would overwrite the files the running tray reads.
  writeTrayFiles();
  mkdirSync(LOGS, { recursive: true });
  reporter = createSetupReporter();
  reached("started");
  let reconcileOnMutate = () => undefined;
  // Setup's page, on a port of the system's choosing, its key in the address's fragment.
  publishLinkFailure(undefined);
  const whatsapp = whatsappLive(enableWhatsapp);
  const page = serveSetup(
    runHelper,
    () => reconcileOnMutate(),
    reporter,
    whatsapp
  );
  writeFileSync(SETUP_PAGE_FILE, page.url);
  reached("page_served");

  const supervisor = supervisorOf({
    app: () => Promise.resolve(appAnswer()),
    applyOpenAtLogin: (on) => {
      const result = on ? writeRunKey() : removeRunKey();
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
      const voice = await readVoiceServerFingerprint();
      const model = readSpeechModel();
      return {
        ...(voice !== undefined && { "voice run server": voice }),
        ...(model && { "voice run identity": model }),
      };
    },
    menu: async () =>
      trayMenuOf(await integrationsNow(), readComputerHandoffs()),
    start: (name, args) => {
      const child = startChild(
        name,
        args,
        name === "archive" ? whatsapp : undefined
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
    stop: stopChild,
    wait: (ms) => Bun.sleep(ms),
  });
  reconcileOnMutate = () => {
    supervisor.reconcile().catch(failedAt("reconcile"));
  };

  const tray = Bun.spawn(
    [
      "powershell.exe",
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
      // What its "Copy diagnostics…" zips, and where it logs its own state (`tray.log`).
      "-Logs",
      LOGS,
      "-CheckLog",
      join(speechPaths().home, "check.log"),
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
  let lastMenu: TrayMenu = { broken: false, rows: [] };
  let trayOpen = true;
  let readUpdate: () => TrayUpdate | undefined = () => undefined;
  const tell = (menu: TrayMenu) => {
    // The minute that starts an update can finish after Quit closes the pipe. EPIPE would kill Velopack's wait target.
    if (!trayOpen) {
      return;
    }
    const base: TrayMenu = { broken: menu.broken, rows: menu.rows };
    lastMenu = base;
    const update = readUpdate();
    const message: TrayMenu = update === undefined ? base : { ...base, update };
    tray.stdin.write(`${trayMessageOf(message)}\n`);
  };

  let updateTimer: Timer | undefined;
  let timer: Timer | undefined;
  let handoffTimer: Timer | undefined;
  const quit = quitOf({
    exit: () => process.exit(0),
    hideTray: () => {
      clearInterval(timer);
      clearInterval(handoffTimer);
      clearInterval(updateTimer);
      trayOpen = false;
      tray.kill();
    },
    release: () => {
      page.close();
      rmSync(SETUP_PAGE_FILE, { force: true });
    },
    restartUnchanged: () => {
      if (outcome()?.phase !== "failed") {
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
    },
    stopChildren: () => supervisor.stop(),
  });

  // Velopack's update: checked at start and every six hours; prompts via the tray and only downloads/applies after
  // acceptance for that version, at the first idle minute (setup done, no nightly running).
  const updates = updateLoopOf({
    isIdle: () =>
      supervisor.latestAnswer().started && !supervisor.isNightlyRunning(),
    onChange: () => {
      tell(lastMenu);
      updates.heartbeat();
    },
    onError: (error) => {
      log("run.error", { ...errorOf(error), step: "windows-update" });
    },
    quit,
  });
  readUpdate = () => {
    const update = updates.trayUpdate();
    return update && updates.deferred() === true
      ? { ...update, deferred: true }
      : update;
  };
  updates.heartbeat();
  updateTimer = setInterval(() => {
    updates.heartbeat();
    try {
      publishLinkFailure(whatsapp.failure());
    } catch {
      // Settings may be unavailable. A failed health observation must not interrupt supervision.
    }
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

  const refreshTrayMenu = () => {
    supervisor.menu().then(tell).catch(failedAt("menu_read"));
  };

  const handoffWrites = trayHandoffWritesOf(refreshTrayMenu);
  const clicking = readClicks(tray.stdout, {
    onClick: (click) => {
      if (click === "quit") {
        // Never sleep's guard stops with Life: Life's own hold goes once its children have stopped (never refused; a
        // stop that fails skips it, and the next start matches never sleep at once).
        quit(() => liftNeverSleep().then(() => undefined, failedAt("quit")));
      } else {
        page.open(trayStepOf(click));
      }
    },
    onHandoffAck: (ids) => handoffWrites.ack(ids),
    onHandoffClick: (id) => {
      handleWindowsHandoffClick(id, {
        openPage: (step) => page.open(step),
      });
    },
    onHandoffDismiss: (id) => handoffWrites.dismiss(id),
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

  // The menu's own items (Set up, Pair, Quit) before the first reconcile, which may take a while: never an empty tray.
  tell(lastMenu);
  // Setup's page by itself while Life isn't set up or no phone is paired, as the Mac's window opens.
  // A first read that failed leaves Life running and opens no page: the next minute reconciles again.
  const first = await supervisor.reconcile().catch((error: unknown) => {
    failedAt("first_reconcile")(error);
  });
  if (first !== undefined) {
    reached("first_reconcile");
  }
  if (first === undefined) {
    // Nothing known yet: no page opens on a guess.
  } else if (
    first.started &&
    settings().voice?.transcriber === "local" &&
    speechToRecheck() !== undefined
  ) {
    page.open("langs");
  } else if (!(first.started && first.phonePaired)) {
    page.open(first.started ? "pair" : undefined);
  }
  let lastHandoffsVersion = computerHandoffsVersionOf(readComputerHandoffs());
  // The menu reads the integrations, some over the network: one that never answers keeps the tray's last menu.
  const menuNow = () =>
    answerWithin(supervisor.menu(), MENU_READ_MS, () => {
      failedAt("menu_timeout")(new Error("tray menu read timed out"));
      return lastMenu;
    });
  tell(await menuNow().catch(() => lastMenu));
  reached("menu_told");
  supervisor.nightly();
  void updates.look();
  handoffTimer = setInterval(() => {
    handoffWrites.flush();
    const version = computerHandoffsVersionOf(readComputerHandoffs());
    if (version !== lastHandoffsVersion) {
      lastHandoffsVersion = version;
      refreshTrayMenu();
    }
  }, HANDOFF_POLL_MS);
  timer = setInterval(() => {
    // A minute that failed changes nothing: the next one reconciles again, and the tray keeps its last rows.
    supervisor
      .minute()
      .then(() => {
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
