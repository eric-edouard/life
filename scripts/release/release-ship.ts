// One-command ship helper (`tools/promote.sh ship [vX.Y.0]`): validates the optional release tag, promotes `main`
// onto `production` without waiting for the 30-min cadence, and returns once `origin/production` includes the pinned
// `main` commit so `tools/promote.sh release [vX.Y.0]` can run immediately.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { clock, HOUR, SECOND } from "@life/server/src/core/clock";
import { gitOut } from "@life/server/src/core/git";
import { z } from "zod";

import { execSyncResult, parseScriptArgs } from "../shared/script-cli";
import type { SpeculativeRelease } from "./release-cut-state";
import { clearSpeculative, readSpeculative } from "./release-cut-state";
import { parseOnly } from "./release-only";

const MINOR_TAG_RE = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.0$/u;
const COMMIT_RE = /^[0-9a-f]{40}$/u;
const DEFAULT_POLL_MS = 30 * SECOND;
const DEFAULT_WAIT_MS = 4 * HOUR;
const FETCH_TIMEOUT_MS = 60 * SECOND;
const KICK_TIMEOUT_MS = 120 * SECOND;
const SPECULATIVE_TIMEOUT_MS = 120 * SECOND;

const PromotionStateSchema = z.object({
  approved: z
    .object({
      candidate: z.string().optional(),
      tokenHash: z.string().optional(),
    })
    .optional(),
  candidate: z.string().nullish(),
  note: z.string().nullish(),
  phase: z.string().optional(),
});

interface PromotionShipState {
  approvedCandidate?: string;
  approvedReceiptHash?: string;
  candidate?: string;
  note?: string;
  paused: boolean;
  phase: string;
}

interface SpeculativeStartOutcome {
  intendedVersion: string;
  rcTag: string;
  reusedExisting: boolean;
}

