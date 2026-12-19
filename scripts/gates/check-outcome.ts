import {
  appendFile,
  lstat,
  mkdir,
  realpath,
  rename,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

import { iso, realTime, SECOND } from "@life/server/src/core/clock";
import { sha256Hex } from "@life/server/src/core/hash";
import { exec } from "@life/server/src/core/proc";

import { readCleanTree } from "./check-trees";

const GATE_LABEL = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const GIT_TREE = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;
const OWNER_PERMISSIONS = 0o1000;
const PRIVATE_DIR = 0o700;
const PRIVATE_FILE = 0o600;
const REPO = "eric-edouard/life";
const V2_VERSION = 2;

type LifecycleScope =
  | "default"
  | "full"
  | "light_lane"
  | "non_production"
  | "reuse"
  | "scoped"
  | "unknown";
type LifecycleLane = "heavy" | "landing" | "light" | "local" | "preflight";
type StepKind = "build" | "eval" | "gate" | "other" | "preflight" | "test";
type FinishResult =
  | "aborted"
  | "failed"
  | "incomplete"
  | "passed"
  | "preflight_failed"
  | "reused";
type Adjudication = "accepted" | "bypassed" | "rejected" | "reused" | "unknown";

interface ActiveAttempt {
  attemptId: string;
  checkoutKey: string;
  hasExecutedTests: boolean;
  isPreflight: boolean;
  lane: LifecycleLane;
  revision: string;
  scope: LifecycleScope;
  startedMs: number;
}

let activeAttempt: ActiveAttempt | undefined;

const isReady = async (dir: string): Promise<boolean> => {
  const stat = await lstat(dir);
  return (
    stat.isDirectory() &&
    stat.uid === process.getuid?.() &&
    stat.mode % OWNER_PERMISSIONS === PRIVATE_DIR &&
    (await realpath(dir)) === dir
  );
};

const publish = async (
  dir: string,
  id: string,
  data: string
): Promise<void> => {
  const temp = join(dir, `${id}.tmp`);
  await writeFile(temp, data, { flag: "wx", mode: PRIVATE_FILE });
  await rename(temp, join(dir, `${id}.json`));
};

const formatRevision = (tree: string | null): string =>
  tree !== null && GIT_TREE.test(tree) ? tree : "dirty";

const publishV2 = async (
  payload: Record<string, unknown> & { id: string }
): Promise<void> => {
  const dir = join(
    homedir(),
    ".local/share/agent-config/tracking/outbox-v2/life"
  );
  try {
    if (await isReady(dir)) {
      await publish(dir, payload.id, JSON.stringify(payload));
    }
  } catch {
    // Telemetry availability cannot change a check's result.
  }
};

const classifyStepKind = (gate: string, isPreflight: boolean): StepKind => {
  if (isPreflight) {
    return "preflight";
  }
  if (gate.includes("eval")) {
    return "eval";
  }
  if (gate === "test" || gate.endsWith("-test") || gate.includes("tests")) {
    return "test";
  }
  return gate === "xcodebuild" ? "build" : "gate";
};

const recordV2Step = async (
  timing: { at: string; code: number; seconds: number },
  gate: string,
  revision: string
): Promise<void> => {
  if (!(activeAttempt && GATE_LABEL.test(gate))) {
    return;
  }
  const stepKind = classifyStepKind(gate, activeAttempt.isPreflight);
  const isTestStepKind = stepKind === "test";
  if (isTestStepKind) {
    activeAttempt.hasExecutedTests = true;
  }
  await publishV2({
    at: timing.at,
    attemptId: activeAttempt.attemptId,
    checkoutKey: activeAttempt.checkoutKey,
    code: timing.code,
    durationSeconds: timing.seconds,
    eventKind: "step",
    executedTests: isTestStepKind,
    id: crypto.randomUUID(),
    kind: "check_lifecycle",
    lane: activeAttempt.isPreflight ? "preflight" : activeAttempt.lane,
    repo: REPO,
    revision,
    scope: activeAttempt.scope,
    source: "check",
    stepKind,
    stepName: gate,
    version: V2_VERSION,
  });
};

// The optional tracker provisions this private directory. No subprocess, command
// output, user paths or credentials cross the check boundary.
const recordGate = async (
  timing: { at: string; name: string; code: number; seconds: number },
  readTree: () => string | null
): Promise<void> => {
  const dir = join(homedir(), ".local/share/agent-config/tracking/outbox/life");
  const gate = timing.name.replaceAll(" ", "-");
  const revision = formatRevision(readTree());
  try {
    if (GATE_LABEL.test(gate) && (await isReady(dir))) {
      const id = crypto.randomUUID();
      const entry = {
        at: timing.at,
        code: timing.code,
        id,
        phases: { [gate]: timing.seconds },
        repo: REPO,
        revision,
        source: "gate",
      };
      await publish(dir, id, JSON.stringify(entry));
    }
  } catch {
    // Tracking availability cannot change a check's result.
  }
  await recordV2Step(timing, gate, revision);
};

type CheckStage = "non-production" | "preflight" | "wave";

type OutcomeTarget =
  | (() => string | null)
  | { readTree?: () => string | null; stage?: CheckStage };

const resolveOutcomeTarget = (
  target: OutcomeTarget | undefined,
  defaultStage: CheckStage
): { readTree: () => string | null; stage: CheckStage } => {
  if (typeof target === "function") {
    return { readTree: target, stage: defaultStage };
  }
  return {
    readTree: target?.readTree ?? ((): string | null => readCleanTree(".")),
    stage: target?.stage ?? defaultStage,
  };
};

/** Starts a v2 check lifecycle attempt before preflight when the private v2 outbox exists. */
export const beginCheckAttempt = async (options: {
  isPreflight?: boolean;
  lane: LifecycleLane;
  revision: string | null;
  scope: LifecycleScope;
}): Promise<string> => {
  const attemptId = crypto.randomUUID();
  const checkoutKey = sha256Hex(process.cwd());
  const revision = formatRevision(options.revision);
  activeAttempt = {
    attemptId,
    checkoutKey,
    hasExecutedTests: false,
    isPreflight: options.isPreflight ?? options.lane === "preflight",
    lane: options.lane,
    revision,
    scope: options.scope,
    startedMs: performance.now(),
  };
  await publishV2({
    at: iso(realTime()),
    attemptId,
    checkoutKey,
    eventKind: "start",
    id: crypto.randomUUID(),
    kind: "check_lifecycle",
    lane: options.lane,
    repo: REPO,
    reusedProof: options.scope === "reuse",
    revision,
    scope: options.scope,
    source: "check",
    version: V2_VERSION,
  });
  return attemptId;
};

/** Transitions the active attempt out of preflight once the main check wave begins. */
export const markCheckWaveStarted = (lane: LifecycleLane): void => {
  if (activeAttempt) {
    activeAttempt.isPreflight = false;
    activeAttempt.lane = lane;
  }
};

/** Finishes the active v2 check lifecycle attempt with its own immutable event UUID. */
export const finishCheckAttempt = async (options: {
  adjudication: Adjudication;
  code: number;
  hasExecutedTests?: boolean;
  isReusedProof?: boolean;
  lane?: LifecycleLane;
  result: FinishResult;
  revision?: string | null;
  scope?: LifecycleScope;
}): Promise<void> => {
  const attempt = activeAttempt;
  if (!attempt) {
    return;
  }
  activeAttempt = undefined;
  const totalSeconds = Number(
    ((performance.now() - attempt.startedMs) / SECOND).toFixed(1)
  );
  await publishV2({
    adjudication: options.adjudication,
    at: iso(realTime()),
    attemptId: attempt.attemptId,
    checkoutKey: attempt.checkoutKey,
    code: options.code,
    eventKind: "finish",
    executedTests: options.hasExecutedTests ?? attempt.hasExecutedTests,
    id: crypto.randomUUID(),
    kind: "check_lifecycle",
    lane: options.lane ?? attempt.lane,
    repo: REPO,
    result: options.result,
    reusedProof: options.isReusedProof ?? options.result === "reused",
    revision:
      options.revision === undefined
        ? attempt.revision
        : formatRevision(options.revision),
    scope: options.scope ?? attempt.scope,
    source: "check",
    totalSeconds,
    version: V2_VERSION,
  });
};

export const recordStepOutcome = async (
  name: string,
  code: number,
  startedAt: number,
  target?: OutcomeTarget
): Promise<void> => {
  const { readTree, stage } = resolveOutcomeTarget(target, "wave");
  const timing = {
    at: iso(realTime()),
    code,
    name,
    seconds: Number(((performance.now() - startedAt) / SECOND).toFixed(1)),
    stage,
  };
  try {
    await mkdir("derived/check", { recursive: true });
    await appendFile(
      "derived/check/timings.jsonl",
      `${JSON.stringify(timing)}\n`
    );
  } catch {
    // A timing write cannot change a step's outcome.
  }
  await recordGate(timing, readTree);
};

export const execAndRecord = async (
  name: string,
  cmd: string[],
  options: Parameters<typeof exec>[1] = {},
  target?: OutcomeTarget
): Promise<Awaited<ReturnType<typeof exec>>> => {
  const resolved = resolveOutcomeTarget(target, "preflight");
  const startedAt = performance.now();
  const res = await exec(cmd, options);
  await recordStepOutcome(name, res.code, startedAt, resolved);
  return res;
};

export type { CheckStage };
