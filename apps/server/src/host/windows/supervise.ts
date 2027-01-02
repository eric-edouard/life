import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { clock, MIN, realTime, SECOND } from "../../core/clock";
import { held, releasePath, waitToTake } from "../../core/lock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import {
  APP_MACHINE_DIR,
  LOGS,
  SETUP_PAGE_FILE,
  WINDOWS,
} from "../../core/platform";
import { settings } from "../../core/settings";
import { WINDOWS_POWERSHELL } from "../../core/windows-powershell";
import {
  computerHandoffsVersionOf,
  readComputerHandoffs,
} from "../../memory/asks/computer-handoff";
import { readStorageEncryptionEligibility } from "../health/storage-encryption-gate";
import { integrationsNow } from "../integrations/integrations";
import { runningImport } from "../integrations/unfinished-imports";
import { readRestartAsked } from "../platform/bridge-restart";
import {
  onLines,
  runHelper,
  startChild,
  stopChild,
} from "../platform/children";
import { supervisorJob } from "../platform/job-object";
import { liftNeverSleep } from "../platform/never-sleep";
import { letGoOfScreenOnWindows } from "../platform/screen-windows";
import {
  isRootAlreadyEncrypted,
  storageEncryptionEligibilityOf,
} from "../platform/storage-encryption-windows";
import { readEmbedderModelStatus } from "../processes/embedder-model";
import { readVoiceFingerprint } from "../processes/voice";
import { reconcileVoiceSwitches } from "../processes/voice-switches";
import { isSetUp } from "../setup/init";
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
import {
  activateExistingSupervisor,
  dispatchTrayLine,
  handleWindowsHandoffClick,
  lifeUrlOf,
  openLifeWindow,
  readStartupSetupState,
  shouldRunStoragePassAtStart,
  startupSetupOpenerOf,
  trayHandoffWritesOf,
  trayStepOf,
  trayWriterOf,
  withEncryptingRow,
} from "./supervise-startup";
import { answerWithin, MENU_READ_MS, supervisorOf } from "./supervisor-loop";
import type { TrayFailure, TrayMenu, TrayUpdate } from "./tray";
import { trayMenuOf, trayMessageOf, withFailures } from "./tray";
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

export {
  activateExistingSupervisor,
  dispatchTrayLine,
  handleWindowsHandoffClick,
  lifeUrlOf,
  openLifeWindow,
  readStartupSetupState,
  shouldRunStoragePassAtStart,
  startupPageOf,
  startupSetupOpenerOf,
  trayHandoffWritesOf,
  trayStepOf,
  trayWriterOf,
  withEncryptingRow,
} from "./supervise-startup";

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

/** How often the Windows supervisor checks for newly queued steps (`computer-handoffs.json`) and a bridges' restart asked. */
const HANDOFF_POLL_MS = 2 * SECOND;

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

/** The supervisor itself: `life.exe` with no command, until he quits it from the tray. Windows only. */
export async function superviseCommand(): Promise<number> {
  if (!WINDOWS) {
    process.stderr.write(
      "supervise is the Windows supervisor's: Life.app is the Mac's\n"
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
  return await new Promise<number>(() => {
    // Waits until `quit` exits the process.
  });
}