interface ShipIo {
  clearSpeculative?: () => Promise<void>;
  fetchProduction: () => boolean;
  isPromoted: (target: string) => boolean;
  kickNow: () => void;
  log: (line: string) => void;
  now: () => number;
  readSpeculative?: () => Promise<SpeculativeRelease | undefined>;
  readState: () => PromotionShipState;
  sleep: (ms: number) => Promise<void>;
  startSpeculative?: (args: {
    candidate: string;
    verifierReceiptHash?: string;
    version?: string;
  }) => Promise<SpeculativeStartOutcome>;
  startSpeculativeApproval?: (args: {
    candidate: string;
    rcTag: string;
    version: string;
  }) => void;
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

const reconcileSpeculativeForHosted = async (
  io: ShipIo,
  state: PromotionShipState,
  version: string | undefined,
  startedFor: { candidate: string; rcTag: string } | undefined
): Promise<{ candidate: string; rcTag: string } | undefined> => {
  const candidate = state.candidate;
  if (candidate === undefined || !COMMIT_RE.test(candidate)) {
    return startedFor;
  }
  const existing = await io.readSpeculative?.();
  if (existing !== undefined && existing.candidate !== candidate) {
    io.log(
      `Candidate changed (${existing.candidate.slice(0, 8)} -> ${candidate.slice(0, 8)}); clearing superseded speculative state.`
    );
    await io.clearSpeculative?.();
  }
  if (startedFor?.candidate === candidate) {
    return startedFor;
  }
  if (io.startSpeculative === undefined) {
    return startedFor;
  }
  const verifierReceiptHash =
    state.approvedCandidate === candidate &&
    state.approvedReceiptHash !== undefined
      ? state.approvedReceiptHash
      : "none";
  try {
    const outcome = await io.startSpeculative({
      candidate,
      verifierReceiptHash,
      version,
    });
    io.log(
      outcome.reusedExisting
        ? `Reconciled existing speculative signing ${outcome.rcTag} for ${outcome.intendedVersion} on ${candidate.slice(0, 12)}.`
        : `Started speculative signing ${outcome.rcTag} for ${outcome.intendedVersion} on ${candidate.slice(0, 12)}.`
    );
    io.startSpeculativeApproval?.({
      candidate,
      rcTag: outcome.rcTag,
      version: outcome.intendedVersion,
    });
    return { candidate, rcTag: outcome.rcTag };
  } catch (error: unknown) {
    io.log(
      `Speculative signing skipped (will fall back to normal post-promotion release): ${error instanceof Error ? error.message : String(error)}`
    );
    return startedFor;
  }
};

const waitForPromotionToInclude = async (
  io: ShipIo,
  target: string,
  limits: ShipLimits = { pollMs: DEFAULT_POLL_MS, waitMs: DEFAULT_WAIT_MS },
  version?: string
): Promise<void> => {
  const deadline = io.now() + limits.waitMs;
  let lastPhase = "";
  let speculativeStarted: { candidate: string; rcTag: string } | undefined;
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
    if (state.phase === "hosted") {
      speculativeStarted = await reconcileSpeculativeForHosted(
        io,
        state,
        version,
        speculativeStarted
      );
    } else if (state.phase === "repairing") {
      const existing = await io.readSpeculative?.();
      if (
        existing !== undefined &&
        state.candidate !== undefined &&
        existing.candidate !== state.candidate
      ) {
        await io.clearSpeculative?.();
        speculativeStarted = undefined;
      }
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

const readPromotionState = (common: string): PromotionShipState => {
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
      approvedCandidate: parsed.approved?.candidate,
      approvedReceiptHash: parsed.approved?.tokenHash,
      candidate: parsed.candidate ?? undefined,
      note: parsed.note ?? undefined,
      paused,
      phase: parsed.phase ?? "idle",
    };
  } catch {
    return { paused, phase: "unknown" };
  }
};

const realShipIo = (repo: string, common: string, runner: string): ShipIo => {
  const root = join(import.meta.dir, "../..");
  return {
    clearSpeculative: () => clearSpeculative(common),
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
    readSpeculative: () => readSpeculative(common),
    readState: () => readPromotionState(common),
    sleep: (ms: number): Promise<void> => Bun.sleep(ms),
    startSpeculative: ({ candidate, verifierReceiptHash, version }) => {
      execSyncResult(["git", "-C", repo, "fetch", "-q", "origin", "--tags"], {
        timeout: FETCH_TIMEOUT_MS,
      });
      const args = [
        "bun",
        join(root, "scripts/release/release-cut.ts"),
        "start-speculative",
        "--candidate",
        candidate,
        "--verifier-receipt",
        verifierReceiptHash ?? "none",
      ];
      if (version !== undefined) {
        args.push(version);
      }
      const res = execSyncResult(args, {
        cwd: repo,
        timeout: SPECULATIVE_TIMEOUT_MS,
      });
      if (res.code !== 0) {
        throw new Error(
          res.stderr.trim() || res.stdout.trim() || "start-speculative failed"
        );
      }
      const parsed = z
        .object({
          intendedVersion: z.string(),
          rcTag: z.string(),
          reusedExisting: z.boolean(),
        })
        .parse(JSON.parse(res.stdout.trim()));
      return Promise.resolve(parsed);
    },
    startSpeculativeApproval: ({ candidate, rcTag, version }) => {
      const child = Bun.spawn(
        [
          "bun",
          join(root, "scripts/release/release-run.ts"),
          "approve-speculative",
          rcTag,
          "--candidate",
          candidate,
          "--version",
          version,
        ],
        {
          cwd: repo,
          stderr: "inherit",
          stdin: "ignore",
          stdout: "inherit",
        }
      );
      child.unref();
    },
  };
};

if (import.meta.main) {
  const { positionals, values } = parseScriptArgs({
    allowPositionals: true,
    options: {
      only: { type: "string" },
      repo: { type: "string" },
      runner: { type: "string" },
    },
    usage:
      "usage: bun scripts/release/release-ship.ts wait [--repo <path>] [--runner <promote.sh>] [--only host|mobile] [vX.Y.0]",
  });
  const [action, ...rest] = positionals;
  if (action !== "wait") {
    throw new Error(
      "usage: bun scripts/release/release-ship.ts wait [--repo <path>] [--runner <promote.sh>] [--only host|mobile] [vX.Y.0]"
    );
  }
  const version = parseShipVersion(rest);
  const only = parseOnly(values.only);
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
  const io = realShipIo(repo, common, runner);
  await waitForPromotionToInclude(
    // Early signing covers every platform: a release of one side alone waits for promotion instead.
    only === undefined ? io : { ...io, startSpeculative: undefined },
    target,
    undefined,
    version
  );
}

export type { PromotionShipState, ShipIo, ShipLimits, SpeculativeStartOutcome };
export { parseShipVersion, waitForPromotionToInclude };
