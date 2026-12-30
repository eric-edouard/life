import { describe, expect, it, setDefaultTimeout } from "bun:test";
import { rmSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  readPackageRecord,
  SPARE_WAIT_MS,
  spareTitleOf,
  writePackageRecord,
} from "./promotion-package";
import type { Rehearsal } from "./promotion-rehearsal-fixture";
import {
  advance,
  CASE_TIMEOUT_MS,
  FIRST_RUN_ID,
  finishRun,
  ioOf,
  landReviewed,
  rehearsalOf,
  step,
  tip,
} from "./promotion-rehearsal-fixture";
import type { GhReader, JobRecord, RunRecord } from "./promotion-run";
import {
  findRun,
  isPackagedPass,
  MAC_PACKAGED_LABEL,
  readJobs,
  readRun,
  settledByOutsideProof,
  SWIFT_JOB_LABEL,
} from "./promotion-run";
import type { PromotionState } from "./promotion-state";
import { readState } from "./promotion-state";

setDefaultTimeout(CASE_TIMEOUT_MS);

const PRIMARY = FIRST_RUN_ID;
const SPARE = FIRST_RUN_ID + 1;
const WAIT_MINUTES = SPARE_WAIT_MS / 60_000;
const VOICE = "Voice tests (Linux)";

/** A due batch whose run still goes on after GitHub dropped these jobs before any runner took them. */
const starvedRun = async (
  r: Rehearsal,
  ...starved: string[]
): Promise<PromotionState> => {
  await landReviewed(r, "s.md", "s");
  advance(r);
  await step(r);
  Object.assign(r.runs[0] ?? {}, { starved });
  return step(r);
};

const recordOf = async (r: Rehearsal): ReturnType<typeof readPackageRecord> =>
  readPackageRecord(r.common, (await readState(r.common)).candidate ?? "");

const endPrimary = (r: Rehearsal): void => {
  finishRun(r, "cancelled", undefined, r.runs[0]);
};

const isPromoted = (r: Rehearsal, candidate = ""): boolean =>
  tip(r, "production") === candidate;

const swiftPasses = async (r: Rehearsal, candidate = ""): Promise<void> => {
  const dir = join(r.common, "life-promotion");
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, `${candidate}-swift.json`),
    JSON.stringify({
      candidate,
      finishedAt: "2026-12-28T03:00:00.000Z",
      log: "/evidence/swift.log",
      outcome: "passed",
      startedAt: "2026-12-28T02:40:00.000Z",
      xcode: "27.2",
    })
  );
};

/** What a run read from GitHub is, or the test ends. */
const readOf = (
  io: GhReader,
  id: number
): { jobs: JobRecord[]; run: RunRecord } => {
  const run = readRun(io, id);
  const jobs = readJobs(io, id);
  if (run === undefined || jobs === undefined) {
    throw new Error(`run ${id} unreadable`);
  }
  return { jobs, run };
};

