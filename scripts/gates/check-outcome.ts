import { access, appendFile, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { iso, realTime, SECOND } from "@life/server/src/core/clock";
import { exec } from "@life/server/src/core/proc";
import { readCleanTree } from "./check-trees";

const LOGGER_TIMEOUT_MS = 3000;
const GATE_LABEL = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const GIT_TREE = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;
const LOGGER_APP_MARKERS = [
  "T3CODE_THREAD_ID",
  "T3_WORKFLOW_RUN_ID",
  "ANTIGRAVITY_AGENT",
  "ANTIGRAVITY_CONVERSATION_ID",
  "AGY_SESSION_ID",
  "CLAUDECODE",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_PROJECT_DIR",
  "CODEX_THREAD_ID",
  "CODEX_SANDBOX",
  "CODEX_CI",
  "OPENCODE",
  "OPENCODE_SESSION_ID",
  "PI_CODING_AGENT_DIR",
  "PI_SESSION",
];

const loggerEnv = (home: string): Record<string, string> => {
  // The logger only needs the home and the presence of app markers.
  const markers = LOGGER_APP_MARKERS.filter((key): boolean =>
    Boolean(Bun.env[key])
  );
  const env = Object.fromEntries(
    markers.map((key): [string, string] => [key, "1"])
  );
  env.HOME = home;
  return env;
};

const hasFile = async (path: string): Promise<boolean> => {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
};

const recordGateFailure = async (
  name: string,
  code: number,
  readTree: () => string | null
): Promise<void> => {
  try {
    const gate = name.replaceAll(" ", "-");
    const home = homedir();
    const logger = join(home, ".agents/skills/negative-technical-debt/log.ts");
    if (!(GATE_LABEL.test(gate) && (await hasFile(logger)))) {
      return;
    }
    const tree = readTree() ?? "";
    // Named first so the model-CLI gates don't mistake a bracketed execPath literal for a model call.
    const program = process.execPath;
    await exec(
      [
        program,
        "--no-env-file",
        logger,
        "--event",
        "gate",
        "--repo",
        "eric-edouard/life",
        "--gate",
        gate,
        "--code",
        String(code > 0 ? code : 1),
        "--tree",
        GIT_TREE.test(tree) ? tree : "dirty",
      ],
      {
        env: loggerEnv(home),
        timeout: LOGGER_TIMEOUT_MS,
      }
    );
  } catch {
    // Missing git metadata or a logger failure must leave the check's exit code intact.
  }
};

// One timing per decided step. Only failures go to the optional, installed work-on-code logger.
export const recordStepOutcome = async (
  name: string,
  code: number,
  startedAt: number,
  readTree: () => string | null = (): string | null => readCleanTree(".")
): Promise<void> => {
  try {
    await mkdir("derived/check", { recursive: true });
    await appendFile(
      "derived/check/timings.jsonl",
      `${JSON.stringify({ at: iso(realTime()), code, name, seconds: Number(((performance.now() - startedAt) / SECOND).toFixed(1)) })}\n`
    );
  } catch {
    // A timing write cannot change a step's outcome.
  }
  if (code !== 0) {
    await recordGateFailure(name, code, readTree);
  }
};

export const execAndRecord = async (
  name: string,
  cmd: string[],
  options: Parameters<typeof exec>[1] = {},
  readTree: () => string | null = (): string | null => readCleanTree(".")
): Promise<Awaited<ReturnType<typeof exec>>> => {
  const startedAt = performance.now();
  const res = await exec(cmd, options);
  await recordStepOutcome(name, res.code, startedAt, readTree);
  return res;
};
