import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  ftruncateSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { log } from "./log";
import { errorOf } from "./log-line";
import { HOME, LOGS, WINDOWS } from "./platform";
import { exec, execOk, untilAnswers } from "./proc";

// A program the Mac keeps running on its own, outside Life.app, as one launchd job (the bridges and their homeserver
// together, `host/bridges.ts`; each of voice's processes, `host/voice.ts`): started at login, started again 10 s after it stops, its output in
// ~/Library/Logs/<label>.log. macOS only.

const AGENTS = join(HOME, "Library", "LaunchAgents");
const labelOf = (job: string) => `com.ericedouard.life.${job}`;
export const launchdDomain = () => `gui/${process.getuid?.()}`;
const xml = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** Job `job`'s output. */
export const logOf = (job: string) => join(LOGS, `${labelOf(job)}.log`);

/** One launchd job: kept running by default, or started on its calendar interval. */
export function plistOf(
  job: string | { label: string; output: string },
  dir: string,
  args: string[],
  options?: { calendar: { hour: number; minute: number } }
) {
  const label = typeof job === "string" ? labelOf(job) : job.label;
  const output = typeof job === "string" ? logOf(job) : job.output;
  const schedule = options?.calendar
    ? `<key>StartCalendarInterval</key><dict><key>Hour</key><integer>${options.calendar.hour}</integer><key>Minute</key><integer>${options.calendar.minute}</integer></dict>`
    : "<key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>10</integer>";
  return {
    path: join(AGENTS, `${label}.plist`),
    text: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${xml(label)}</string>
<key>ProgramArguments</key><array>${args.map((a) => `<string>${xml(a)}</string>`).join("")}</array>
<key>WorkingDirectory</key><string>${xml(dir)}</string>
${schedule}
<key>StandardOutPath</key><string>${xml(output)}</string><key>StandardErrorPath</key><string>${xml(output)}</string>
</dict></plist>
`,
  };
}

const JOB_STATE = /^\s*state = (\S+)/m;
/** Job `job`'s state as launchd prints it (`running`, `waiting`…); none when it isn't loaded. */
export async function readJobState(job: string) {
  // No launchd on Windows: its host keeps its own children, so there is no job state to report.
  if (WINDOWS) {
    return;
  }
  const r = await exec([
    "launchctl",
    "print",
    `${launchdDomain()}/${labelOf(job)}`,
  ]);
  return r.code === 0 ? (JOB_STATE.exec(r.stdout)?.[1] ?? "loaded") : undefined;
}

/** Whether launchd has job `job` loaded. */
export const isLoaded = async (job: string) =>
  (await readJobState(job)) !== undefined;

/** Whether job `job` is loaded with the plist `keepRunning(job, dir, args)` would write (a failed bootstrap is not). */
export async function isKeptAs(
  job: string,
  dir: string,
  args: string[],
  loaded = isLoaded
) {
  const { path, text } = plistOf(job, dir, args);
  return (
    existsSync(path) &&
    readFileSync(path, "utf8") === text &&
    (await loaded(job))
  );
}

/** Keeps `args` running in `dir` as job `job`, replacing (so restarting) the job of that name if there is one. */
export async function keepRunning(job: string, dir: string, args: string[]) {
  // Windows has no launchd jobs: nothing to keep, no plist to write.
  if (WINDOWS) {
    return;
  }
  const { path, text } = plistOf(job, dir, args);
  mkdirSync(AGENTS, { recursive: true });
  writeFileSync(path, text);
  await stopJob(labelOf(job));
  await execOk(["launchctl", "bootstrap", launchdDomain(), path]);
}

/** Stops job `job` and removes its plist unless `keepPlist` is set (used by disk migration so `voice start --refresh` still sees and restarts the jobs). */
export async function stopRunning(job: string, o?: { keepPlist?: boolean }) {
  // Windows has no launchd jobs to stop (its host kills its own children instead).
  if (WINDOWS) {
    return;
  }
  await stopJob(labelOf(job));
  if (!o?.keepPlist) {
    rmSync(plistOf(job, "", []).path, { force: true });
  }
}

async function stopJob(label: string) {
  const target = `${launchdDomain()}/${label}`;
  await exec(["launchctl", "bootout", target]);
  // bootout returns before the job is gone, and a bootstrap then fails (6 Nov 2026: every bridge down): wait for it.
  await untilAnswers(
    async () =>
      (await exec(["launchctl", "print", target])).code !== 0 || undefined,
    `${label} stopping`
  );
}

const LOG_END = /\.log$/;
/** The process logs past this size are rotated (`rotateProcessLogs`). */
const LOG_CAP = 10_000_000;
/** Life's process logs: Life.app's helpers and the launchd jobs (voice's among them); never a `.old.log`. */
const PROCESS_LOG = /^(?:life-|com\.ericedouard\.life\.).*(?<!\.old)\.log$/;

/**
 * The one rotation rule for every process log (`LOGS`): past `LOG_CAP`, copied to `<name>.old.log` (the one
 * kept) and emptied in place, so its writers (who append: launchd, `O_APPEND` in Life's supervisors) go on
 * writing into it. Regular files only (never through a link), each on its own: one that fails is logged and the rest
 * still rotate. Run by his own Life's watcher alone (a demo's would fight over his logs). Returns the names rotated.
 * ponytail: a line written between the copy and the truncate is lost (logrotate's copytruncate); a child's output
 * can't be reopened without restarting it.
 */
export function rotateProcessLogs(dir = LOGS) {
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => PROCESS_LOG.test(n));
  } catch (e) {
    // No folder yet means no log yet: nothing to rotate, and not an error.
    if ((e as NodeJS.ErrnoException).code === "ENOENT") {
      return [];
    }
    log("run.error", { ...errorOf(e), step: "watch.logs" });
    return [];
  }
  return names.filter((n) => {
    try {
      return rotateLog(join(dir, n));
    } catch (e) {
      log("run.error", { ...errorOf(e), file: n, step: "watch.logs" });
      return false;
    }
  });
}

/**
 * One log, through one descriptor from its check to its truncate, so a file put in its place meanwhile is never
 * emptied; the backup is written beside it first and replaces the kept one only once whole.
 */
function rotateLog(path: string) {
  let fd: number;
  try {
    // biome-ignore lint/suspicious/noBitwiseOperators: open's flags are bits.
    fd = openSync(path, constants.O_RDWR | constants.O_NOFOLLOW);
  } catch (e) {
    // Gone since the listing, or a link.
    if (["ELOOP", "ENOENT"].includes((e as NodeJS.ErrnoException).code ?? "")) {
      return false;
    }
    throw e;
  }
  try {
    const at = fstatSync(fd);
    // Mostly holes: a writer that doesn't append wrote on past an earlier truncate (an app not rebuilt since); its
    // own restart rotates it.
    if (!at.isFile() || at.size <= LOG_CAP || at.blocks * 512 < at.size / 2) {
      return false;
    }
    const next = `${path}.rotating`;
    rmSync(next, { force: true });
    copyFrom(fd, next);
    renameSync(next, path.replace(LOG_END, ".old.log"));
    ftruncateSync(fd, 0);
    return true;
  } finally {
    closeSync(fd);
  }
}

/** A whole file, read through its descriptor, into a new file at `to` (`copyFileSync` takes no descriptor). */
function copyFrom(fd: number, to: string) {
  // Owner-only, as his logs are.
  const out = openSync(to, "wx", 0o600);
  try {
    const chunk = Buffer.allocUnsafe(1_048_576);
    let at = 0;
    let read = readSync(fd, chunk, 0, chunk.length, at);
    while (read > 0) {
      let written = 0;
      while (written < read) {
        written += writeSync(out, chunk, written, read - written);
      }
      at += read;
      read = readSync(fd, chunk, 0, chunk.length, at);
    }
  } finally {
    closeSync(out);
  }
}
