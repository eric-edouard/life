// Local wake-word retraining on configured Macs and Windows PCs.
//
// Deterministic guardrails around offline retraining:
// - Windows requires absolute paths to a provisioned Python environment.
// - Runs only when `assessWakeDrift().status === "drifted"`, dataset watermark changed since
//   the last attempt, no run is in flight, and on Mac, 1-min load avg < 12.
// - Extracts temporary local WAV clips (rechecking quiet ranges + continuous mapping),
//   invokes the offline trainer + strict holdout gate, and always cleans up scratch WAVs.
// - Persists non-sensitive status to `LIFE_STATE_DIR/wake-eval/flywheel-state.json` for `GET /status`.

import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { loadavg } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";

import { clock } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";
import { z } from "zod";

import { activeWakeModelPath, wakeStateDirOf } from "../routes/wake-model";
import type { Config } from "../services";
import type { AudioStore } from "../store/index";
import { cleanupFlywheelWork, extractWakeClips } from "./clips";
import { assessWakeDrift } from "./drift";
import type { WakeDriftAssessment } from "./drift";
import { countSeedWavs, seedsDirOf } from "./seeds";

const MAX_MAC_LOAD_1M = 12;
const RETRAIN_COOLDOWN_MS = 30 * 60_000;
const TRAINER_TIMEOUT_MS = 15 * 60_000;
const MIN_INDEPENDENT_HOLDOUT = 15;

const trainerResultZ = z.object({
  holdoutPositives: z.number().optional(),
  missing: z.array(z.string()).optional(),
  ok: z.boolean(),
  promotedSha: z.string().optional(),
  rejectionReason: z.string().optional(),
  requiredHoldoutPositives: z.number().optional(),
  status: z.enum(["holdout_collecting", "promoted", "rejected", "unavailable"]),
});

export type FlywheelOutcome =
  | "holdout_collecting"
  | "idle"
  | "promoted"
  | "rejected"
  | "running"
  | "unavailable"
  | "unsupported_platform";

export interface FlywheelState {
  holdoutPositives: number;
  lastAttemptAt: string | null;
  lastWatermark: string | null;
  missingPrerequisites: string[];
  outcome: FlywheelOutcome;
  promotedSha: string | null;
  rejectionReason: string | null;
  requiredHoldoutPositives: number;
}

export interface TrainerResult {
  holdoutPositives?: number;
  missing?: string[];
  ok: boolean;
  promotedSha?: string;
  rejectionReason?: string;
  requiredHoldoutPositives?: number;
  status: "holdout_collecting" | "promoted" | "rejected" | "unavailable";
}

export interface FlywheelDeps {
  audio: AudioStore;
  config: Pick<Config, "WAKE_MODEL_PATH" | "WAKE_MODEL_THRESHOLD">;
  db: Db;
  getLoadAvg1m?: () => number;
  platform?: NodeJS.Platform;
  pythonBin?: string;
  runTrainer?: (args: {
    activeModelPath: string;
    clipsManifestPath: string;
    deployedAt: string | null;
    stateDir: string;
    threshold: number;
  }) => Promise<TrainerResult>;
  scriptPath?: string;
  stateDir?: string;
}

const DEFAULT_STATE: FlywheelState = {
  holdoutPositives: 0,
  lastAttemptAt: null,
  lastWatermark: null,
  missingPrerequisites: [],
  outcome: "idle",
  promotedSha: null,
  rejectionReason: null,
  requiredHoldoutPositives: MIN_INDEPENDENT_HOLDOUT,
};

export function defaultScriptPath(platform = process.platform): string | null {
  if (platform === "win32") {
    const script = join(
      dirname(process.execPath),
      "resources",
      "retrain-wake-model.py"
    );
    return existsSync(script) ? script : null;
  }
  const envPath = process.env.WAKE_RETRAIN_SCRIPT;
  if (envPath !== undefined && envPath !== "" && existsSync(envPath)) {
    return envPath;
  }
  // Packaged Life.app (Contents/Helpers/voice-server -> Contents/Resources/retrain-wake-model.py)
  // and repo checkout paths.
  const execDir = dirname(process.execPath);
  const here = import.meta.dirname;
  const candidates = [
    resolve(execDir, "../Resources/retrain-wake-model.py"),
    join(execDir, "retrain-wake-model.py"),
    resolve(here, "../../../../scripts/voice/retrain-wake-model.py"),
    resolve(process.cwd(), "scripts/voice/retrain-wake-model.py"),
  ];
  for (const c of candidates) {
    if (existsSync(c)) {
      return c;
    }
  }
  return null;
}

