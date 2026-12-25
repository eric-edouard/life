// One-command ship helper (`tools/promote.sh ship [vX.Y.0]`): validates the optional release tag, promotes `main`
// onto `production` without waiting for the 30-min cadence, and returns once `origin/production` includes the pinned
// `main` commit so `tools/promote.sh release [vX.Y.0]` can run immediately.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { clock, HOUR, SECOND } from "@life/server/src/core/clock";
import { gitOut } from "@life/server/src/core/git";
import { z } from "zod";

import { execSyncResult, parseScriptArgs } from "../shared/script-cli";

const MINOR_TAG_RE = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.0$/u;
const DEFAULT_POLL_MS = 30 * SECOND;
const DEFAULT_WAIT_MS = 4 * HOUR;
const FETCH_TIMEOUT_MS = 60 * SECOND;
const KICK_TIMEOUT_MS = 120 * SECOND;

const PromotionStateSchema = z.object({
  note: z.string().nullish(),
  phase: z.string().optional(),
});

interface ShipIo {
  fetchProduction: () => boolean;
  isPromoted: (target: string) => boolean;
  kickNow: () => void;
  log: (line: string) => void;
  now: () => number;
  readState: () => { note?: string; paused: boolean; phase: string };
  sleep: (ms: number) => Promise<void>;
}

interface ShipLimits {
  pollMs: number;
  waitMs: number;
}

const parseShipVersion = (args: string[]): string | undefined => {
  if (args.length > 1) {
    throw new Error("usage: tools/promote.sh ship [vX.Y.0]");
  }
  const version = args[0];
  if (version !== undefined && !MINOR_TAG_RE.test(version)) {
    throw new Error(`Expected a public release tag vX.Y.0, got "${version}"`);
  }
  return version;
};

const waitForPromotionToInclude = async (
  io: ShipIo,
  target: string,
  limits: ShipLimits = { pollMs: DEFAULT_POLL_MS, waitMs: DEFAULT_WAIT_MS }
): Promise<void> => {
  const deadline = io.now() + limits.waitMs;
  let lastPhase = "";
  for (;;) {
    io.fetchProduction();
    if (io.isPromoted(target)) {
      io.log(`production now includes ${target.slice(0, 12)}.`);
      return;
    }
    const state = io.readState();
    if (state.paused) {
      throw new Error(
        "Promotion is paused; resume with tools/promote.sh resume promotion"
      );
    }
    if (state.phase === "escalated") {
      throw new Error(
        `Promotion escalated (${state.note ?? "see tools/promote.sh status"}); fix and run tools/promote.sh resume promotion`
      );
    }
    if (state.phase === "idle") {
      io.log(
        `Promotion idle while awaiting ${target.slice(0, 12)}; kicking promote.sh now.`
      );
      io.kickNow();
    } else if (state.phase !== lastPhase) {
      io.log(
        `Waiting on promotion (${state.phase}) for ${target.slice(0, 12)}...`
      );
    }
    lastPhase = state.phase;
    if (io.now() >= deadline) {
      throw new Error(
        `Timed out waiting for origin/production to include ${target.slice(0, 12)} (phase: ${state.phase})`
      );
    }
    await io.sleep(limits.pollMs);
  }
};

const readPromotionState = (
  common: string
): { note?: string; paused: boolean; phase: string } => {
  const paused = existsSync(join(common, "life-promotion-paused"));
  const statePath = join(common, "life-promotion.json");
  if (!existsSync(statePath)) {
    return { paused, phase: "idle" };
  }
  try {
    const parsed = PromotionStateSchema.parse(
      JSON.parse(readFileSync(statePath, "utf8"))
    );
    return {
      note: parsed.note ?? undefined,
      paused,
      phase: parsed.phase ?? "idle",
    };
  } catch {
    return { paused, phase: "unknown" };
  }
};

const realShipIo = (repo: string, common: string, runner: string): ShipIo => ({
  fetchProduction: (): boolean =>
    execSyncResult(
      [
        "git",
        "-C",
        repo,
        "fetch",
        "-q",
        "origin",
        "+refs/heads/production:refs/remotes/origin/production",
      ],
      { timeout: FETCH_TIMEOUT_MS }
    ).code === 0,
  isPromoted: (target: string): boolean =>
    execSyncResult(
      [
        "git",
        "-C",
        repo,
        "merge-base",
        "--is-ancestor",
        target,
        "refs/remotes/origin/production",
      ],
      { timeout: FETCH_TIMEOUT_MS }
    ).code === 0,
  kickNow: (): void => {
    execSyncResult(["/bin/zsh", runner, "now"], { timeout: KICK_TIMEOUT_MS });
  },
  log: (line: string): void => {
    process.stdout.write(`${line}\n`);
  },
  now: (): number => clock().getTime(),
  readState: () => readPromotionState(common),
  sleep: (ms: number): Promise<void> => Bun.sleep(ms),
});

if (import.meta.main) {
  const { positionals, values } = parseScriptArgs({
    allowPositionals: true,
    options: {
      repo: { type: "string" },
      runner: { type: "string" },
    },
    usage:
      "usage: bun scripts/release/release-ship.ts wait [--repo <path>] [--runner <promote.sh>] [vX.Y.0]",
  });
  const [action, ...rest] = positionals;
  if (action !== "wait") {
    throw new Error(
      "usage: bun scripts/release/release-ship.ts wait [--repo <path>] [--runner <promote.sh>] [vX.Y.0]"
    );
  }
  parseShipVersion(rest);
  const repo = values.repo ?? ".";
  const runner = values.runner ?? join(repo, "tools/promote.sh");
  const common = gitOut(repo, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]);
  const fetched = execSyncResult(
    [
      "git",
      "-C",
      repo,
      "fetch",
      "-q",
      "origin",
      "+refs/heads/main:refs/remotes/origin/main",
      "+refs/heads/production:refs/remotes/origin/production",
    ],
    { timeout: FETCH_TIMEOUT_MS }
  );
  if (fetched.code !== 0) {
    throw new Error(
      `Could not fetch origin/main and origin/production: ${fetched.stderr.trim()}`
    );
  }
  const target = gitOut(repo, ["rev-parse", "refs/remotes/origin/main"]);
  await waitForPromotionToInclude(realShipIo(repo, common, runner), target);
}

export type { ShipIo, ShipLimits };
export { parseShipVersion, waitForPromotionToInclude };
