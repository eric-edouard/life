import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { SECOND } from "../../core/clock";
import { stageBeside } from "../../core/files";
import { IS_COMPILED_HELPER } from "../../core/helper-environment";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { TEST } from "../../core/paths";
import { HOME, LOGS } from "../../core/platform";
import { exec, execOk, untilAnswers } from "../../core/proc";
import { notDone } from "../../core/refused";

// A program the Mac keeps running on its own, outside Life.app, as one launchd job (the bridges and their homeserver
// together, `host/bridges/bridges.ts`; each of voice's processes, `host/processes/voice.ts`): started at login, started again 10 s after it stops, its output in
// ~/Library/Logs/<label>.log. macOS only.

const AGENTS = join(HOME, "Library", "LaunchAgents");
export const MAC_APP_CONTENTS = "/Applications/Life.app/Contents";
export const launchAgentsDir = () => join(homedir(), "Library", "LaunchAgents");
const labelOf = (job: string) => `com.ericedouard.life.${job}`;
export const launchdDomain = () => `gui/${process.getuid?.()}`;
/**
 * Whether this process may start, stop or replace this Mac's real jobs: Life.app's helper alone. Never a test nor a
 * checkout's command, whatever state it is pointed at: launchd has one set of jobs, his.
 */
export const mayChangeJobs = (): boolean => IS_COMPILED_HELPER;

/** Refuses, before anything is written or stopped, a process that may not change the real jobs (`mayChangeJobs`). */
export const refuseJobChange = (mayChange = mayChangeJobs()): void => {
  if (!mayChange) {
    throw notDone(
      "this would change the Life running on this Mac. Do it in Life.app."
    );
  }
};

/** `act` on the real jobs, only where `refuseJobChange` lets it: 29 Dec 2026, a test stopped the live bridges. */
export const onLiveJobs =
  <A extends unknown[]>(
    act: (...args: A) => Promise<void>,
    mayChange = mayChangeJobs
  ) =>
  async (...args: A): Promise<void> => {
    refuseJobChange(mayChange());
    await act(...args);
  };

/** launchctl as the raw calls below run it by default: a test names its own, or reaches nothing. */
const real = <A extends unknown[], T>(run: (...args: A) => Promise<T>) =>
  TEST
    ? (): Promise<T> =>
        Promise.reject(new Error("a test never runs the real launchctl"))
    : run;

/** The jobs he waits on: without a process type launchd throttles their processor and disk under any busy app. */
const INTERACTIVE = new Set(["voice-server", "voice-identity"]);
const xml = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** Job `job`'s output. */
export const logOf = (job: string) => join(LOGS, `${labelOf(job)}.log`);