export function defaultPythonBin(
  stateDir?: string,
  platform = process.platform
): string | null {
  const venvPython =
    stateDir !== undefined && stateDir !== ""
      ? join(
          stateDir,
          "wake-eval",
          ".venv",
          ...(platform === "win32"
            ? ["Scripts", "python.exe"]
            : ["bin", "python"])
        )
      : undefined;
  if (platform === "win32") {
    const bin = process.env.WAKE_RETRAIN_PYTHON ?? venvPython;
    return bin !== undefined && bin !== "" && isAbsolute(bin) && existsSync(bin)
      ? bin
      : null;
  }
  const candidates = [
    process.env.WAKE_RETRAIN_PYTHON,
    venvPython,
    "/opt/homebrew/bin/python3",
    "/usr/local/bin/python3",
    "/Library/Frameworks/Python.framework/Versions/3.11/bin/python3",
    "/usr/bin/python3",
  ].filter((c): c is string => Boolean(c));
  for (const bin of candidates) {
    if (existsSync(bin)) {
      return bin;
    }
  }
  return null;
}

export function watermarkOf(assessment: WakeDriftAssessment): string {
  const { activeModelSha, threshold, window } = assessment.status;
  const all = [
    ...assessment.examples.tp,
    ...assessment.examples.fn,
    ...assessment.examples.fp,
  ];
  const latestMs = all.reduce((m, e) => Math.max(m, e.captureEndMs), 0);
  return `${activeModelSha ?? "none"}:${threshold}:${window.tp}:${window.fp}:${window.fn}:${latestMs}`;
}

function readState(statePath: string): FlywheelState {
  if (!existsSync(statePath)) {
    return { ...DEFAULT_STATE };
  }
  try {
    const raw = JSON.parse(readFileSync(statePath, "utf-8")) as unknown;
    if (raw === null || typeof raw !== "object") {
      return { ...DEFAULT_STATE };
    }
    const partial = raw as Partial<FlywheelState>;
    return { ...DEFAULT_STATE, ...partial };
  } catch {
    return { ...DEFAULT_STATE };
  }
}

