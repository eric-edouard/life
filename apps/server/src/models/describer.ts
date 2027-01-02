import { join } from "node:path";

import { cliEnv } from "../core/cli-env";
import { MIN } from "../core/clock";
import type { Pin } from "../core/pinned";
import { download } from "../core/pinned";
import { llamaServer, MACHINE_DIR, USER_PORT_OFFSET } from "../core/platform";
import { askOnce } from "./llm";

// The one model Life runs on the Mac instead of a provider (his decision of 11 Nov 2026): Qwen3.5-9B under llama.cpp
// describes his photos, so no image leaves the Mac. Two jobs: run llama-server while photos wait, and describe one
// image. The embedder (`core/embedder.ts`) is a different server: voice's `embedder` job.

/** What a row of the store says wrote it (`sources/photos/photos-descriptions.ts`). */
export const DESCRIBER_MODEL = "qwen3.5-9b-q4_k_m@llama.cpp";
const REVISION = "3885219b6810b007914f3a7950a8d1b469d598a5";
/** unsloth's GGUF of the model (Q4_K_M) and its vision projector, at a fixed revision. */
const FILES: Record<"model" | "projector", Pin & { name: string }> = {
  model: {
    name: "Qwen3.5-9B-Q4_K_M.gguf",
    sha256: "03b74727a860a56338e042c4420bb3f04b2fec5734175f4cb9fa853daf52b7e8",
    url: `https://huggingface.co/unsloth/Qwen3.5-9B-GGUF/resolve/${REVISION}/Qwen3.5-9B-Q4_K_M.gguf`,
  },
  projector: {
    name: "mmproj-F16.gguf",
    sha256: "f70dc3509053962b0d0d3ee8a7eacebf5d60aa560cad78254ae8698516ae029f",
    url: `https://huggingface.co/unsloth/Qwen3.5-9B-GGUF/resolve/${REVISION}/mmproj-F16.gguf`,
  },
};
const PORT = 47_616 + USER_PORT_OFFSET;
/** Loopback only, like the embedder: the image never leaves the Mac. */
const URL_BASE = `http://127.0.0.1:${PORT}`;
const START_TIMEOUT = 5 * MIN;
const STOP_GRACE_MS = 5000;

/** Stops a spawned describer process with SIGTERM, escalating to SIGKILL after `graceMs` so a hung server cannot block `watch.photos` forever. */
export async function stopDescriberProcess(
  proc: {
    exitCode: number | null;
    exited: Promise<number>;
    kill: (signal?: NodeJS.Signals | number) => void;
    signalCode?: NodeJS.Signals | number | null;
  },
  graceMs = STOP_GRACE_MS
): Promise<void> {
  if (
    proc.exitCode !== null ||
    (proc.signalCode !== undefined && proc.signalCode !== null)
  ) {
    await proc.exited;
    return;
  }
  try {
    proc.kill();
  } catch {
    // Process may have exited between the exitCode check and kill.
  }
  let graceTimer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = await Promise.race([
    proc.exited.then(() => false),
    new Promise<boolean>((resolve) => {
      graceTimer = setTimeout(() => resolve(true), graceMs);
      graceTimer.unref();
    }),
  ]);
  clearTimeout(graceTimer);
  if (!timedOut) {
    return;
  }
  try {
    proc.kill("SIGKILL");
  } catch {
    // Process may have exited as the grace timeout fired.
  }
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    proc.exited,
    new Promise<void>((resolve) => {
      killTimer = setTimeout(resolve, graceMs);
      killTimer.unref();
    }),
  ]);
  clearTimeout(killTimer);
}

/** One JPEG described through the model entry, using only the local vision transport. */
export const describeAt = (url: string, image: Uint8Array, prompt: string) =>
  askOnce({ kind: "local-photo", url, input: image, prompt });

const isUp = () =>
  fetch(`${URL_BASE}/health`).then(
    (r) => r.ok,
    () => false
  );

/** The server up, downloading the model first when this Mac has none: its describe function and its stop. */
export async function startDescriber() {
  const server = llamaServer();
  if (typeof server !== "string" || server === "") {
    throw new Error("llama-server is not installed (LIFE_LLAMA_SERVER)");
  }
  const [model, projector] = await Promise.all([
    download(FILES.model, join(MACHINE_DIR, "models", FILES.model.name)),
    download(
      FILES.projector,
      join(MACHINE_DIR, "models", FILES.projector.name)
    ),
  ]);
  // A server already on the port is a leftover (it holds the model's memory): fail loudly, never reuse it.
  if (await isUp()) {
    throw new Error(`something already answers on port ${PORT}`);
  }
  // Background priority: it runs for minutes beside his work.
  const proc = Bun.spawn(
    [
      "/usr/sbin/taskpolicy",
      "-b",
      server,
      "-m",
      model,
      "--mmproj",
      projector,
      "--host",
      "127.0.0.1",
      "--port",
      String(PORT),
      "-ngl",
      "99",
      "--parallel",
      "1",
      "-c",
      "4096",
    ],
    { env: cliEnv(), stderr: "ignore", stdout: "ignore", windowsHide: true }
  );
  // The watcher exits for new code mid-pass: the server must not outlive it.
  const kill = () => proc.kill();
  process.on("exit", kill);
  const stop = async () => {
    process.off("exit", kill);
    await stopDescriberProcess(proc);
  };
  try {
    const until = performance.now() + START_TIMEOUT;
    for (;;) {
      if (proc.exitCode !== null || performance.now() > until) {
        throw new Error("llama-server did not start");
      }
      if (await isUp()) {
        break;
      }
      await Bun.sleep(1000);
    }
  } catch (error) {
    await stop();
    throw error;
  }
  return {
    describe: (image: Uint8Array, prompt: string) =>
      describeAt(URL_BASE, image, prompt),
    stop,
  };
}
