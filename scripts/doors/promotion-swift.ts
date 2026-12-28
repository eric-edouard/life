// The owner's own build Mac answers for a promotion's Swift checks when GitHub gave them no Mac (his yes, 28 Dec 2026):
//   bun scripts/doors/promotion-swift.ts needs-worker | run
// LIFE_PROMOTION_SWIFT is a private executable outside this repository, run as `<command> <candidate>` in a clean detached
// checkout of that commit: it runs `bun scripts/gates/hosted-check.ts apple`, whole, under an account that holds none of
// the owner's data or credentials, and passes its output and exit code back. Only a pass counts, for that exact commit,
// and only while GitHub's own job never started (`settleStarvedSwift` in promotion-run.ts). Anything else is GitHub's to
// answer, as before. `tools/promote.sh` starts the worker beside the step, so the promoter never waits on it.
import { realpathSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";

import { clock } from "@life/server/src/core/clock";
import { z } from "zod";

import { hostedGroups } from "../gates/hosted-check";
import { parseScriptArgs } from "../shared/script-cli";
import { candidateEnvOf, commandOf, readCommonDir } from "./promotion-io";
import type { PromotionState } from "./promotion-state";
import { evidenceDirOf, readState } from "./promotion-state";

const MINUTE = 60_000;
const WAIT_MINUTES = 60;
/** How long the promoter waits for the owner's Mac before it asks GitHub again. */
const SWIFT_WAIT_MS: number = WAIT_MINUTES * MINUTE;
const RUN_MINUTES = 50;
const RUN_LIMIT_MS: number = RUN_MINUTES * MINUTE;
const JSON_INDENT = 2;
const XCODE = /^Xcode (?<version>\S+)$/mu;

const SwiftReceiptSchema = z.strictObject({
  candidate: z.string().regex(/^[0-9a-f]{40}$/u),
  finishedAt: z.iso.datetime(),
  log: z.string().min(1),
  outcome: z.enum(["passed", "unproven"]),
  startedAt: z.iso.datetime(),
  xcode: z.string().min(1),
});
type SwiftReceipt = z.infer<typeof SwiftReceiptSchema>;

const receiptPathOf = (common: string, candidate: string): string =>
  join(evidenceDirOf(common), `${candidate}-swift.json`);

/** The own Mac's answer for exactly this candidate. Unreadable, another commit or another shape is no answer. */
const readSwiftReceipt = async (
  common: string,
  candidate: string
): Promise<SwiftReceipt | undefined> => {
  try {
    const receipt = SwiftReceiptSchema.parse(
      await Bun.file(receiptPathOf(common, candidate)).json()
    );
    return receipt.candidate === candidate ? receipt : undefined;
  } catch {
    return undefined;
  }
};

/** Every step of the group reported as passed or listed: exit 0 alone could come from a command that ran nothing. */
const hasEveryStep = (log: string): boolean => {
  const passed = new Set(
    [
      ...log.matchAll(
        /^\[[\d.]+s\] (?<step>.+?) (?:passed|listed \(\d+\))$/gmu
      ),
    ].map((match) => match.groups?.step)
  );
  return hostedGroups.apple.every((step: string): boolean => passed.has(step));
};

/** Exactly `candidate`, unmodified, at its own worktree root (never walking up to a parent repo). A Git that can't answer is a no. */
const isCleanAt = (dir: string, candidate: string): boolean => {
  const top = commandOf(["git", "rev-parse", "--show-toplevel"], dir);
  if (top.code !== 0) {
    return false;
  }
  try {
    if (realpathSync(top.stdout.trim()) !== realpathSync(dir)) {
      return false;
    }
  } catch {
    return false;
  }
  const head = commandOf(["git", "rev-parse", "HEAD"], dir);
  const status = commandOf(["git", "status", "--porcelain"], dir);
  return (
    head.code === 0 &&
    head.stdout.trim() === candidate &&
    status.code === 0 &&
    status.stdout.trim() === ""
  );
};

/** The candidate still waiting for the own Mac, asked for within the hour and not answered yet, and that hour's end. */
const swiftOwed = async (
  common: string,
  state: PromotionState,
  now: number
): Promise<{ candidate: string; deadline: number } | undefined> => {
  const { candidate, phase, swift } = state;
  return phase === "hosted" &&
    candidate !== undefined &&
    swift?.candidate === candidate &&
    now - swift.requestedAt < SWIFT_WAIT_MS &&
    (await readSwiftReceipt(common, candidate)) === undefined
    ? { candidate, deadline: swift.requestedAt + SWIFT_WAIT_MS }
    : undefined;
};

/**
 * Runs the private command on a clean checkout of `candidate` and writes its receipt, whole or not at all. A pass that
 * comes after `deadline` is no answer: the promoter has asked GitHub again by then.
 */
const answerFor = async (
  common: string,
  { candidate, deadline }: { candidate: string; deadline: number },
  command: string
): Promise<SwiftReceipt> => {
  const evidence = evidenceDirOf(common);
  const dir = join(evidence, "swift");
  const log = join(evidence, `${candidate}-swift.log`);
  const startedAt = clock().toISOString();
  await mkdir(evidence, { recursive: true });
  const removeTree = async (): Promise<void> => {
    commandOf(["git", "worktree", "remove", "--force", dir]);
    await rm(dir, { force: true, recursive: true });
  };
  await removeTree();
  const added = commandOf([
    "git",
    "worktree",
    "add",
    "--quiet",
    "--detach",
    dir,
    candidate,
  ]);
  try {
    const left = Math.min(RUN_LIMIT_MS, deadline - clock().getTime());
    const isExact = added.code === 0 && left > 0 && isCleanAt(dir, candidate);
    const run = isExact
      ? commandOf(
          ["sh", "-c", `${command} "$@"`, "promotion-swift", candidate],
          dir,
          candidateEnvOf(dir, ["apple"]),
          left
        )
      : {
          code: 1,
          stderr: `no clean checkout of ${candidate}, or no time left`,
          stdout: "",
        };
    await writeFile(log, `${run.stdout}\n${run.stderr}`);
    const xcode = XCODE.exec(run.stdout)?.groups?.version;
    const isPassed =
      run.code === 0 &&
      xcode !== undefined &&
      hasEveryStep(run.stdout) &&
      isCleanAt(dir, candidate) &&
      clock().getTime() < deadline;
    const receipt: SwiftReceipt = {
      candidate,
      finishedAt: clock().toISOString(),
      log,
      outcome: isPassed ? "passed" : "unproven",
      startedAt,
      xcode: xcode ?? "unknown",
    };
    const path = receiptPathOf(common, candidate);
    await writeFile(
      `${path}.tmp`,
      `${JSON.stringify(receipt, undefined, JSON_INDENT)}\n`
    );
    await rename(`${path}.tmp`, path);
    return receipt;
  } finally {
    await removeTree();
  }
};

if (import.meta.main) {
  const {
    positionals: [action],
  } = parseScriptArgs({
    allowPositionals: true,
    usage: "Usage: bun scripts/doors/promotion-swift.ts needs-worker | run",
  });
  const common = readCommonDir();
  const command = Bun.env.LIFE_PROMOTION_SWIFT ?? "";
  const owed =
    command === ""
      ? undefined
      : await swiftOwed(common, await readState(common), clock().getTime());
  if (action === "needs-worker") {
    process.exitCode = owed === undefined ? 1 : 0;
  } else if (action === "run") {
    if (owed !== undefined) {
      const receipt = await answerFor(common, owed, command);
      process.stdout.write(`${JSON.stringify(receipt)}\n`);
    }
  } else {
    throw new Error(`Unknown action ${action}: expected needs-worker or run`);
  }
}

export type { SwiftReceipt };
export { answerFor, readSwiftReceipt, SWIFT_WAIT_MS, swiftOwed };
