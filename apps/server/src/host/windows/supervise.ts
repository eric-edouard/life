import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { HOUR, MIN } from "../../core/clock";
import { APP_MACHINE_DIR, LOGS, WINDOWS } from "../../core/platform";
import { rereadSettings, settings } from "../../core/settings";
import { appAnswer } from "../app-answer";
import { integrationsNow } from "../integrations";
import { NIGHTLY_EVERY_MINUTES, RESTART_AFTER_SECONDS } from "../supervised";
import { writeRunKey } from "./launch-at-login";
import {
  helperArgsOf,
  onLines,
  openInBrowser,
  type SetupServer,
  serveSetup,
} from "./setup-server";
import {
  clickOf,
  type TrayClick,
  type TrayMenu,
  trayMenuOf,
  trayMessageOf,
} from "./tray";
import trayIcon from "./tray.ico" with { type: "file" };
import trayScript from "./tray.ps1" with { type: "file" };
import trayBrokenIcon from "./tray-broken.ico" with { type: "file" };
import {
  applyUpdate,
  checkForUpdate,
  downloadUpdate,
  readFeed,
  updateFeed,
  velopackRoot,
} from "./update";

// The Windows supervisor: `life.exe` with no command. It keeps the helper commands `life app` names running as its own
// children (its Mac twin is Life.app's Supervisor.swift), runs the nightly on its interval, and shows the tray
// (`tray.ps1`: the Mac's menu bar here). Windows-only: nothing but the CLI entry imports this folder.

/** Where PowerShell reads its script and icons from: Life's own folder, beside the supervisor's other files, never the source tree. */
const TRAY_DIR = join(APP_MACHINE_DIR, "tray");

/** A child of the supervisor: the process it started, its tree stopped with it. */
export interface Child {
  exited: Promise<unknown>;
  pid: number;
}

/** `life app`'s answer as the supervisor needs it: what to keep running, and how often to run the nightly and restart a child. */
export interface SupervisorAnswer {
  nightlyEveryMinutes: number;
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