describe("a packaged Mac check GitHub gave no Mac", () => {
  it("is asked for once, alone, while the run goes on, and promotes with its spare", async () => {
    await using r = await rehearsalOf();
    const { candidate } = await starvedRun(r, MAC_PACKAGED_LABEL);
    expect(r.runs).toHaveLength(2);
    expect(r.runs[1]).toMatchObject({
      branch: r.runs[0]?.branch,
      group: "mac-e2e",
      headSha: candidate,
      title: spareTitleOf(PRIMARY),
    });
    await step(r);
    finishRun(r, "success");
    await step(r);
    expect(await recordOf(r)).toMatchObject({
      isAccepted: true,
      primary: PRIMARY,
      spare: SPARE,
    });
    expect(isPromoted(r, candidate)).toBe(false);
    endPrimary(r);
    // Through the real publisher and pre-push hook, with the branch already deleted.
    await step(r);
    expect(isPromoted(r, candidate)).toBe(true);
    expect(r.runs).toHaveLength(2);
    expect(r.cancelledRuns).toEqual([]);
    expect(r.agents).toHaveLength(0);
  });

  it("settles together with the own Mac's Swift answer, waiting for both", async () => {
    await using r = await rehearsalOf();
    r.hasSwiftMac = true;
    await landReviewed(r, "s.md", "s");
    advance(r);
    await step(r);
    // Simulate a fallback group=all run where GitHub starved both Mac jobs.
    Object.assign(r.runs[0] ?? {}, {
      group: "all",
      starved: [MAC_PACKAGED_LABEL, SWIFT_JOB_LABEL],
    });
    const asked = await step(r);
    expect(asked.swift).toBeDefined();
    endPrimary(r);
    expect((await step(r)).reruns).toBeUndefined();
    await swiftPasses(r, asked.candidate);
    expect((await step(r)).reruns).toBeUndefined();
    expect(isPromoted(r, asked.candidate)).toBe(false);
    finishRun(r, "success");
    await step(r);
    expect(isPromoted(r, asked.candidate)).toBe(true);
  });

  const endings: [string, (r: Rehearsal) => void][] = [
    [
      "fails",
      (r) => {
        finishRun(r, "failure", MAC_PACKAGED_LABEL);
      },
    ],
    [
      "gets no Mac either",
      (r) => {
        Object.assign(r.runs[1] ?? {}, { starved: [MAC_PACKAGED_LABEL] });
        finishRun(r, "cancelled");
      },
    ],
    [
      "skips the check",
      (r) => {
        Object.assign(r.runs[1] ?? {}, { skipped: [MAC_PACKAGED_LABEL] });
        finishRun(r, "success");
      },
    ],
    [
      "ran another commit",
      (r) => {
        Object.assign(r.runs[1] ?? {}, { headSha: "b".repeat(40) });
        finishRun(r, "success");
      },
    ],
    [
      "was asked for another run",
      (r) => {
        Object.assign(r.runs[1] ?? {}, { title: spareTitleOf(PRIMARY + 9) });
        finishRun(r, "success");
      },
    ],
    [
      "passed too late, unseen across a restart",
      (r) => {
        advance(r, WAIT_MINUTES + 1);
        finishRun(r, "success");
      },
    ],
    [
      "is still going at the deadline",
      (r) => {
        advance(r, WAIT_MINUTES);
      },
    ],
  ];
  it.each(endings)(
    "asks the run itself again when the spare %s",
    async (_case, end) => {
      await using r = await rehearsalOf();
      const { candidate } = await starvedRun(r, MAC_PACKAGED_LABEL);
      endPrimary(r);
      expect((await step(r)).reruns).toBeUndefined();
      end(r);
      expect(await step(r)).toMatchObject({ phase: "hosted", reruns: 1 });
      expect(await recordOf(r)).toBeUndefined();
      expect(r.cancelledRuns).toEqual([SPARE]);
      // A pass after that counts for nothing: the run that starves again asks for a new one.
      finishRun(r, "success");
      Object.assign(r.runs[0] ?? {}, { starved: [MAC_PACKAGED_LABEL] });
      endPrimary(r);
      await step(r);
      expect(isPromoted(r, candidate)).toBe(false);
      expect((await recordOf(r))?.spare).toBe(SPARE + 1);
    }
  );

  it("never asks twice when GitHub's answer was lost, and never looks for that run", async () => {
    await using r = await rehearsalOf();
    r.isSpareAnswerLost = true;
    const { candidate } = await starvedRun(r, MAC_PACKAGED_LABEL);
    await step(r);
    expect(r.runs).toHaveLength(2);
    finishRun(r, "success");
    endPrimary(r);
    expect((await step(r)).reruns).toBe(1);
    expect(isPromoted(r, candidate)).toBe(false);
  });

  it("counts no spare once the job ran in the primary run", async () => {
    await using r = await rehearsalOf();
    const { candidate } = await starvedRun(r, MAC_PACKAGED_LABEL);
    finishRun(r, "success");
    await step(r);
    Object.assign(r.runs[0] ?? {}, { starved: undefined });
    finishRun(r, "failure", MAC_PACKAGED_LABEL, r.runs[0]);
    expect((await step(r)).phase).toBe("repairing");
    expect(isPromoted(r, candidate)).toBe(false);
    expect(await recordOf(r)).toBeUndefined();
  });

  it("excuses no other job", async () => {
    await using r = await rehearsalOf();
    const { candidate } = await starvedRun(r, MAC_PACKAGED_LABEL);
    finishRun(r, "success");
    Object.assign(r.runs[0] ?? {}, { starved: [MAC_PACKAGED_LABEL, VOICE] });
    endPrimary(r);
    expect((await step(r)).reruns).toBe(1);
    expect(isPromoted(r, candidate)).toBe(false);
  });

  it("gives the spare up with its candidate", async () => {
    await using r = await rehearsalOf();
    await starvedRun(r, MAC_PACKAGED_LABEL);
    Object.assign(r.runs[0] ?? {}, { failJob: VOICE });
    expect((await step(r)).phase).toBe("repairing");
    expect(r.cancelledRuns).toContain(SPARE);
    expect(await recordOf(r)).toBeUndefined();
  });
});

