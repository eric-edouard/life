import { describe, expect, it, setDefaultTimeout } from "bun:test";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { hostedGroups } from "../gates/hosted-check";
import { execSyncResult } from "../shared/script-cli";
import { testWorkspace } from "../shared/test-workspace";
import type { Rehearsal } from "./promotion-rehearsal-fixture";
import {
  advance,
  CASE_TIMEOUT_MS,
  finishRun,
  landReviewed,
  rehearsalOf,
  starveJob,
  step,
  tip,
} from "./promotion-rehearsal-fixture";
import type { JobRecord, RunRecord } from "./promotion-run";
import { settleStarvedSwift } from "./promotion-run";
import type { PromotionState } from "./promotion-state";
import { readState } from "./promotion-state";
import {
  answerFor,
  candidateOwed,
  readSwiftReceipt,
  SWIFT_WAIT_MS,
} from "./promotion-swift";

setDefaultTimeout(CASE_TIMEOUT_MS);

const SWIFT = "iOS & macOS Swift checks (macOS)";
const VOICE = "Voice tests (Linux)";
const COMMIT = "a".repeat(40);

/** What the own Mac wrote, or whatever `raw` says it wrote. */
const answer = async (
  common: string,
  candidate: string,
  change: Record<string, unknown> | string = {}
): Promise<void> => {
  const dir = join(common, "life-promotion");
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, `${candidate}-swift.json`),
    typeof change === "string"
      ? change
      : JSON.stringify({
          candidate,
          finishedAt: "2026-12-28T03:00:00.000Z",
          log: "/evidence/swift.log",
          outcome: "passed",
          startedAt: "2026-12-28T02:40:00.000Z",
          xcode: "27.2",
          ...change,
        })
  );
};

/** A due batch whose run ended with only the Swift job never started, on a promoter with an own Mac. */
const starvedBatch = async (r: Rehearsal): Promise<PromotionState> => {
  r.hasSwiftMac = true;
  await landReviewed(r, "s.md", "s");
  advance(r);
  await step(r);
  starveJob(r, SWIFT);
  return step(r);
};

