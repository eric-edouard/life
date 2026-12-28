import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { statfs } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { MIN, SECOND } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { isAbortError, killGroup, sleepAbortable } from "../../core/proc";
import { RESULT_HEADER, SecondMacCommands } from "../connector/second-mac";
import { authedSatelliteFetch } from "./satellite-runner";
import type { SatelliteFetch } from "./satellite-store";
import {
  readFilesAccess,
  readSatelliteConfig,
  SATELLITE_ROOT,
} from "./satellite-store";

// This Mac's files, read by his host while his Files switch here is on (`readFilesAccess`): the helper asks the host for
// commands, runs each read-only, and sends its output back. macOS holds the read-only part (`sandboxOf`), never the
// command's words. Privacy: what a command prints goes to his own host alone; SECURITY.md, "What leaves the Mac".

const IDLE_MS = 2 * SECOND;
const RETRY_MS = 5 * SECOND;
/** A host from before this answers 404: asked again once a minute, until it updates. */
const OLD_HOST_MS = MIN;
const COMMAND_MS = 30 * MIN;
const POST_MS = 30 * MIN;
const POST_TRIES = 3;
const ERRORS_KEPT = 2000;
const FREE_FLOOR = 5e9;

const PATH = [
  "/opt/homebrew/bin",
  "/usr/local/bin",
  join(homedir(), ".local/bin"),
  "/usr/bin",
  "/bin",
  "/usr/sbin",
  "/sbin",
].join(":");

/**
 * The sandbox a command runs in: everything refused but reading any file, running programs, Spotlight and name lookups,
 * and writing in `scratch`. So no network, no other app, no Keychain, no clipboard, no signal to another process.
 */
const sandboxOf = (scratch: string) => `(version 1)
(deny default)
(allow process-exec* process-fork)
(allow signal process-info* (target same-sandbox))
(allow sysctl-read file-read* ipc-posix-shm-read*)
(allow file-write* (subpath ${JSON.stringify(scratch)}))
(allow file-write-data file-ioctl (literal "/dev/null") (literal "/dev/dtracehelper"))
(allow mach-lookup
  (global-name-prefix "com.apple.metadata.mds")
  (global-name "com.apple.system.opendirectoryd.libinfo")
  (global-name "com.apple.system.opendirectoryd.membership")
  (global-name "com.apple.system.logger")
  (global-name "com.apple.logd")
  (global-name "com.apple.system.notification_center"))`;

const readFreeBytes = async (): Promise<number> => {
  const { bavail, bsize } = await statfs(tmpdir());
  return bavail * bsize;
};

/** Why a running command must end now, in words; none while it may go on. */
export type StopReason = () => Promise<string | undefined> | string | undefined;

/**
 * Runs `command` read-only, its output in `dir/output`. Its whole process group ends with it, or once `stopReason` gives a
 * reason (asked every second), which then closes its errors.
 */
export async function runReadOnly(
  command: string,
  dir: string,
  stopReason: StopReason
): Promise<{ errors: string; exitCode: number; output: string }> {
  // The sandbox names real paths: macOS's temporary folder is reached through a link.
  const scratch = join(realpathSync(dir), "scratch");
  mkdirSync(scratch, { mode: 0o700 });
  const output = join(dir, "output");
  const errorsFile = join(dir, "errors");
  const proc = Bun.spawn(
    [
      "/usr/bin/sandbox-exec",
      "-p",
      sandboxOf(scratch),
      "/bin/zsh",
      "-fc",
      command,
    ],
    {
      cwd: homedir(),
      detached: true,
      env: {
        HOME: homedir(),
        LANG: "en_US.UTF-8",
        PATH,
        TMPDIR: scratch,
        TMPPREFIX: join(scratch, "zsh"),
        USER: process.env.USER,
      },
      stderr: Bun.file(errorsFile),
      stdin: "ignore",
      stdout: Bun.file(output),
    }
  );
  const ended = new AbortController();
  let stopped: string | undefined;
  const watch = async () => {
    while (!ended.signal.aborted) {
      try {
        stopped = await stopReason();
      } catch (error) {
        // Unable to tell whether it may go on: it may not.
        log("run.error", { ...errorOf(error), step: "satellite.files" });
        stopped = "its checks failed.";
      }
      if (stopped !== undefined) {
        killGroup(proc.pid, "SIGKILL");
        return;
      }
      await Promise.race([Bun.sleep(SECOND), proc.exited]);
    }
  };
  const watching = watch();
  const exitCode = await proc.exited;
  ended.abort();
  await watching;
  killGroup(proc.pid, "SIGKILL");
  const file = Bun.file(errorsFile);
  const errors = await file.slice(Math.max(0, file.size - ERRORS_KEPT)).text();
  return {
    errors: stopped === undefined ? errors : `${errors}\nStopped: ${stopped}`,
    exitCode,
    output,
  };
}