/** One launchd job: kept running by default, or started on its calendar interval. */
export const plistOf = (
  job: string | { label: string; output: string },
  dir: string,
  args: string[],
  options?: { calendar: { hour: number; minute: number } }
) => {
  const label = typeof job === "string" ? labelOf(job) : job.label;
  const output = typeof job === "string" ? logOf(job) : job.output;
  const schedule = options?.calendar
    ? `<key>StartCalendarInterval</key><dict><key>Hour</key><integer>${options.calendar.hour}</integer><key>Minute</key><integer>${options.calendar.minute}</integer></dict>`
    : "<key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>10</integer>";
  const processType =
    typeof job === "string" && INTERACTIVE.has(job)
      ? "\n<key>ProcessType</key><string>Interactive</string>"
      : "";
  // Voice's restic child reads packs iCloud may have evicted: without this, launchd's default refuses to download them.
  const cloudFiles =
    job === "voice-server"
      ? "\n<key>MaterializeDatalessFiles</key><true/>"
      : "";
  return {
    path: join(AGENTS, `${label}.plist`),
    text: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${xml(label)}</string>
<key>ProgramArguments</key><array>${args.map((a) => `<string>${xml(a)}</string>`).join("")}</array>
<key>WorkingDirectory</key><string>${xml(dir)}</string>
${schedule}${processType}${cloudFiles}
<key>StandardOutPath</key><string>${xml(output)}</string><key>StandardErrorPath</key><string>${xml(output)}</string>
</dict></plist>
`,
  };
};

const JOB_STATE = /^\s*state = (\S+)/m;
/** Job `job`'s state as launchd prints it (`running`, `waiting`…); none when it isn't loaded. */
export const readJobState = async (job: string) => {
  // No launchd on Windows: its host keeps its own children, so there is no job state to report.
  const r = await exec([
    "launchctl",
    "print",
    `${launchdDomain()}/${labelOf(job)}`,
  ]);
  return r.code === 0 ? (JOB_STATE.exec(r.stdout)?.[1] ?? "loaded") : undefined;
};

/** Whether launchd has job `job` loaded. */
export const isLoaded = async (job: string) =>
  (await readJobState(job)) !== undefined;

/** Whether job `job` is loaded with the plist `keepRunning(job, dir, args)` would write (a failed bootstrap is not). */
export const isKeptAs = async (
  job: string,
  dir: string,
  args: string[],
  loaded = isLoaded
) => {
  const { path, text } = plistOf(job, dir, args);
  return (
    existsSync(path) &&
    readFileSync(path, "utf8") === text &&
    (await loaded(job))
  );
};

/** One call to launchctl: it only passes the request on, so a stuck one is given up soon. */
const CALL = { timeout: 20 * SECOND };

/** Enables (clearing any prior `launchctl disable`) and bootstraps the launchd job `label` from `path`. */
export const bootstrapJob = async (
  label: string,
  path: string,
  run: (cmd: string[], o?: { timeout?: number }) => Promise<string> = real(
    execOk
  )
) => {
  const domain = launchdDomain();
  await run(["launchctl", "enable", `${domain}/${label}`], CALL);
  await run(["launchctl", "bootstrap", domain, path], CALL);
};

/** Keeps `args` running in `dir` as job `job`, replacing (so restarting) the job of that name if there is one. */
export const keepRunning = async (
  job: string,
  dir: string,
  args: string[],
  run = { exec: real(exec), execOk: real(execOk) }
) => {
  // Windows has no launchd jobs: nothing to keep, no plist to write.
  const { path, text } = plistOf(job, dir, args);
  if (job !== "voice-server") {
    mkdirSync(AGENTS, { recursive: true });
    writeFileSync(path, text);
    return await reloadJob(labelOf(job), path, run);
  }
  // Publishing first would let an interrupted refresh mistake the old loaded label for the new build.
  await using stage = await stageBeside(path);
  const next = join(stage.path, "server.tmp");
  writeFileSync(next, text);
  const label = labelOf(job);
  await stopJob(label, run.exec);
  renameSync(next, path);
  await bootstrapJob(label, path, run.execOk);
};

/** Stops job `job` and removes its plist. */
export const stopRunning = async (job: string) => {
  // Windows has no launchd jobs to stop (its host kills its own children instead).
  await stopJob(labelOf(job));
  rmSync(plistOf(job, "", []).path, { force: true });
};

/** Whether launchd itself says job `target` isn't there: a call that timed out or never ran proves nothing. */
const isGone = async (target: string, run: typeof exec): Promise<boolean> => {
  const seen = await run(["launchctl", "print", target], CALL);
  // The voice handoff publishes the new build only after launchctl reports service not found (113).
  if (
    target === `${launchdDomain()}/${labelOf("voice-server")}` &&
    seen.code !== 113
  )
    return false;
  return seen.code > 0 && !seen.timedOut && seen.killed === null;
};

/** Whether job `job` is surely not loaded. */
export const isUnloaded = (job: string, run: typeof exec = exec) =>
  isGone(`${launchdDomain()}/${labelOf(job)}`, run);

/** Stops the launchd job labelled `label` and waits until it is gone, so a bootstrap after it can succeed. */
export const stopJob = async (label: string, run: typeof exec = real(exec)) => {
  const target = `${launchdDomain()}/${label}`;
  await run(["launchctl", "bootout", target], CALL);
  // bootout returns before the job is gone, and a bootstrap then fails (6 Nov 2026: every bridge down): wait for it.
  await untilAnswers(
    async () => (await isGone(target, run)) || undefined,
    `${label} stopping`
  );
};

/**
 * Restarts the launchd job `label` from its plist at `path`: the new one starts only once the old one is gone. A slow
 * removal never ends it there: the start is still tried, or nothing would run until the next login.
 */
export const reloadJob = async (
  label: string,
  path: string,
  run: { exec: typeof exec; execOk: typeof execOk } = {
    exec: real(exec),
    execOk: real(execOk),
  }
) => {
  await stopJob(label, run.exec).catch((error: unknown) => {
    log("run.error", { ...errorOf(error), step: "launchd.stop" });
  });
  await bootstrapJob(label, path, run.execOk);
};

/** Best-effort synchronous `launchctl bootout` for `label` in the current user's GUI domain. */
export const bootoutJobSync = (label: string): void => {
  refuseJobChange();
  const uid = process.getuid?.();
  if (uid === undefined) {
    return;
  }
  try {
    Bun.spawnSync(["launchctl", "bootout", `gui/${uid}/${label}`], {
      stderr: "ignore",
      stdout: "ignore",
    });
  } catch {
    // Best-effort unload when removing a launch agent plist.
  }
};

export const MAC_JOBS = {
  appContentsDir: MAC_APP_CONTENTS,
  bootoutJobSync,
  isKeptAs,
  isLoaded,
  isUnloaded,
  keepRunning: onLiveJobs((job: string, dir: string, args: string[]) =>
    keepRunning(job, dir, args)
  ),
  launchAgentsDir,
  launchdDomain,
  logOf,
  mayChangeJobs,
  plistOf,
  readJobState,
  refuseJobChange,
  reloadJob: onLiveJobs(reloadJob),
  stopRunning: onLiveJobs(stopRunning),
};
