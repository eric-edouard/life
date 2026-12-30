import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { Duplex } from "node:stream";

import { selectionOf } from "./isolated-selection";

const policy = `
(version 1)
(deny default)
(import "dyld-support.sb")
(allow process-exec (literal (param "NODE")))
(allow sysctl-read)
(allow file-read-metadata
  (path-ancestors (param "NODE")) (path-ancestors (param "PI"))
  (path-ancestors (param "JITI")) (path-ancestors (param "EXT"))
  (path-ancestors (param "WORK")))
(allow file-read*
  (subpath "/usr/lib") (subpath "/System/Library")
  (literal "/dev/null") (literal "/dev/random") (literal "/dev/urandom")
  (literal (param "NODE")) (subpath (param "PI"))
  (subpath (param "JITI")) (literal (param "EXT")))
(allow file-read* file-write* (subpath (param "WORK")))
(allow file-write* (literal "/dev/null"))
`;

function canonical(path: string, directory = false) {
  if (!isAbsolute(path)) throw new Error("Absolute path required");
  const resolved = realpathSync(path);
  const stat = statSync(resolved);
  if (
    resolved.includes("=") ||
    !(directory ? stat.isDirectory() : stat.isFile())
  ) {
    throw new Error("Invalid sandbox path");
  }
  return resolved;
}

function packageRoot(file: string, name: string) {
  for (let dir = dirname(file); dir !== dirname(dir); dir = dirname(dir)) {
    const manifest = join(dir, "package.json");
    try {
      const parsed: unknown = JSON.parse(readFileSync(manifest, "utf8"));
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        "name" in parsed &&
        parsed.name === name
      )
        return dir;
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !("code" in error) ||
        error.code !== "ENOENT"
      )
        throw error;
    }
  }
  throw new Error("Unexpected worker package");
}

// Only trusted host paths. Pi receives fresh pipes, never the parent's env or cwd.
export function launchMacPi({
  cli,
  extension,
  model,
  signal,
}: {
  cli: string;
  extension: string;
  model?: string;
  signal?: AbortSignal;
}) {
  signal?.throwIfAborted();
  if (process.platform !== "darwin") throw new Error("macOS required");
  const selection = selectionOf(model);
  const entry = canonical(cli);
  const paths = {
    NODE: canonical(process.execPath),
    PI: packageRoot(entry, "@earendil-works/pi-coding-agent"),
    JITI: packageRoot(canonical(createRequire(entry).resolve("jiti")), "jiti"),
    EXT: canonical(extension),
  };
  const work = mkdtempSync(join(canonical(tmpdir(), true), "life-worker-"));
  let child: ChildProcessWithoutNullStreams;
  try {
    const params = Object.entries({ ...paths, WORK: work }).flatMap(
      ([key, value]) => ["-D", `${key}=${value}`]
    );
    child = spawn(
      "/usr/bin/sandbox-exec",
      [
        ...params,
        "-p",
        policy,
        paths.NODE,
        entry,
        ...selection,
        "--mode",
        "rpc",
        "--offline",
        "--no-session",
        "--no-extensions",
        "--no-mcp",
        "--no-skills",
        "--no-prompt-templates",
        "--no-themes",
        "--no-context-files",
        "--no-approve",
        "--no-builtin-tools",
        "--extension",
        paths.EXT,
      ],
      {
        cwd: work,
        detached: true,
        stdio: ["pipe", "pipe", "pipe", "pipe"],
        env: {
          HOME: work,
          TMPDIR: work,
          PI_CODING_AGENT_DIR: work,
          PI_OFFLINE: "1",
          NODE_DISABLE_COMPILE_CACHE: "1",
        },
      }
    );
  } catch (error) {
    rmSync(work, { recursive: true });
    throw error;
  }

  const broker = child.stdio[3];
  if (!(broker instanceof Duplex))
    throw new Error("Missing worker broker pipe");
  let stopping = false;
  let escalation: NodeJS.Timeout | undefined;
  let reapDeadline: NodeJS.Timeout | undefined;
  const failure = Promise.withResolvers<never>();
  const exited = new Promise<{ code: number | null; reason: string | null }>(
    (resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code, reason) => resolve({ code, reason }));
    }
  );
  const cleanup = async () => {
    stopping = true;
    clearTimeout(reapDeadline);
    clearTimeout(escalation);
    signal?.removeEventListener("abort", stop);
    broker.destroy();
    await rm(work, { recursive: true, force: true });
  };
  const cleaned = exited.then(
    async (outcome) => {
      await cleanup();
      return outcome;
    },
    async (error: unknown) => {
      await cleanup();
      throw error;
    }
  );
  function kill(name: NodeJS.Signals) {
    if (
      child.pid === undefined ||
      child.exitCode !== null ||
      child.signalCode !== null
    )
      return;
    try {
      process.kill(-child.pid, name);
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !("code" in error) ||
        error.code !== "ESRCH"
      )
        failure.reject(error);
    }
  }
  function stop() {
    if (stopping) return;
    stopping = true;
    for (const stream of child.stdio) stream?.destroy();
    reapDeadline = setTimeout(
      () => failure.reject(new Error("Worker not reaped")),
      3000
    );
    kill("SIGTERM");
    escalation = setTimeout(() => kill("SIGKILL"), 500);
  }
  signal?.addEventListener("abort", stop, { once: true });
  const done = Promise.race([cleaned, failure.promise]);
  function dispose() {
    stop();
    return done;
  }
  return { child, broker, done, dispose, work };
}
