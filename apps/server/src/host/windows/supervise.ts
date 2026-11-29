import {
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { HOUR, MIN } from "../../core/clock";
import { APP_MACHINE_DIR, LOGS, WINDOWS } from "../../core/platform";
import { rotateProcessLogs } from "../../core/service";
import { rereadSettings, settings } from "../../core/settings";
import { appAnswer } from "../app-answer";
import { integrationsNow } from "../integrations";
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

// The Windows host: `life.exe` with no command. It keeps the helper commands `life app` names running as its own
// children (its Mac twin is Life.app's Supervisor.swift), runs the nightly on its interval, and shows the tray
// (`tray.ps1`: the Mac's menu bar here). Windows-only: nothing but the CLI entry imports this folder.

/** How often the host re-reads the answer, runs a due nightly and redraws the tray: a minute. */
const MINUTE = MIN;

/** Where PowerShell reads its script and icons from: Life's own folder, beside the host's other files, never the source tree. */
const TRAY_DIR = join(APP_MACHINE_DIR, "tray");
/** The host's own pid: a second start finds it and leaves. */
const PID_FILE = join(APP_MACHINE_DIR, "life.pid");

/** A child of the host: the process it started, its tree stopped with it. */
export interface Child {
  exited: Promise<unknown>;
  pid: number;
}

/** `life app`'s answer as the host needs it: what to keep running, and how often to run the nightly and restart a child. */
export interface HostAnswer {
  nightlyEveryMinutes: number;
  /** No phone paired yet: setup's page opens by itself, as the Mac's window does. */
  phonePaired: boolean;
  restartAfterSeconds: number;
  /** Setup done: before it, no child runs at all (only the setup page and the tray). */
  started: boolean;
  supervised: string[][];
}

/** What the host does to this computer, and what it starts: a test gives its own, with its own clock. */
export interface HostMachine {
  /** `life app`'s answer, read in process (`appAnswer`). */
  app: () => Promise<HostAnswer>;
  /** The tray's menu: the integrations now (`trayMenuOf`). */
  menu: () => Promise<TrayMenu>;
  /** Starts `args` as the child `name`, as a child of this same program. */
  start: (name: string, args: string[]) => Child;
  /** Ends a child with everything it started. */
  stop: (child: Child) => void;
  /** Resolves after `ms`: the wall clock, or a test's own. */
  wait: (ms: number) => Promise<void>;
}

/** The host's decisions, apart from the machine: what to keep running when, and what the tray shows. */
export function supervisorOf(machine: HostMachine) {
  const children = new Map<string, Child>();
  let wanted = new Map<string, string[]>();
  let answer: HostAnswer = {
    nightlyEveryMinutes: 30,
    phonePaired: false,
    restartAfterSeconds: 5,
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
  async function reconcile(): Promise<HostAnswer> {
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

  /** The host's minute: the set again, the nightly on its interval, and the tray's rows. */
  async function minute(): Promise<HostAnswer> {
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

  /** The host quits: every child of its own goes with it. */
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
    menu,
    minute,
    nightly: nightlyNow,
    nightlyRunning,
    reconcile,
    stop,
  };
}

/** Whether `pid` is a live process: a signal 0 asks, and a refusal that is not "no such process" still means one. */
function isAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Whether another host is already running: its pid file names a live process. A dead one's is taken over. */
export function anotherHostRunning(file = PID_FILE, alive = isAlive): boolean {
  try {
    const pid = Number.parseInt(readFileSync(file, "utf8"), 10);
    return pid > 0 && pid !== process.pid && alive(pid);
  } catch {
    return false;
  }
}

/** How often the host looks for a Velopack update: six hours. */
const UPDATE_MINUTES = (6 * HOUR) / MINUTE;

/**
 * The update loop: at start and every six hours, the newest release's Full package, downloaded and checked, then applied
 * at the first minute no nightly runs (`idle`), the host stopping (`quit`) for `Update.exe` to start the new exe. Only
 * where Velopack installed Life and `updateChecks` is on; a look that failed changes nothing and the next one tries again.
 */
function updatesOf({ idle, quit }: { idle: () => boolean; quit: () => void }) {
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
  /** The host's minute: the six-hourly look, and the pending package applied once no nightly runs. */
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
/** Starts a child of this host with `args`, its output appended to its own log. */
function childOf(name: string, args: string[]): Child {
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
function writeTrayFiles(dir = TRAY_DIR) {
  mkdirSync(dir, { recursive: true });
  for (const [name, source] of [
    ["tray.ps1", trayScript],
    ["tray.ico", trayIcon],
    ["tray-broken.ico", trayBrokenIcon],
  ] as const) {
    writeFileSync(join(dir, name), readFileSync(source));
  }
  return dir;
}

/** The page this host serves: setup's window, until it is quit (`serveSetup`). */
let page: SetupServer | undefined;

/** Where the page answered last: a second start opens the first host's page, on its own port. */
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

/** The host itself: `life.exe` with no command, until he quits it from the tray. Windows only. */
export async function superviseCommand(): Promise<number> {
  if (!WINDOWS) {
    console.error("supervise is the Windows host's: Life.app is the Mac's");
    return 2;
  }
  const trayDir = writeTrayFiles();
  // Its pid file: a second start shows setup and leaves, whatever the first one is doing.
  if (anotherHostRunning()) {
    try {
      // Awaited: this process leaves now, and the browser would never be told.
      await openInBrowser(readFileSync(PAGE_FILE, "utf8").trim());
    } catch {
      // The first host hasn't served a page yet: nothing to show.
    }
    return 0;
  }
  mkdirSync(APP_MACHINE_DIR, { recursive: true });
  // The logs' own folder, before the minute that rotates it: no log yet is no folder (a test's, his first minute).
  mkdirSync(LOGS, { recursive: true });
  writeFileSync(PID_FILE, String(process.pid));
  // Life starts at login: its own path, rewritten every start (an update moves it).
  writeRunKey();
  // Setup's page, on a port of the system's choosing, its key in the address's fragment.
  page = serveSetup();
  writeFileSync(PAGE_FILE, page.url);

  const host = supervisorOf({
    app: () => Promise.resolve(appAnswer()),
    menu: async () => trayMenuOf(await integrationsNow()),
    start: childOf,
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
      join(trayDir, "tray.ps1"),
      "-Icon",
      join(trayDir, "tray.ico"),
      "-BrokenIcon",
      join(trayDir, "tray-broken.ico"),
    ],
    { stderr: "ignore", stdin: "pipe", stdout: "pipe", windowsHide: true }
  );
  const tell = (menu: TrayMenu) => tray.stdin.write(`${trayMessageOf(menu)}\n`);

  let timer: Timer | undefined;
  const quit = () => {
    clearInterval(timer);
    host.stop();
    page?.close();
    tray.kill();
    rmSync(PID_FILE, { force: true });
    rmSync(PAGE_FILE, { force: true });
    process.exit(0);
  };

  const clicking = readClicks(tray.stdout, (click) => {
    if (click === "quit") {
      quit();
    } else {
      openSetup(click === "open-phone" ? "phone" : undefined);
    }
  });

  // Setup's page by itself while Life isn't set up or no phone is paired, as the Mac's window opens.
  // Setup's `init` runs in its own process: read the settings it changed, not this process's first read.
  rereadSettings();
  const first = await host.reconcile();
  if (!(first.started && first.phonePaired)) {
    openSetup(first.started ? "phone" : undefined);
  }
  tell(await host.menu());
  host.nightly();
  // Velopack's update: at start and every six hours, applied at the first minute no nightly runs.
  const updates = updatesOf({ idle: () => !host.nightlyRunning(), quit });
  updates.look();
  timer = setInterval(() => {
    // A minute that failed changes nothing: the next one reconciles again, and the tray keeps its last rows.
    host
      .minute()
      .then(() => host.menu())
      .then(tell)
      .catch(() => undefined);
    // His process logs, by the own Life alone, the same one rule the Mac's watcher applies.
    rotateProcessLogs(LOGS);
    updates.tick();
  }, MINUTE);

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, quit);
  }
  await clicking;
  // Until he quits: the tray's click or a signal ends it (`quit`).
  return await new Promise<number>(() => undefined);
}