function writeStateAtomic(statePath: string, state: FlywheelState): void {
  mkdirSync(dirname(statePath), { recursive: true });
  const tmp = `${statePath}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, "utf-8");
  renameSync(tmp, statePath);
}

function spawnTrainer(
  pythonBin: string,
  scriptPath: string,
  args: {
    activeModelPath: string;
    clipsManifestPath: string;
    deployedAt: string | null;
    stateDir: string;
    threshold: number;
  }
): Promise<TrainerResult> {
  return new Promise((resolvePromise) => {
    const cliArgs = [
      scriptPath,
      "--state-dir",
      args.stateDir,
      "--active-model",
      args.activeModelPath,
      "--clips-manifest",
      args.clipsManifestPath,
      "--threshold",
      String(args.threshold),
    ];
    if (args.deployedAt !== null && args.deployedAt !== "") {
      cliArgs.push("--deployed-at", args.deployedAt);
    }
    const child = spawn(pythonBin, cliArgs, {
      env: {
        ...process.env,
        DO_NOT_TRACK: "1",
        HF_HUB_OFFLINE: "1",
        OMP_NUM_THREADS: "4",
        TORCH_NUM_THREADS: "4",
        TRANSFORMERS_OFFLINE: "1",
      },
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
    }, TRAINER_TIMEOUT_MS);

    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf-8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf-8");
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      resolvePromise({
        missing: [err.message],
        ok: false,
        status: "unavailable",
      });
    });
    child.on("close", () => {
      clearTimeout(timer);
      const lastLine = stdout.trim().split("\n").at(-1) ?? "";
      try {
        const parsed = trainerResultZ.parse(JSON.parse(lastLine) as unknown);
        resolvePromise(parsed);
      } catch {
        resolvePromise({
          ok: false,
          rejectionReason:
            stderr.trim().slice(0, 300) || "trainer exited without JSON output",
          status: "rejected",
        });
      }
    });
  });
}

export interface WakeFlywheel {
  state: () => FlywheelState;
  tick: (assessment?: WakeDriftAssessment) => Promise<FlywheelState>;
}

export function createWakeFlywheel(deps: FlywheelDeps): WakeFlywheel {
  const platform = deps.platform ?? process.platform;
  const stateDir = deps.stateDir ?? wakeStateDirOf(platform);
  const supported = platform === "darwin" || platform === "win32";
  if (
    !supported ||
    stateDir === null ||
    stateDir === "" ||
    !isAbsolute(stateDir)
  ) {
    const state = (): FlywheelState => ({
      ...DEFAULT_STATE,
      outcome: supported ? "unavailable" : "unsupported_platform",
      missingPrerequisites: supported ? ["state_dir"] : [],
    });
    return { state, tick: () => Promise.resolve(state()) };
  }
  const evalDir = join(stateDir, "wake-eval");
  const workRoot = join(evalDir, "flywheel-work");
  const statePath = join(evalDir, "flywheel-state.json");

  // Always clean up any orphaned temp WAVs from an earlier crash/restart.
  cleanupFlywheelWork(workRoot);

  let running = false;
  let lastTickMs = 0;
  let current = readState(statePath);

  return {
    state: () => current,
    async tick(provided?: WakeDriftAssessment): Promise<FlywheelState> {
      if (running) {
        return current;
      }

      const now = clock();
      if (
        !provided &&
        lastTickMs > 0 &&
        now.getTime() - lastTickMs < RETRAIN_COOLDOWN_MS
      ) {
        return current;
      }
      lastTickMs = now.getTime();

      const assessment = provided ?? assessWakeDrift(deps.db, deps.config);
      if (assessment.status.status !== "drifted") {
        return current;
      }

      // An additional confirmed sample changes the training set even if drift is unchanged.
      const watermark = `${watermarkOf(assessment)}:${countSeedWavs(seedsDirOf(stateDir))}`;
      if (current.lastWatermark === watermark) {
        return current;
      }

      const load1m = (deps.getLoadAvg1m ?? (() => loadavg()[0] ?? 0))();
      if (load1m >= MAX_MAC_LOAD_1M) {
        return current;
      }

      const activeModelPath = activeWakeModelPath(deps.config);
      const pythonBin = deps.pythonBin ?? defaultPythonBin(stateDir, platform);
      const scriptPath = deps.scriptPath ?? defaultScriptPath(platform);
      const missing: string[] = [];
      if (activeModelPath === null || activeModelPath === "") {
        missing.push("active_model");
      }
      if (!deps.runTrainer) {
        if (pythonBin === null || pythonBin === "") {
          missing.push("python3");
        }
        if (scriptPath === null || scriptPath === "") {
          missing.push("retrain_script");
        }
      }
      if (missing.length > 0) {
        // Recoverable prerequisite failure: do NOT consume lastWatermark so repairing retries after cooldown.
        current = {
          ...current,
          lastAttemptAt: now.toISOString(),
          missingPrerequisites: missing,
          outcome: "unavailable",
          rejectionReason: null,
        };
        writeStateAtomic(statePath, current);
        return current;
      }

      running = true;
      current = {
        ...current,
        lastAttemptAt: now.toISOString(),
        missingPrerequisites: [],
        outcome: "running",
      };

      const runDir = join(workRoot, `run-${now.getTime()}`);
      try {
        const examples = [
          ...assessment.examples.tp,
          ...assessment.examples.fn,
          ...assessment.examples.fp,
        ];
        const { extracted } = await extractWakeClips(
          deps.db,
          deps.audio,
          examples,
          runDir
        );
        const clipsManifestPath = join(runDir, "clips.json");
        mkdirSync(runDir, { recursive: true });
        writeFileSync(
          clipsManifestPath,
          JSON.stringify(extracted, null, 2),
          "utf-8"
        );

        const result = deps.runTrainer
          ? await deps.runTrainer({
              activeModelPath: activeModelPath!,
              clipsManifestPath,
              deployedAt: assessment.status.baseline.deployedAt,
              stateDir,
              threshold: assessment.status.threshold,
            })
          : await spawnTrainer(pythonBin!, scriptPath!, {
              activeModelPath: activeModelPath!,
              clipsManifestPath,
              deployedAt: assessment.status.baseline.deployedAt,
              stateDir,
              threshold: assessment.status.threshold,
            });

        // Only consume the watermark on terminal outcomes; recoverable failures retry after cooldown.
        const isTerminal =
          result.ok &&
          (result.status === "promoted" ||
            result.status === "rejected" ||
            result.status === "holdout_collecting");
        current = {
          holdoutPositives: result.holdoutPositives ?? current.holdoutPositives,
          lastAttemptAt: now.toISOString(),
          lastWatermark: isTerminal ? watermark : current.lastWatermark,
          missingPrerequisites: result.missing ?? [],
          outcome: result.status,
          promotedSha: result.promotedSha ?? current.promotedSha,
          rejectionReason: result.rejectionReason ?? null,
          requiredHoldoutPositives:
            result.requiredHoldoutPositives ?? MIN_INDEPENDENT_HOLDOUT,
        };
        writeStateAtomic(statePath, current);
        return current;
      } finally {
        cleanupFlywheelWork(workRoot);
        running = false;
      }
    },
  };
}