interface FilesOpts {
  commandMs?: number;
  fetchFn?: SatelliteFetch;
  readFree?: () => Promise<number>;
  root?: string;
}

/** Runs one command the host handed and sends its result, unless the switch closed meanwhile. */
async function answerCommand(
  { command, id }: { command: string; id: string },
  expected: { clientId: string; origin: string },
  signal: AbortSignal,
  opts: FilesOpts
): Promise<void> {
  const { commandMs = COMMAND_MS, readFree = readFreeBytes, root } = opts;
  const isAllowed = () =>
    !signal.aborted && readFilesAccess(root).clientId === expected.clientId;
  // It may have closed while the host's answer was still arriving.
  if (!isAllowed()) {
    return;
  }
  const dir = mkdtempSync(join(tmpdir(), "life-files-"));
  // The switch closing ends an upload already under way, as it ends the command.
  const closed = new AbortController();
  const watching = setInterval(() => {
    if (!isAllowed()) {
      closed.abort();
    }
  }, SECOND);
  const until = performance.now() + commandMs;
  try {
    const { errors, exitCode, output } = await runReadOnly(
      command,
      dir,
      async () => {
        if (!isAllowed()) {
          return "file access was turned off.";
        }
        if (performance.now() > until) {
          return "it ran for 30 minutes.";
        }
        return (await readFree()) < FREE_FLOOR
          ? "this Mac has under 5 GB free."
          : undefined;
      }
    );
    for (let tries = 0; tries < POST_TRIES && isAllowed(); tries += 1) {
      const sent = await authedSatelliteFetch(
        `/satellite/commands/${id}`,
        {
          body: Bun.file(output),
          headers: {
            [RESULT_HEADER]: Buffer.from(
              JSON.stringify({ errors, exitCode })
            ).toString("base64url"),
          },
          method: "POST",
        },
        {
          collector: "files",
          expected,
          fetchFn: opts.fetchFn,
          root,
          signal: AbortSignal.any([signal, closed.signal]),
          timeoutMs: POST_MS,
        }
      );
      // Any answer of the host's is its last word: a result it refuses is refused again.
      if (sent.state !== "transient") {
        return;
      }
      await sleepAbortable(RETRY_MS, signal);
    }
  } finally {
    clearInterval(watching);
    rmSync(dir, { force: true, recursive: true });
  }
}

/** The helper's files loop: while his Files switch is on, asks the host for commands and runs what it hands, side by side. */
export async function runSatelliteFiles(
  signal: AbortSignal,
  opts: FilesOpts = {}
): Promise<void> {
  const root = opts.root ?? SATELLITE_ROOT;
  const running = new Map<string, Promise<void>>();
  const poll = async (): Promise<number> => {
    const { clientId } = readFilesAccess(root);
    const origin = readSatelliteConfig(root)?.origin;
    if (clientId === undefined || origin === undefined) {
      return IDLE_MS;
    }
    const expected = { clientId, origin };
    const res = await authedSatelliteFetch(
      `/satellite/commands?running=${[...running.keys()].join(",")}`,
      { method: "GET" },
      { collector: "files", expected, fetchFn: opts.fetchFn, root, signal }
    );
    if (res.state !== "ok") {
      return RETRY_MS;
    }
    const handed = SecondMacCommands.safeParse(
      await res.response.json().catch(() => null)
    );
    if (!(res.response.ok && handed.success)) {
      return OLD_HOST_MS;
    }
    for (const c of handed.data.commands) {
      running.set(
        c.id,
        answerCommand(c, expected, signal, { ...opts, root })
          .catch((error: unknown) => {
            log("run.error", { ...errorOf(error), step: "satellite.files" });
          })
          .finally(() => {
            running.delete(c.id);
          })
      );
    }
    return 0;
  };
  while (!signal.aborted) {
    const waitMs = await poll().catch((error: unknown) => {
      log("run.error", { ...errorOf(error), step: "satellite.files" });
      return RETRY_MS;
    });
    if (waitMs > 0) {
      await sleepAbortable(waitMs, signal).catch((error: unknown) => {
        if (!isAbortError(error)) {
          throw error;
        }
      });
    }
  }
  await Promise.allSettled(running.values());
}
