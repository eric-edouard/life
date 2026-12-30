import { spawn, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

import { selectionOf } from "./selection.mjs";

function regular(path) {
  if (!isAbsolute(path) || !lstatSync(path).isFile())
    throw Error("Invalid runtime file");
  return path;
}

function stagePackage(modules, target, name) {
  const from = join(modules, name);
  if (
    !lstatSync(from).isDirectory() ||
    JSON.parse(readFileSync(regular(join(from, "package.json")), "utf8"))
      .name !== name
  )
    throw Error("Unexpected worker package");
  cpSync(from, join(target, "node_modules", name), {
    recursive: true,
    filter(path) {
      const stat = lstatSync(path);
      if (!stat.isDirectory() && !stat.isFile())
        throw Error("Unsupported worker asset");
      return true;
    },
  });
}

export function launchWindowsPi({
  modules,
  extension,
  supervisor,
  model,
  signal,
}) {
  signal?.throwIfAborted();
  if (process.platform !== "win32") throw Error("Windows required");
  selectionOf(model);
  regular(supervisor);
  const name = "Life.Worker." + randomUUID();
  const root = mkdtempSync(join(process.env.LOCALAPPDATA, "life-worker-"));
  const work = join(root, "scratch"),
    runtime = join(root, "runtime");
  let child;
  try {
    writeFileSync(join(root, "profile-name"), name, { flag: "wx" });
    mkdirSync(work);
    mkdirSync(runtime);
    execFileSync(
      join(process.env.SystemRoot, "System32", "icacls.exe"),
      [work, "/setintegritylevel", "(OI)(CI)L"],
      { timeout: 5000, windowsHide: true }
    );
    copyFileSync(regular(process.execPath), join(runtime, "node.exe"));
    copyFileSync(regular(extension), join(runtime, "extension.mjs"));
    for (const pkg of ["@earendil-works/pi-coding-agent", "jiti"])
      stagePackage(modules, runtime, pkg);
    regular(
      join(
        runtime,
        "node_modules",
        "@earendil-works/pi-coding-agent",
        "dist",
        "bundle",
        "cli.js"
      )
    );
    signal?.throwIfAborted();
    child = spawn(
      supervisor,
      model === undefined ? [root, name] : [root, name, model],
      {
        cwd: root,
        windowsHide: true,
        env: { SystemRoot: process.env.SystemRoot },
        stdio: ["pipe", "pipe", "pipe", "overlapped", "pipe"],
      }
    );
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
  const [, , , broker, control] = child.stdio;
  let record = "",
    stopping = false,
    deadline;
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
  const done = new Promise((resolve, reject) => {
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
  })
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
