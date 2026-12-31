import { MIN, SECOND } from "../../core/clock";
import { reportToDeveloper } from "../../core/developer-reporting";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { LIFE_STATE_DIR } from "../../core/paths";
import { isMoveInProgress } from "../backups/move-lease";
import { runningImport } from "../integrations/unfinished-imports";
import type { Child } from "../platform/children";
import {
  NIGHTLY_EVERY_MINUTES,
  RESTART_AFTER_SECONDS,
} from "../processes/supervised";
import { isLiveVoiceRunning } from "../status/live-voice-running";
import type { TrayFailure, TrayMenu } from "./tray";

/** How long Quit lets a running nightly end on its own before stopping it: it may be writing memory. */
export const QUIT_WAITS_FOR_NIGHTLY_MS = 30 * MIN;

/** `life app`'s answer as the supervisor needs it: what to keep running, and how often to run the nightly and restart a child. */
export interface SupervisorAnswer {
  diagnosticsSince?: number | null;
  backupKeyUnsaved?: boolean;
  gatewayFingerprint?: string;
  moveParked?: boolean;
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
  /** Optional storage preparation child (e.g. Windows EFS pass) run once before any child starts; stopped on Quit/Update, failures never block startup. */
  prepareStorage?: () => Child | undefined;
  /** Optional exclusive startup admission barrier run before any `app()` read or non-gateway worker launch. */
  admit?: () => Promise<void>;
  /** `life app`'s answer, read in process (`appAnswer`). */
  app: () => Promise<SupervisorAnswer>;
  applyOpenAtLogin?: (on: boolean) => boolean | void;
  /** Effective launch fingerprints by child name (e.g. `"voice run server"`): a change restarts that child. */
  fingerprints?: () => Promise<Partial<Record<string, string>>>;
  /** Whether a live move-preparing or move-restoring gate suppresses supervised helpers (defaults to `isMoveInProgress`). */
  isMoveSuppressed?: () => boolean;
  /** Lifts any button or key a view of the screen left down (`letGoOfScreenOnWindows`); never throws. */
  letGoOfScreen: () => void;
  /** The tray's menu: the integrations now (`trayMenuOf`). */
  menu: () => Promise<TrayMenu>;
  /** What `failures` answers may have changed: the tray's menu is told again. */
  onFailures?: () => void;
  /** Called when `prepareStorage` starts or finishes so the tray can show/clear its encrypting status row. */
  onStorageStateChange?: () => void;
  /** Now in ms, for how long a child ran: the wall clock, or a test's own. */
  now: () => number;
  /** Starts `args` as the child `name`, as a child of this same program; `fingerprint`: the launch it is started as. */
  start: (name: string, args: string[], fingerprint?: string) => Child;
  /** Ends a child with everything it started. */
  stop: (child: Child) => void;
  /** Resolves after `ms`: the wall clock, or a test's own. */
  wait: (ms: number) => Promise<void>;
}

/** The child that shows his screen on his phone: ended with it, `life-screen` lets go of nothing. */
const SCREEN_CHILD = "gateway";