describe("own Mac answers for Swift checks GitHub never started", () => {
  it("asks once, waits without a rerun, then promotes through the publisher and the pre-push hook", async () => {
    await using r = await rehearsalOf();
    const asked = await starvedBatch(r);
    expect(asked).toMatchObject({
      phase: "hosted",
      swift: { candidate: asked.candidate },
    });
    expect(asked.reruns).toBeUndefined();
    expect(await candidateOwed(r.common, asked, r.clock)).toBe(asked.candidate);
    advance(r, 30);
    expect((await step(r)).swift).toEqual(asked.swift);
    expect(r.runs).toHaveLength(1);

    await answer(r.common, asked.candidate ?? "");
    expect(await candidateOwed(r.common, asked, r.clock)).toBeUndefined();
    await step(r);
    expect(tip(r, "production")).toBe(asked.candidate ?? "");
    expect(r.runs[0]?.conclusion).toBe("cancelled");
    expect(r.agents).toHaveLength(0);
  });

  it("asks while other jobs still run, and never waits when GitHub's own Swift job started", async () => {
    await using r = await rehearsalOf();
    r.hasSwiftMac = true;
    await landReviewed(r, "s.md", "s");
    advance(r);
    await step(r);
    Object.assign(r.runs.at(-1) ?? {}, { failJob: SWIFT, isUnstarted: true });
    expect((await step(r)).swift).toBeDefined();
    finishRun(r, "failure", SWIFT);
    Object.assign(r.runs.at(-1) ?? {}, { isUnstarted: false });
    await answer(r.common, (await readState(r.common)).candidate ?? "");
    expect((await step(r)).phase).toBe("repairing");
    expect(tip(r, "production")).not.toBe(tip(r, "main"));
  });

  it.each([
    ["found something wrong or ended early", { outcome: "unproven" }],
    ["answered for another commit", { candidate: COMMIT }],
    ["left half a receipt", '{"candidate":'],
    ["wrote a field nobody knows", { trusted: true }],
  ])("asks GitHub again when the own Mac %s", async (_case, change) => {
    await using r = await rehearsalOf();
    const asked = await starvedBatch(r);
    await answer(r.common, asked.candidate ?? "", change);
    advance(r, SWIFT_WAIT_MS / 60_000);
    expect(await step(r)).toMatchObject({ phase: "hosted", reruns: 1 });
    expect(tip(r, "production")).not.toBe(asked.candidate ?? "");
    expect(r.agents).toHaveLength(0);
  });

  it("asks GitHub again when the own Mac never answers within the hour", async () => {
    await using r = await rehearsalOf();
    const asked = await starvedBatch(r);
    advance(r, SWIFT_WAIT_MS / 60_000 - 1);
    expect((await step(r)).reruns).toBeUndefined();
    advance(r, 1);
    expect(await candidateOwed(r.common, asked, r.clock)).toBeUndefined();
    expect((await step(r)).reruns).toBe(1);
  });

  it("without an own Mac, asks GitHub again at once", async () => {
    await using r = await rehearsalOf();
    await landReviewed(r, "s.md", "s");
    advance(r);
    await step(r);
    starveJob(r, SWIFT);
    const again = await step(r);
    expect(again.reruns).toBe(1);
    expect(again.swift).toBeUndefined();
  });

  it("settles nothing when another job is unpassed, Swift ever started, or the run is another kind", () => {
    const job = (name: string, change: Partial<JobRecord> = {}): JobRecord => ({
      conclusion: "success",
      id: 1,
      name,
      runner_name: "GitHub Actions 1",
      status: "completed",
      steps: [{}],
      ...change,
    });
    const starved = { conclusion: "cancelled", runner_name: null, steps: [] };
    const run: RunRecord = {
      conclusion: "cancelled",
      display_title: "Promote v0.0.1 · 1 change",
      event: "workflow_dispatch",
      head_branch: "promote/v0.0.1",
      head_sha: COMMIT,
      id: 101,
      path: ".github/workflows/portable.yml",
      repository: { full_name: "owner/life" },
      status: "completed",
    };
    const jobs = [job(VOICE), job(SWIFT, starved)];
    expect(settleStarvedSwift(run, jobs, true)).toEqual({
      jobs: [job(VOICE), job(SWIFT, { ...starved, conclusion: "success" })],
      run: { ...run, conclusion: "success" },
    });
    const refused: [RunRecord, JobRecord[], boolean][] = [
      [run, jobs, false],
      [{ ...run, status: "in_progress" }, jobs, true],
      [{ ...run, conclusion: "timed_out" }, jobs, true],
      [run, [job(VOICE, starved), job(SWIFT, starved)], true],
      [run, [job(VOICE, { conclusion: "failure" }), job(SWIFT, starved)], true],
      [run, [job(VOICE), job(SWIFT, { conclusion: "cancelled" })], true],
      [run, [job(VOICE), job(SWIFT, { ...starved, steps: [{}] })], true],
    ];
    for (const [aRun, someJobs, isPassed] of refused) {
      expect(settleStarvedSwift(aRun, someJobs, isPassed)).toEqual({
        jobs: someJobs,
        run: aRun,
      });
    }
  });
});

describe("promotion-swift worker", () => {
  const everyStep = hostedGroups.apple
    .map((name, i) =>
      i === 1 ? `[2.0s] ${name} listed (3)` : `[1.5s] ${name} passed`
    )
    .join("\n");

  it.each([
    ["passes every step", `cat "$LOG"`, "passed"],
    ["fails", `cat "$LOG"; exit 1`, "unproven"],
    ["skips a step", `grep -v periphery "$LOG"`, "unproven"],
    ["names no Xcode", `grep -v Xcode "$LOG"`, "unproven"],
    ["changes the checkout", `cat "$LOG"; echo x > stray`, "unproven"],
    ["does nothing", "true", "unproven"],
  ] as const)(
    "a command that %s: %p gives %s",
    async (_case, body, outcome) => {
      using ws = testWorkspace();
      const head = execSyncResult(["git", "rev-parse", "HEAD"], {
        cwd: import.meta.dir,
      }).stdout.trim();
      const log = join(ws.path, "log");
      const command = join(ws.path, "swift.sh");
      await writeFile(log, `Xcode 27.2\n${everyStep}\n`);
      await writeFile(
        command,
        `#!/bin/sh\nLOG=${log}\n[ "$1" = "$(git rev-parse HEAD)" ] && [ -z "$GH_TOKEN$SSH_AUTH_SOCK" ] || exit 9\n${body}\n`
      );
      await chmod(command, 0o755);
      const receipt = await answerFor(ws.path, head, command);
      expect(receipt).toMatchObject({ candidate: head, outcome });
      expect(await readSwiftReceipt(ws.path, head)).toEqual(receipt);
      expect(
        await Bun.file(join(ws.path, "life-promotion/swift/.git")).exists()
      ).toBe(false);
    }
  );
});
