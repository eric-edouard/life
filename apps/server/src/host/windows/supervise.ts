import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MIN } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { APP_MACHINE_DIR, SETUP_PAGE_FILE, WINDOWS } from "../../core/platform";
import { integrationsNow } from "../integrations/integrations";
import {
  NIGHTLY_EVERY_MINUTES,
  RESTART_AFTER_SECONDS,
} from "../processes/supervised";
import { readVoiceServerFingerprint } from "../processes/voice";
import { appAnswer } from "../status/app-answer";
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
import type { SetupServer } from "./setup-server";
import { serveSetup } from "./setup-server";
import type { TrayClick, TrayMenu } from "./tray";
import { clickOf, trayMenuOf, trayMessageOf } from "./tray";
import trayIcon from "./tray.ico" with { type: "file" };
import trayScript from "./tray.ps1" with { type: "file" };
import trayBrokenIcon from "./tray-broken.ico" with { type: "file" };
import { updateLoopOf } from "./update";

// The Windows supervisor: `life.exe` with no command. It keeps the helper commands `life app` names running as its own
// children (its Mac twin is Life.app's Supervisor.swift), runs the nightly on its interval, and shows the tray
// (`tray.ps1`: the Mac's menu bar here). Windows-only: nothing but the CLI entry imports this folder.

const reportSupervisorError = (error: unknown): void => {
  log("run.error", { ...errorOf(error), step: "supervisor" });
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
  applyOpenAtLogin?: (on: boolean) => void;
  /** Effective launch fingerprints by child name (e.g. `"voice run server"`): a change restarts that child. */
  fingerprints?: () => Promise<Partial<Record<string, string>>>;
  /** The tray's menu: the integrations now (`trayMenuOf`). */
  menu: () => Promise<TrayMenu>;
  /** Starts `args` as the child `name`, as a child of this same program. */
  start: (name: string, args: string[]) => Child;
  /** Ends a child with everything it started. */
  stop: (child: Child) => void;
  /** Resolves after `ms`: the wall clock, or a test's own. */
  wait: (ms: number) => Promise<void>;
}