/** The longest a crashed child waits to start again, as the Mac's `CommandBackoff`. */
const RESTART_MAX_SECONDS = 300;
/** Crashes in a row past which the tray says Life keeps stopping, as the Mac's `CommandBackoff`. */
export const CRASH_LOOP_THRESHOLD = 5;
/** How long a voice import waits for the stopped server to let go of the archive. */
const STOP_WAIT_MS = 10 * SECOND;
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
    timer = setTimeout(() => {
      resolve("late");
    }, ms);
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
  const backingOff = new Map<string, Child>();
  const startedAts = new Map<string, number>();
  /** Children kept stopped while a task needs what they hold (`whileStopped`). */
  const held = new Set<string>();
  /** All supervised children held stopped during a move prepare/restore (`whileAllStopped`). */
  let holdAll = false;
  /** Why Life's own state can't be read, in the Mac's words. */
  let appFailure: string | undefined;
  let toldAppFailure: string | undefined;
  let hasNightlyFailed = false;
  let wanted = new Map<string, string[]>();
  let answer: SupervisorAnswer = {
    nightlyEveryMinutes: NIGHTLY_EVERY_MINUTES,
    phonePaired: false,
    restartAfterSeconds: RESTART_AFTER_SECONDS,
    started: false,
    supervised: [],
  };
  let nightly: Child | null = null;
  let storageChild: Child | null = null;
  let minutes = 0;
  let queue: Promise<unknown> = Promise.resolve();
  /** Quit began: no read of `life app` starts anything again. */
  let isQuitting = false;
  let storagePrepared = false;
  let admitted = false;
  /** Startup admission or a read of `life app` is under way. */
  let isReconciling = false;
  /** An accepted update is downloading, waiting or installing: skip starting new nightly runs until it ends. */
  let isUpdateActive = false;
  let nightlyHeldForUpdate = false;
  let appliedLogin: boolean | undefined;

  // What a supervisor that crashed mid-drag left down.
  machine.letGoOfScreen();

  const applyLogin = (on: boolean) => {
    if (appliedLogin === on) {
      return;
    }
    if (machine.applyOpenAtLogin?.(on) !== false) {
      appliedLogin = on;
    }
  };
  const nameOf = (args: string[]) => args.join(" ");
  const stopNamed = (name: string, child: Child) => {
    try {
      machine.stop(child);
    } finally {
      if (name === SCREEN_CHILD) {
        machine.letGoOfScreen();
      }
    }
  };

  /** Starts `args` as `name`, and again after its backoff (`restartDelaySecondsOf`) when it stops, while it is still wanted. */
  function keep(name: string, args: string[]) {
    const startedAt = machine.now();
    const child = machine.start(name, args, childFingerprints.get(name));
    children.set(name, child);
    startedAts.set(name, startedAt);
    void child.exited.then(async () => {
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
      backingOff.set(name, child);
      machine.onFailures?.();
      await machine.wait(
        restartDelaySecondsOf(answer.restartAfterSeconds, count) * 1000
      );
      // Tried again by hand meanwhile (`retry`): a newer run owns the name.
      if (backingOff.get(name) !== child) {
        return;
      }
      backingOff.delete(name);
      if (wanted.has(name) && !children.has(name)) {
        keep(name, args);
      }
      machine.onFailures?.();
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
      ...(next.gatewayFingerprint !== undefined &&
      next.gatewayFingerprint.length > 0
        ? { gateway: next.gatewayFingerprint }
        : {}),
      ...(await machine.fingerprints?.()),
    };
  }

  /** `step`'s answer; when it fails, `reason` is what the tray says until a later reconcile succeeds. */
  async function failingAs<T>(
    reason: string,
    step: () => Promise<T>
  ): Promise<T> {
    try {
      return await step();
    } catch (error) {
      appFailure = reason;
      throw error;
    }
  }

  /** The set of children as `life app` answers it now: what went is stopped, what changed config is restarted, what came is started. */
  async function reconcileNow(): Promise<SupervisorAnswer> {
    if (isQuitting) {
      return answer;
    }
    isReconciling = true;
    try {
      return await readAndApply();
    } finally {
      isReconciling = false;
    }
  }

  async function runStoragePreparation(): Promise<void> {
    if (!machine.prepareStorage || storagePrepared) {
      return;
    }
    storagePrepared = true;
    let child: Child | undefined;
    try {
      child = machine.prepareStorage();
    } catch (error) {
      log("run.error", { ...errorOf(error), step: "supervisor.storage" });
      return;
    }
    if (!child) {
      return;
    }
    storageChild = child;
    machine.onStorageStateChange?.();
    try {
      await child.exited;
    } catch (error) {
      log("run.error", { ...errorOf(error), step: "supervisor.storage" });
    } finally {
      if (storageChild === child) {
        storageChild = null;
        machine.onStorageStateChange?.();
      }
    }
  }

  const hasQuit = () => isQuitting;

  async function readAndApply(): Promise<SupervisorAnswer> {
    await runStoragePreparation();
    if (hasQuit()) {
      return answer;
    }
    if (machine.admit && !admitted) {
      // Keep authenticated minimal gateway alive throughout preflight, migration, and diagnostic failure recovery.
      if (!wanted.has("gateway")) {
        wanted.set("gateway", ["gateway"]);
      }
      if (!children.has("gateway") && !backingOff.has("gateway")) {
        keep("gateway", ["gateway"]);
      }
      await failingAs("Life couldn’t start.", machine.admit);
      admitted = true;
    }
    const next = await failingAs("Life couldn’t read its status.", machine.app);
    appFailure = undefined;
    const nextFingerprints = await readSupervisorFingerprints(next);
    // A read that was under way when Quit began: what it answers is no longer wanted.
    if (isQuitting) {
      return answer;
    }
    applyLogin(next.openAtLogin !== false);
    if (answer.diagnosticsSince !== next.diagnosticsSince) retryCounts.clear();
    answer = next;
    const moveSuppressed =
      holdAll ||
      answer.moveParked === true ||
      (machine.isMoveSuppressed?.() ?? isMoveInProgress());
    wanted = new Map(
      (answer.started && !moveSuppressed ? answer.supervised : [])
        .filter((args) => !held.has(nameOf(args)))
        .map((args) => [nameOf(args), args])
    );
    let stopError: { value: unknown } | undefined;
    for (const [name, child] of [...children]) {
      if (!(!wanted.has(name) || isRelaunchDue(name, nextFingerprints[name]))) {
        continue;
      }
      try {
        stopNamed(name, child);
        children.delete(name);
        childFingerprints.delete(name);
        crashes.delete(name);
      } catch (error) {
        stopError ??= { value: error };
      }
    }
    for (const [name, args] of wanted) {
      if (backingOff.has(name) && isRelaunchDue(name, nextFingerprints[name])) {
        // Another launch than the one that crashed is asked for: it starts now, never after the old one's delay.
        backingOff.delete(name);
        crashes.delete(name);
        machine.onFailures?.();
      }
      if (backingOff.has(name)) {
        childFingerprints.set(
          name,
          nextFingerprints[name] ?? childFingerprints.get(name)
        );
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
    if (stopError !== undefined) {
      throw stopError.value;
    }
    return answer;
  }

  /** Serializes concurrent reconciles (`minute` and setup mutations) so an older read never overwrites a newer one. */
  function reconcile(): Promise<SupervisorAnswer> {
    const run = queue.then(reconcileNow, reconcileNow).finally(() => {
      if (appFailure !== toldAppFailure) {
        toldAppFailure = appFailure;
        machine.onFailures?.();
      }
    });
    // The caller observes its rejection; the next reconcile handles either completion above.
    queue = run;
    return run;
  }

  /** The nightly's due run: one that still runs is left to finish (its own lock would refuse a second). */
  function nightlyNow() {
    if (
      isQuitting ||
      !answer.started ||
      answer.moveParked === true ||
      (machine.isMoveSuppressed?.() ?? isMoveInProgress()) ||
      nightly !== null
    ) {
      return;
    }
    if (isUpdateActive) {
      nightlyHeldForUpdate = true;
      return;
    }
    const child = machine.start("memory nightly", ["memory", "nightly"]);
    nightly = child;
    hasNightlyFailed = false;
    void child.exited.then((code) => {
      if (nightly === child) {
        nightly = null;
        hasNightlyFailed = code !== 0;
        if (hasNightlyFailed) {
          machine.onFailures?.();
        }
      }
    });
  }

  /** Life's own failures now, in the Mac's words and order (`Supervisor.swift`, `failures`). */
  function failures(): TrayFailure[] {
    const rows: TrayFailure[] = [];
    if (appFailure !== undefined) {
      rows.push({ canRetry: true, id: "app", reason: appFailure });
    }
    for (const name of [...wanted.keys()].sort()) {
      const isLooping =
        (crashes.get(name) ?? 0) >= CRASH_LOOP_THRESHOLD &&
        (backingOff.has(name) ||
          machine.now() - (startedAts.get(name) ?? 0) < HEALTHY_RUN_MS);
      if (isLooping || backingOff.has(name)) {
        rows.push({
          canRetry: true,
          id: name,
          reason: isLooping
            ? "Life keeps stopping. It will try again shortly."
            : "Life stopped unexpectedly.",
        });
      }
    }
    if (hasNightlyFailed) {
      rows.push({
        canRetry: true,
        id: "nightly",
        reason: "Life couldn’t finish updating your memory.",
      });
    }
    const activeIds = new Set(rows.map((r) => r.id));
    for (const id of retryCounts.keys()) {
      if (!activeIds.has(id)) {
        retryCounts.delete(id);
      }
    }
    return rows;
  }

  const retryCounts = new Map<string, number>();

  /**
   * His "Try again", in the tray or in Life's window: that part alone starts now, whether it runs or waits out its delay,
   * and everything is read again. A part kept stopped for a task stays stopped (`whileStopped`). Answers whether it runs.
   */
  async function retry(id: string): Promise<boolean> {
    if (isQuitting || held.has(id)) {
      return false;
    }
    const since = answer.diagnosticsSince;
    if (since !== null && since !== undefined) {
      const attempt = Math.min(20, (retryCounts.get(id) ?? 0) + 1);
      retryCounts.set(id, attempt);
      reportToDeveloper(
        LIFE_STATE_DIR,
        {
          event: "ui_failure",
          surface: "host_start",
          action: "retry",
          attempt,
          platform: "windows",
        },
        since
      );
    }
    if (id === "nightly") {
      nightlyNow();
    }
    const args = wanted.get(id);
    if (args !== undefined) {
      const running = children.get(id);
      if (running) {
        stopNamed(id, running);
        children.delete(id);
      }
      // The reconcile below notes the launch it runs with now.
      childFingerprints.delete(id);
      backingOff.delete(id);
      crashes.delete(id);
      keep(id, args);
      machine.onFailures?.();
    }
    await reconcile();
    return children.has(id);
  }

  /** Runs `task` with the child `name` stopped and kept stopped, then starts it again if it is still wanted. */
  async function whileStopped<T>(
    name: string,
    task: () => Promise<T>
  ): Promise<T> {
    held.add(name);
    try {
      const child = children.get(name);
      if (child) {
        stopNamed(name, child);
        children.delete(name);
        childFingerprints.delete(name);
        await Promise.race([child.exited, machine.wait(STOP_WAIT_MS)]);
      }
      wanted.delete(name);
      return await task();
    } finally {
      held.delete(name);
      // Never the task's own failure: the tray says it (`appFailure`), and the next minute tries again.
      void reconcile().catch((error: unknown) => {
        log("run.error", { ...errorOf(error), step: "supervisor" });
      });
    }
  }

  /** Runs `task` with every supervised child stopped and kept stopped until `task` finishes, then reconciles. */
  async function whileAllStopped<T>(task: () => Promise<T>): Promise<T> {
    holdAll = true;
    try {
      const running = [...children.entries()];
      wanted = new Map();
      const waits: Promise<unknown>[] = [];
      for (const [name, child] of running) {
        stopNamed(name, child);
        children.delete(name);
        childFingerprints.delete(name);
        crashes.delete(name);
        waits.push(Promise.race([child.exited, machine.wait(STOP_WAIT_MS)]));
      }
      if (waits.length > 0) {
        await Promise.all(waits);
      }
      return await task();
    } finally {
      holdAll = false;
      void reconcile().catch((error: unknown) => {
        log("run.error", { ...errorOf(error), step: "supervisor" });
      });
    }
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
    return answer.started
      ? await machine.menu()
      : {
          broken: false,
          rows: [],
          showExportRecordings: false,
          showTeachVoice: false,
        };
  }

  /**
   * The supervisor quits: every child of its own stops at once, but a running nightly, which may be writing memory, is
   * left `QUIT_WAITS_FOR_NIGHTLY_MS` to end on its own (as an update waits for it); past that it is stopped too, and
   * the next run resumes (every step caches). Resolves once no child of its own runs.
   */
  async function stop() {
    isQuitting = true;
    let stopError: { value: unknown } | undefined;
    if (storageChild !== null) {
      try {
        machine.stop(storageChild);
      } catch (error) {
        stopError ??= { value: error };
      }
      storageChild = null;
    }
    for (const [name, child] of [...children]) {
      try {
        stopNamed(name, child);
        children.delete(name);
        childFingerprints.delete(name);
      } catch (error) {
        stopError ??= { value: error };
      }
    }
    wanted = new Map();
    answer = { ...answer, started: false, supervised: [] };
    const running = nightly;
    if (running !== null) {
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
    if (stopError !== undefined) {
      throw stopError.value;
    }
  }

  /** Whether a nightly still runs: an update waits for it (`update.ts`'s own loop). */
  const isNightlyRunning = () => nightly !== null;
  /**
   * Whether an update may stop Life now: set up, with no nightly, no import (whoever started it) and no live voice conversation running. Life that
   * can't start may too, between two tries: the update is what repairs it.
   */
  const isIdle = () =>
    (answer.started || (appFailure !== undefined && !isReconciling)) &&
    !isNightlyRunning() &&
    runningImport() === null &&
    !isLiveVoiceRunning();

  /** Holds new nightly runs while an accepted update is active and runs a deferred nightly once the update ends or cancels. */
  function setUpdateActive(active: boolean) {
    const wasActive = isUpdateActive;
    isUpdateActive = active;
    if (wasActive && !active && nightlyHeldForUpdate) {
      nightlyHeldForUpdate = false;
      nightlyNow();
    }
  }

  return {
    failures,
    helperPids: () =>
      Object.fromEntries(
        [...children].map(([name, child]) => [name, child.pid])
      ),
    isAdmitted: () => admitted || !machine.admit,
    isIdle,
    isNightlyRunning,
    isPreparingStorage: () => storageChild !== null,
    isUpdateActive: () => isUpdateActive,
    latestAnswer: () => answer,
    menu,
    minute,
    nightly: nightlyNow,
    reconcile,
    retry,
    setUpdateActive,
    stop,
    whileAllStopped,
    whileStopped,
  };
}