describe("the spare as standalone verification reads it", () => {
  it("needs an accepted record that is still there after GitHub was read", async () => {
    await using r = await rehearsalOf();
    const { candidate = "" } = await starvedRun(r, MAC_PACKAGED_LABEL);
    finishRun(r, "success");
    endPrimary(r);
    const io = ioOf(r);
    const primary = { isFullRun: true, ...readOf(io, PRIMARY) };
    const conclusionWith = async (reader: GhReader): Promise<unknown> =>
      (await settledByOutsideProof(reader, r.common, primary))?.run.conclusion;
    const record = await readPackageRecord(r.common, candidate);
    if (record === undefined) {
      throw new Error("no record");
    }
    expect(await conclusionWith(io)).toBe("cancelled");
    const accepted = { ...record, isAccepted: true };
    await writePackageRecord(r.common, candidate, accepted);
    expect(await conclusionWith(io)).toBe("success");
    await writePackageRecord(r.common, candidate, { ...accepted, primary: 7 });
    expect(await conclusionWith(io)).toBe("cancelled");
    const askedLongAgo = accepted.askedAt - SPARE_WAIT_MS - 1;
    await writePackageRecord(r.common, candidate, {
      ...accepted,
      askedAt: askedLongAgo,
    });
    expect(await conclusionWith(io)).toBe("cancelled");

    await writePackageRecord(r.common, candidate, accepted);
    const limits: (number | undefined)[] = [];
    const timed: GhReader = {
      ...io,
      gh: (args, timeoutMs) => {
        limits.push(timeoutMs);
        return io.gh(args);
      },
    };
    expect(await conclusionWith(timed)).toBe("success");
    // A stalled GitHub call ends, so it never holds the promoter.
    expect(limits.length).toBeGreaterThan(0);
    expect(limits).not.toContain(undefined);
    const withdrawing: GhReader = {
      ...io,
      gh: (args) => {
        if (args[1]?.includes(`/runs/${SPARE}/jobs`) === true) {
          rmSync(join(r.common, "life-promotion", `${candidate}-package.json`));
        }
        return io.gh(args);
      },
    };
    expect(await conclusionWith(withdrawing)).toBe("cancelled");

    await writePackageRecord(r.common, candidate, accepted);
    r.isGitHubDown = true;
    expect(await settledByOutsideProof(io, r.common, primary)).toBeUndefined();
  });

  it("takes only the very run that was asked for", async () => {
    await using r = await rehearsalOf();
    await starvedRun(r, MAC_PACKAGED_LABEL);
    finishRun(r, "success");
    const io = ioOf(r);
    const primary = readOf(io, PRIMARY).run;
    const { jobs, run: spare } = readOf(io, SPARE);
    const passes = (run: RunRecord, of = jobs, deadline = r.clock): boolean =>
      isPackagedPass(primary, run, of, deadline);
    expect(passes(spare)).toBe(true);
    expect(passes(spare, jobs, r.clock - 1)).toBe(false);
    const others: Partial<RunRecord>[] = [
      { event: "push" },
      { path: ".github/workflows/other.yml" },
      { head_branch: "main" },
      { head_sha: "c".repeat(40) },
      { repository: { full_name: "someone/life" } },
      { display_title: "Life CI" },
      { status: "in_progress" },
      { conclusion: "failure" },
      { run_attempt: 2 },
    ];
    for (const change of others) {
      expect(passes({ ...spare, ...change })).toBe(false);
    }
    expect(passes(spare, [...jobs, ...jobs])).toBe(false);
    expect(passes(spare, [])).toBe(false);
  });

  it("is never taken for a candidate's own run", async () => {
    await using r = await rehearsalOf();
    const { branch, candidate } = await starvedRun(r, MAC_PACKAGED_LABEL);
    expect(r.runs).toHaveLength(2);
    expect(findRun(ioOf(r), { branch, candidate })).toBe(PRIMARY);
  });
});