/** The supervisor's decisions, apart from the machine: what to keep running when, and what the tray shows. */
export function supervisorOf(machine: SupervisorMachine) {
  const children = new Map<string, Child>();
  const childFingerprints = new Map<string, string | undefined>();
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
    machine.applyOpenAtLogin?.(on);
    appliedLogin = on;
  };
  const nameOf = (args: string[]) => args.join(" ");

  /** Starts `args` as `name`, and again `restartAfterSeconds` after it stops, while it is still wanted. */
  function keep(name: string, args: string[]) {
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
      await machine.wait(answer.restartAfterSeconds * 1000);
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
      ...((await machine.fingerprints?.()) ?? {}),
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
    for (const [name, child] of children) {
      if (!wanted.has(name) || isRelaunchDue(name, nextFingerprints[name])) {
        children.delete(name);
        childFingerprints.delete(name);
        machine.stop(child);
      }
    }
    for (const [name, args] of wanted) {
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
    if (!answer.started || nightly) {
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
    for (const child of children.values()) {
      machine.stop(child);
    }
    children.clear();
    childFingerprints.clear();
    wanted = new Map();
    answer = { ...answer, started: false, supervised: [] };
    const running = nightly;
    if (!running) {
      return;
    }
    const hasEnded = await Promise.race([
      running.exited.then(() => true),
      machine.wait(QUIT_WAITS_FOR_NIGHTLY_MS).then(() => false),
    ]);
    if (!hasEnded) {
      machine.stop(running);
    }
    nightly = null;
  }

  /** Whether a nightly still runs: an update waits for it (`update.ts`'s own loop). */
  const isNightlyRunning = () => nightly !== null;

  return {
    isNightlyRunning,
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
  /** Every child stopped, a running nightly let end (`supervisorOf`'s `stop`). */
  stopChildren: () => Promise<void>;
}

/**
 * Quit, once however often asked: the tray goes at once, then the children stop, and only once none runs is the page
 * released: a start while a nightly ends finds this supervisor still running and only opens its page, never a second
 * supervisor beside the nightly.
 */
export function quitOf(steps: QuitSteps) {
  let isQuitting = false;
  return () => {
    if (isQuitting) {
      return;
    }
    isQuitting = true;
    steps.hideTray();
    steps
      .stopChildren()
      .catch(reportSupervisorError)
      .then(() => {
        steps.release();
        steps.exit();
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
    const url = new URL(readFileSync(file, "utf8").trim());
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

/** The page this supervisor serves: setup's window, until it is quit (`serveSetup`). */
let page: SetupServer | undefined;

/** Shows setup's page at `step` in his browser; which step it lands on is the page's own business when none is asked. */
function openSetup(step?: string) {
  page?.open(step);
}

/** The tray's clicks, one JSON line each on its stdout, handed to `onClick`. */
async function readClicks(
  stream: ReadableStream<Uint8Array>,
  onClick: (click: TrayClick) => void
) {
  await onLines(stream, (line) => {
    const click = clickOf(line);
    if (click) {
      onClick(click);
    }
  });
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
      await openInBrowser(readFileSync(SETUP_PAGE_FILE, "utf8").trim());
    } catch {
      // The page answered, so there is one to open; a browser that would not start shows nothing.
    }
    return 0;
  }
  // Never before the check above: a second start would overwrite the files the running tray reads.
  writeTrayFiles();
  mkdirSync(APP_MACHINE_DIR, { recursive: true });
  let reconcileOnMutate = () => undefined;
  // Setup's page, on a port of the system's choosing, its key in the address's fragment.
  page = serveSetup(runHelper, () => reconcileOnMutate());
  writeFileSync(SETUP_PAGE_FILE, page.url);

  const supervisor = supervisorOf({
    app: () => Promise.resolve(appAnswer()),
    applyOpenAtLogin: (on) => {
      if (on) {
        writeRunKey();
      } else {
        removeRunKey();
      }
    },
    fingerprints: async () => {
      const voice = await readVoiceServerFingerprint();
      return voice ? { "voice run server": voice } : {};
    },
    menu: async () => trayMenuOf(await integrationsNow()),
    start: startChild,
    stop: stopChild,
    wait: (ms) => Bun.sleep(ms),
  });
  reconcileOnMutate = () => {
    supervisor.reconcile().catch(reportSupervisorError);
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
    ],
    { stderr: "ignore", stdin: "pipe", stdout: "pipe", windowsHide: true }
  );
  // In the job like the children: a supervisor that crashed leaves no tray icon behind. The one process a refusal
  // leaves running (never `containOrEnd`): ended, Life would have no Quit, and a tray outside the job only leaves a dead
  // icon after a crash, never a second set of children.
  supervisorJob.add(tray.pid);
  const tell = (menu: TrayMenu) => tray.stdin.write(`${trayMessageOf(menu)}\n`);

  let timer: Timer | undefined;
  const quit = quitOf({
    exit: () => process.exit(0),
    hideTray: () => {
      clearInterval(timer);
      tray.kill();
    },
    release: () => {
      page?.close();
      rmSync(SETUP_PAGE_FILE, { force: true });
    },
    stopChildren: () => supervisor.stop(),
  });

  const clicking = readClicks(tray.stdout, (click) => {
    if (click === "quit") {
      quit();
    } else {
      // The phone step only once Life is started: before it, the page's own step is the right one.
      openSetup(supervisor.latestAnswer().started ? "phone" : undefined);
    }
  });

  // Setup's page by itself while Life isn't set up or no phone is paired, as the Mac's window opens.
  const first = await supervisor.reconcile();
  if (!(first.started && first.phonePaired)) {
    openSetup(first.started ? "phone" : undefined);
  }
  tell(await supervisor.menu());
  supervisor.nightly();
  // Velopack's update: at start and every six hours, applied at the first minute setup is done and no nightly runs (an
  // update may fix a setup that never got to pairing).
  const updates = updateLoopOf({
    isIdle: () =>
      supervisor.latestAnswer().started && !supervisor.isNightlyRunning(),
    quit,
  });
  updates.look();
  timer = setInterval(() => {
    // A minute that failed changes nothing: the next one reconciles again, and the tray keeps its last rows.
    supervisor
      .minute()
      .then(() => supervisor.menu())
      .then(tell)
      .catch(reportSupervisorError);
    updates.tick();
  }, MIN);

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, quit);
  }
  await clicking;
  // Until he quits: the tray's click or a signal ends it (`quit`).
  return await new Promise<number>(() => undefined);
}
