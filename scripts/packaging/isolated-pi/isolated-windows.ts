import { spawn, execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  copyFile,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";

import { selectionOf } from "./isolated-selection";

async function regular(path: string) {
  if (!isAbsolute(path) || !(await lstat(path)).isFile())
    throw new Error("Invalid runtime file");
  return path;
}

async function stagePackage(
  modules: string,
  target: string,
  name: string,
  staging: AbortSignal
) {
  const from = join(modules, name);
  if (
    !(await lstat(from)).isDirectory() ||
    JSON.parse(
      await readFile(await regular(join(from, "package.json")), "utf8")
    ).name !== name
  )
    throw new Error("Unexpected worker package");
  await cp(from, join(target, "node_modules", name), {
    recursive: true,
    async filter(path) {
      staging.throwIfAborted();
      const stat = await lstat(path);
      if (!stat.isDirectory() && !stat.isFile())
        throw new Error("Unsupported worker asset");
      return true;
    },
  });
}

export async function launchWindowsPi({
  modules,
  extension,
  supervisor,
  model,
  signal,
  stagingMs = 30000,
}: {
  supervisor: string;
  modules: string;
  extension: string;
  model?: string;
  signal?: AbortSignal;
  stagingMs?: number;
}) {
  signal?.throwIfAborted();
  if (process.platform !== "win32") throw new Error("Windows required");
  selectionOf(model);
  const setupDeadline = AbortSignal.timeout(stagingMs);
  const staging = signal
    ? AbortSignal.any([signal, setupDeadline])
    : setupDeadline;
  await regular(supervisor);
  staging.throwIfAborted();
  const name = "Life.Worker." + randomUUID();
  const root = await mkdtemp(
    join(process.env.LOCALAPPDATA ?? "", "life-worker-")
  );
  const work = join(root, "scratch"),
    runtime = join(root, "runtime");
  let child: import("node:child_process").ChildProcessWithoutNullStreams;
  try {
    await writeFile(join(root, "profile-name"), name, { flag: "wx" });
    await mkdir(work);
    await mkdir(runtime);
    await promisify(execFile)(
      join(process.env.SystemRoot ?? "", "System32", "icacls.exe"),
      [work, "/setintegritylevel", "(OI)(CI)L"],
      { timeout: 5000, windowsHide: true, signal: staging }
    );
    staging.throwIfAborted();
    await copyFile(await regular(process.execPath), join(runtime, "node.exe"));
    staging.throwIfAborted();
    await copyFile(await regular(extension), join(runtime, "extension.mjs"));
    for (const pkg of ["@earendil-works/pi-coding-agent", "jiti"])
      await stagePackage(modules, runtime, pkg, staging);
    await regular(
      join(
        runtime,
        "node_modules",
        "@earendil-works/pi-coding-agent",
        "dist",
        "bundle",
        "cli.js"
      )
    );
    staging.throwIfAborted();
    child = spawn(
      supervisor,
      model === undefined ? [root, name] : [root, name, model],
      {
        cwd: root,
        windowsHide: true,
        env: { SystemRoot: process.env.SystemRoot },
        stdio: ["pipe", "pipe", "pipe", "overlapped", "pipe"],
      }
    ) as import("node:child_process").ChildProcessWithoutNullStreams;
  } catch (error) {
    try {
      await rm(root, { recursive: true, force: true, maxRetries: 3 });
    } catch (cause) {
      const failure = new Error("Unconfirmed Windows staging cleanup", {
        cause,
      });
      failure.name = "WorkerCleanupError";
      throw failure;
    }
    throw error;
  }
  const broker = child.stdio[3] as import("node:stream").Duplex;
  const control = child.stdio[4] as import("node:stream").Duplex;
  let record = "",
    stopping = false,
    deadline: NodeJS.Timeout | undefined;
  function stop() {
    if (stopping) return;
    stopping = true;
    control?.write("stop\n");
    // EOF on stdin tells Pi to exit normally. Fence RPC writes immediately,
    // but leave stdin open until the supervisor has stopped the job.
    child.stdin?.cork();
    for (const stream of child.stdio.slice(1, 4)) stream?.destroy();
    deadline = setTimeout(() => child.kill("SIGKILL"), 4000);
  }
  const done = new Promise<{ code: number | null; reason: string | null }>(
    (resolve, reject) => {
      child.once("error", reject);
      child.once("exit", () => child.stdin?.destroy());
      control?.on("error", stop);
      control?.on("data", (chunk) => {
        if (record.length <= 100) record += chunk.toString();
        if (record.length > 100) stop();
      });
      child.once("close", (code) => {
        if (code === 0 && record === "terminated\n")
          resolve({ code: null, reason: "terminated" });
        else if (code === 0 && /^exited [0-9]{1,10}\n$/.test(record))
          resolve({ code: Number(record.slice(7)), reason: null });
        else
          reject(
            Error("Unconfirmed Windows worker exit: " + record.slice(0, 100))
          );
      });
    }
  )
    .finally(() => {
      clearTimeout(deadline);
      signal?.removeEventListener("abort", stop);
      stopping = true;
      broker?.destroy();
    })
    .then(async (outcome) => {
      await rm(root, { recursive: true, force: true, maxRetries: 3 });
      return outcome;
    });
  signal?.addEventListener("abort", stop, { once: true });
  return {
    child,
    broker,
    done,
    work,
    name,
    dispose() {
      stop();
      return done;
    },
  };
}