  /** The set of children as `life app` answers it now: what went is stopped, what came is started. */
  async function reconcile(): Promise<SupervisorAnswer> {
    answer = await machine.app();
    wanted = new Map(
      (answer.started ? answer.supervised : []).map((args) => [
        nameOf(args),
        args,
      ])
    );
    for (const [name, child] of children) {
      if (!wanted.has(name)) {
        children.delete(name);
        machine.stop(child);
      }
    }
    for (const [name, args] of wanted) {
      if (!children.has(name)) {
        keep(name, args);
      }
    }
    return answer;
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
    // Setup's `init` runs in its own process: read the settings it changed, not this process's first read.
    rereadSettings();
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

  /** The supervisor quits: every child of its own goes with it. */
  function stop() {
    for (const child of children.values()) {
      machine.stop(child);
    }
    children.clear();
    wanted = new Map();
    if (nightly) {
      machine.stop(nightly);
      nightly = null;
    }
    answer = { ...answer, started: false, supervised: [] };
  }

  /** Whether a nightly still runs: an update waits for it (`supervise.ts`'s own loop). */
  const nightlyRunning = () => nightly !== null;

  return {
    latestAnswer: () => answer,
    menu,
    minute,
    nightly: nightlyNow,
    nightlyRunning,
    reconcile,
    stop,
  };
}

/** Whether another supervisor runs: its page answers (`setup.url`, read without the key). No file, a refused connection
 * or no answer in a second means none does, and this start takes over (a pid outlives its process and gets reused). */
export async function anotherSupervisorRunning(
  file = PAGE_FILE,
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

/** How often the supervisor looks for a Velopack update: six hours. */
const UPDATE_MINUTES = (6 * HOUR) / MIN;

/**
 * The update loop: at start and every six hours, the newest release's Full package, downloaded and checked, then applied
 * at the first minute an update may land (`idle`: no nightly runs, and setup is done), the supervisor stopping (`quit`)
 * for `Update.exe` to start the new exe. Only where Velopack installed Life and `updateChecks` is on; a look that failed
 * changes nothing and the next one tries again.
 */
function startUpdateLoop({
  idle,
  quit,
}: {
  idle: () => boolean;
  quit: () => void;
}) {
  let pending: string | undefined;
  let minutes = 0;
  const look = async () => {
    try {
      const root = velopackRoot();
      const source = updateFeed();
      if (pending || !(root && source) || settings().updateChecks === false) {
        return;
      }
      const current = process.env.LIFE_VERSION ?? "0.1.0";
      const asset = checkForUpdate(current, await readFeed(source));
      if (asset) {
        pending = await downloadUpdate(asset, source, join(root, "packages"));
      }
    } catch {
      // No feed, no network, or a package that is not the one the feed names: nothing is installed.
    }
  };
  /** The supervisor's minute: the six-hourly look, and the pending package applied once an update may land. */
  const tick = () => {
    minutes += 1;
    if (minutes % UPDATE_MINUTES === 0) {
      look();
    }
    const root = pending && velopackRoot();
    if (!(pending && root && idle())) {
      return;
    }
    const file = pending;
    pending = undefined;
    applyUpdate(file, root);
    quit();
  };
  return { look, tick };
}
/** Starts a child of this supervisor with `args`, its output appended to its own log. */
function startChild(name: string, args: string[]): Child {
  mkdirSync(LOGS, { recursive: true });
  const log = openSync(
    join(LOGS, `life-${name.replaceAll(" ", "-")}.log`),
    "a"
  );
  const child = Bun.spawn(helperArgsOf(args), {
    env: process.env,
    stderr: log,
    stdin: "ignore",
    stdout: log,
    windowsHide: true,
  });
  // `Bun.spawn` keeps its own copy of the descriptor: this one would stay open, one per restart.
  closeSync(log);
  return { exited: child.exited, pid: child.pid };
}

/** Ends a child and everything it started, in one go. */
function stopChild(child: Child) {
  Bun.spawnSync(["taskkill", "/PID", String(child.pid), "/T", "/F"], {
    windowsHide: true,
  });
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

/** Where the page answered last: a second start opens the running supervisor's page, on its own port. */
const PAGE_FILE = join(APP_MACHINE_DIR, "setup.url");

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
  if (await anotherSupervisorRunning()) {
    try {
      // Awaited: this process leaves now, and the browser would never be told.
      await openInBrowser(readFileSync(PAGE_FILE, "utf8").trim());
    } catch {
      // The page answered, so there is one to open; a browser that would not start shows nothing.
    }
    return 0;
  }
  // Never before the check above: a second start would overwrite the files the running tray reads.
  writeTrayFiles();
  mkdirSync(APP_MACHINE_DIR, { recursive: true });
  // Life starts at login: its own path, rewritten every start (an update moves it).
  writeRunKey();
  // Setup's page, on a port of the system's choosing, its key in the address's fragment.
  page = serveSetup();
  writeFileSync(PAGE_FILE, page.url);

  const supervisor = supervisorOf({
    app: () => Promise.resolve(appAnswer()),
    menu: async () => trayMenuOf(await integrationsNow()),
    start: startChild,
    stop: stopChild,
    wait: (ms) => Bun.sleep(ms),
  });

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
  const tell = (menu: TrayMenu) => tray.stdin.write(`${trayMessageOf(menu)}\n`);

  let timer: Timer | undefined;
  const quit = () => {
    clearInterval(timer);
    supervisor.stop();
    page?.close();
    tray.kill();
    rmSync(PAGE_FILE, { force: true });
    process.exit(0);
  };

  const clicking = readClicks(tray.stdout, (click) => {
    if (click === "quit") {
      quit();
    } else {
      // The phone step only once Life is started: before it, the page's own step is the right one.
      openSetup(supervisor.latestAnswer().started ? "phone" : undefined);
    }
  });

  // Setup's page by itself while Life isn't set up or no phone is paired, as the Mac's window opens.
  // Setup's `init` runs in its own process: read the settings it changed, not this process's first read.
  rereadSettings();
  const first = await supervisor.reconcile();
  if (!(first.started && first.phonePaired)) {
    openSetup(first.started ? "phone" : undefined);
  }
  tell(await supervisor.menu());
  supervisor.nightly();
  // Velopack's update: at start and every six hours, applied at the first minute no nightly runs and setup is done.
  const updates = startUpdateLoop({
    idle: () => {
      const now = supervisor.latestAnswer();
      return now.started && now.phonePaired && !supervisor.nightlyRunning();
    },
    quit,
  });
  updates.look();
  timer = setInterval(() => {
    // A minute that failed changes nothing: the next one reconciles again, and the tray keeps its last rows.
    supervisor
      .minute()
      .then(() => supervisor.menu())
      .then(tell)
      .catch(() => undefined);
    updates.tick();
  }, MIN);

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, quit);
  }
  await clicking;
  // Until he quits: the tray's click or a signal ends it (`quit`).
  return await new Promise<number>(() => undefined);
}
