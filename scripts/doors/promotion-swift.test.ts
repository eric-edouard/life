import { describe, expect, it, setDefaultTimeout } from "bun:test";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";

import { z } from "zod";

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
import {
  isSwiftQueuedFor,
  PACKAGED_JOBS,
  settleStarved,
  SKIPPED_BY_DESIGN,
} from "./promotion-run";
import type { PromotionState } from "./promotion-state";
import { readState } from "./promotion-state";
import {
  answerFor,
  readSwiftReceipt,
  SWIFT_WAIT_MS,
  swiftOwed,
} from "./promotion-swift";

setDefaultTimeout(CASE_TIMEOUT_MS);

const SWIFT = "iOS & macOS Swift checks (macOS)";
const VOICE = "Voice tests (Linux)";
const WINDOWS =
  "Windows install & Codex proof / Build the Windows installer on Windows";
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

/** A due batch whose `group=all` run ended with only the Swift job never started, on a promoter with an own Mac. */
const starvedBatch = async (r: Rehearsal): Promise<PromotionState> => {
  r.hasSwiftMac = true;
  await landReviewed(r, "s.md", "s");
  advance(r);
  await step(r);
  Object.assign(r.runs.at(-1) ?? {}, { group: "all" });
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
    expect((await swiftOwed(r.common, asked, r.clock))?.candidate).toBe(
      asked.candidate
    );
    advance(r, 30);
    expect((await step(r)).swift).toEqual(asked.swift);
    expect(r.runs).toHaveLength(1);

    await answer(r.common, asked.candidate ?? "");
    expect(await swiftOwed(r.common, asked, r.clock)).toBeUndefined();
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
    Object.assign(r.runs.at(-1) ?? {}, {
      failJob: SWIFT,
      group: "all",
      isUnstarted: true,
    });
    expect((await step(r)).swift).toBeDefined();
    finishRun(r, "failure", SWIFT);
    Object.assign(r.runs.at(-1) ?? {}, { isUnstarted: false });
    await answer(r.common, (await readState(r.common)).candidate ?? "");
    expect((await step(r)).phase).toBe("repairing");
    expect(tip(r, "production")).not.toBe(tip(r, "main"));
  });

  it("uses own Mac as primary for promotion Swift checks, waits if needed, and falls back to GitHub on unproven or timeout", async () => {
    // Happy path: dispatches all-without-apple, asks own Mac as soon as Static passes, waits, then promotes.
    await using r = await rehearsalOf();
    r.hasSwiftMac = true;
    await landReviewed(r, "primary.md", "primary");
    advance(r);
    await step(r);
    expect(r.runs[0]?.group).toBe("all-without-apple");
    // Before Static finishes, own Mac is not asked yet.
    expect((await step(r)).swift).toBeUndefined();
    Object.assign(r.runs[0] ?? {}, {
      completedAt: new Date(r.clock).toISOString(),
      passed: ["Static checks (Linux)"],
    });
    const asked = await step(r);
    expect(asked.swift).toMatchObject({ candidate: asked.candidate });
    // GitHub finishes all-without-apple before the mini answers: promoter waits without failing or rerunning.
    Object.assign(r.runs[0] ?? {}, { passed: undefined });
    finishRun(r, "success");
    expect(await step(r)).toMatchObject({
      phase: "hosted",
      run: r.runs[0]?.id,
    });
    expect(r.runs).toHaveLength(1);
    // Once the mini passes, promotion succeeds through verifyFromGitHub.
    await answer(r.common, asked.candidate ?? "");
    await step(r);
    expect(tip(r, "production")).toBe(asked.candidate ?? "");
    expect(r.runs).toHaveLength(1);

    // Fallback on unproven: withdraws any waiting spare and dispatches group=all on GitHub without looping.
    await using r2 = await rehearsalOf();
    r2.hasSwiftMac = true;
    await landReviewed(r2, "fallback.md", "fallback");
    advance(r2);
    await step(r2);
    expect(r2.runs[0]?.group).toBe("all-without-apple");
    finishRun(r2, "success");
    const asked2 = await step(r2);
    expect(asked2.swift).toBeDefined();
    await answer(r2.common, asked2.candidate ?? "", { outcome: "unproven" });
    const fellBack = await step(r2);
    expect(fellBack.phase).toBe("hosted");
    expect(r2.runs).toHaveLength(2);
    expect(r2.runs[1]?.group).toBe("all");
    finishRun(r2, "success");
    await step(r2);
    expect(tip(r2, "production")).toBe(asked2.candidate ?? "");

    // Broken/cancelled all-without-apple run (Voice skipped) never waits on mini or misclassifies as Swift fallback.
    await using r3 = await rehearsalOf();
    r3.hasSwiftMac = true;
    await landReviewed(r3, "broken.md", "broken");
    advance(r3);
    await step(r3);
    Object.assign(r3.runs[0] ?? {}, {
      conclusion: "cancelled",
      skipped: [VOICE],
      status: "completed",
    });
    const broken = await step(r3);
    expect(broken.swift).toBeUndefined();
    expect(r3.runs).toHaveLength(1);
    expect(tip(r3, "production")).not.toBe(tip(r3, "main"));
  });

  it("asks early after Swift sits queued 2 min past Static, settles on later cancellation, and still defers if GitHub runs Swift", async () => {
    const staticDoneAt = "2026-12-29T21:32:00.000Z";
    const staticDoneMs = Date.parse(staticDoneAt);
    const queuedJobs = (
      staticPatch: Record<string, unknown> = {},
      swiftPatch: Record<string, unknown> = {}
    ): JobRecord[] => [
      {
        completed_at: staticDoneAt,
        conclusion: "success",
        id: 1,
        name: "Static checks (Linux)",
        runner_name: "GitHub Actions 1",
        status: "completed",
        steps: [{ name: "Run" }],
        ...staticPatch,
      },
      {
        completed_at: null,
        conclusion: "",
        id: 2,
        name: SWIFT,
        runner_name: null,
        status: "queued",
        steps: [],
        ...swiftPatch,
      },
    ];
    expect(
      isSwiftQueuedFor(queuedJobs(), staticDoneMs + 119_999, 120_000)
    ).toBe(false);
    expect(
      isSwiftQueuedFor(queuedJobs(), staticDoneMs + 120_000, 120_000)
    ).toBe(true);
    expect(
      isSwiftQueuedFor(
        queuedJobs({ conclusion: "failure" }),
        staticDoneMs + 120_000,
        120_000
      )
    ).toBe(false);
    expect(
      isSwiftQueuedFor(
        queuedJobs({ completed_at: null }),
        staticDoneMs + 120_000,
        120_000
      )
    ).toBe(false);
    expect(
      isSwiftQueuedFor(
        queuedJobs({}, { status: "in_progress" }),
        staticDoneMs + 120_000,
        120_000
      )
    ).toBe(false);
    expect(
      isSwiftQueuedFor(
        queuedJobs({}, { runner_name: "GitHub Actions 2" }),
        staticDoneMs + 120_000,
        120_000
      )
    ).toBe(false);
    expect(
      isSwiftQueuedFor(
        queuedJobs({}, { steps: [{ name: "Set up job" }] }),
        staticDoneMs + 120_000,
        120_000
      )
    ).toBe(false);

    // Rehearsal 1: early ask -> early pass -> later GitHub cancellation settles immediately with zero reruns.
    await using r = await rehearsalOf();
    r.hasSwiftMac = true;
    await landReviewed(r, "early.md", "early");
    advance(r);
    await step(r);
    const run = r.runs.at(-1);
    Object.assign(run ?? {}, {
      completedAt: new Date(r.clock).toISOString(),
      group: "all",
      passed: ["Static checks (Linux)"],
      queued: [SWIFT],
    });
    advance(r, 1);
    expect((await step(r)).swift).toBeUndefined();
    advance(r, 1);
    const asked = await step(r);
    expect(asked.swift).toMatchObject({ candidate: asked.candidate });
    await answer(r.common, asked.candidate ?? "");
    Object.assign(run ?? {}, { passed: undefined, queued: undefined });
    starveJob(r, SWIFT);
    await step(r);
    expect(tip(r, "production")).toBe(asked.candidate ?? "");
    expect(r.runs).toHaveLength(1);
    expect((await readState(r.common)).reruns).toBeUndefined();

    // Rehearsal 2: early pass is ignored if GitHub later runs Swift and fails it.
    await using r2 = await rehearsalOf();
    r2.hasSwiftMac = true;
    await landReviewed(r2, "early-fail.md", "early-fail");
    advance(r2);
    await step(r2);
    const run2 = r2.runs.at(-1);
    Object.assign(run2 ?? {}, {
      completedAt: new Date(r2.clock).toISOString(),
      group: "all",
      passed: ["Static checks (Linux)"],
      queued: [SWIFT],
    });
    advance(r2, 2);
    const asked2 = await step(r2);
    expect(asked2.swift).toBeDefined();
    await answer(r2.common, asked2.candidate ?? "");
    Object.assign(run2 ?? {}, { passed: undefined, queued: undefined });
    finishRun(r2, "failure", SWIFT);
    expect((await step(r2)).phase).toBe("repairing");
    expect(tip(r2, "production")).not.toBe(asked2.candidate ?? "");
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
    expect(await swiftOwed(r.common, asked, r.clock)).toBeUndefined();
    expect((await step(r)).reruns).toBe(1);
  });

  it("counts an answer that came while GitHub was asked again, unless Swift ran in an earlier attempt", async () => {
    for (const isRanBefore of [false, true]) {
      // eslint-disable-next-line no-await-in-loop -- one rehearsal after the other
      await using r = await rehearsalOf();
      // eslint-disable-next-line no-await-in-loop -- one rehearsal after the other
      const asked = await starvedBatch(r);
      advance(r, SWIFT_WAIT_MS / 60_000);
      // eslint-disable-next-line no-await-in-loop -- one rehearsal after the other
      expect((await step(r)).reruns).toBe(1);
      const run = r.runs[0];
      if (isRanBefore && run?.attempts !== undefined) {
        run.attempts = run.attempts.map((jobs) =>
          jobs.replace('"steps":[]', '"steps":[{"name":"Run"}]')
        );
      }
      starveJob(r, SWIFT);
      // eslint-disable-next-line no-await-in-loop -- one rehearsal after the other
      await answer(r.common, asked.candidate ?? "");
      // eslint-disable-next-line no-await-in-loop -- one rehearsal after the other
      await step(r);
      expect(tip(r, "production") === asked.candidate).toBe(!isRanBefore);
    }
  });

  it("promotes nothing when the cancelled run also skipped its Windows job", async () => {
    await using r = await rehearsalOf();
    const asked = await starvedBatch(r);
    Object.assign(r.runs[0] ?? {}, { skipped: [WINDOWS] });
    await answer(r.common, asked.candidate ?? "");
    expect(await step(r)).toMatchObject({ phase: "hosted", reruns: 1 });
    expect(tip(r, "production")).not.toBe(asked.candidate ?? "");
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
      run_attempt: 1,
      status: "completed",
    };
    const rest = [
      job(VOICE),
      ...PACKAGED_JOBS.map((name) => job(name)),
      job("Compare failed checks", { conclusion: "skipped" }),
    ];
    const jobs = [...rest, job(SWIFT, starved)];
    const own = {
      isFullRun: true,
      past: [] as JobRecord[],
      proven: [SWIFT],
    };
    const settled = {
      jobs: [...rest, job(SWIFT, { ...starved, conclusion: "success" })],
      run: { ...run, conclusion: "success" },
    };
    expect(settleStarved(run, jobs, own)).toEqual(settled);
    expect(
      settleStarved(run, jobs, { ...own, past: [job(SWIFT, starved)] })
    ).toEqual(settled);
    // A scoped recheck of the Swift group skips the rest.
    const scoped = [job("Plan checks"), job(SWIFT, starved)];
    expect(
      settleStarved(run, scoped, { ...own, isFullRun: false }).run.conclusion
    ).toBe("success");
    const swift = job(SWIFT, starved);
    const without = (name: string): JobRecord[] =>
      jobs.filter((j) => j.name !== name);
    const refused: [RunRecord, JobRecord[], Partial<typeof own>][] = [
      [run, jobs, { proven: [] }],
      [{ ...run, status: "in_progress" }, jobs, {}],
      [{ ...run, conclusion: "timed_out" }, jobs, {}],
      [run, [...without(VOICE), job(VOICE, starved)], {}],
      [run, [...without(VOICE), job(VOICE, { conclusion: "failure" })], {}],
      [run, [...without(VOICE), job(VOICE, { conclusion: "skipped" })], {}],
      ...PACKAGED_JOBS.map((name): (typeof refused)[number] => [
        run,
        without(name),
        {},
      ]),
      [run, scoped, {}],
      [run, [...rest, job(SWIFT, { conclusion: "cancelled" })], {}],
      [run, [...rest, job(SWIFT, { ...starved, steps: [{}] })], {}],
      [run, [...jobs, job(SWIFT)], {}],
      [run, [...jobs, swift], {}],
      [run, jobs, { past: [job(SWIFT, { conclusion: "failure" })] }],
      // Omitted Swift (all-without-apple): refused if not full run, not success when nothing starved, or Swift ran earlier.
      [{ ...run, conclusion: "success" }, rest, { isFullRun: false }],
      [{ ...run, conclusion: "cancelled" }, rest, {}],
      [
        { ...run, conclusion: "success" },
        rest,
        { past: [job(SWIFT, { conclusion: "failure" })] },
      ],
      [
        { ...run, conclusion: "success" },
        rest.filter((j) => j.name !== PACKAGED_JOBS[0]),
        {},
      ],
    ];
    for (const [aRun, someJobs, change] of refused) {
      expect(settleStarved(aRun, someJobs, { ...own, ...change })).toEqual({
        jobs: someJobs,
        run: aRun,
      });
    }
    const omittedSettled = settleStarved(
      { ...run, conclusion: "success" },
      rest,
      own
    );
    expect(omittedSettled.run.conclusion).toBe("success");
    expect(
      omittedSettled.jobs.some(
        (j) => j.name === SWIFT && j.conclusion === "success"
      )
    ).toBe(true);
  });
});

const MatrixEntry = z.record(z.string(), z.string());
const Workflow = z.object({
  jobs: z.record(
    z.string(),
    z.object({
      name: z.string().default(""),
      strategy: z
        .object({
          matrix: z.union([
            z.object({ include: z.array(MatrixEntry) }),
            z.record(z.string(), z.array(z.string())),
          ]),
        })
        .optional(),
      uses: z.string().optional(),
    })
  ),
});

/** The names GitHub gives a called workflow's jobs, matrix entries spelled out. */
const jobNamesIn = async (file: string, prefix: string): Promise<string[]> => {
  const path = join(import.meta.dir, "../../.github/workflows", file);
  const { jobs } = Workflow.parse(Bun.YAML.parse(await Bun.file(path).text()));
  const names = await Promise.all(
    Object.values(jobs).map(
      async ({ name, strategy, uses }): Promise<string[]> => {
        if (uses !== undefined) {
          return await jobNamesIn(basename(uses), `${prefix}${name} / `);
        }
        const found = /\$\{\{ matrix\.(?<key>\w+) \}\}/u.exec(name);
        const key = found?.groups?.key ?? "";
        const matrix = strategy?.matrix ?? {};
        const entries = MatrixEntry.array().safeParse(
          "include" in matrix ? matrix.include : undefined
        );
        const values = entries.success
          ? entries.data.map((entry) => entry[key] ?? "")
          : z.array(z.string()).parse(Object.values(matrix).flat());
        return found === null
          ? [`${prefix}${name}`]
          : values.map((v) => `${prefix}${name.replace(found[0], v)}`);
      }
    )
  );
  return names.flat();
};

it("names every packaged job the workflows hold, and no other", async () => {
  const windows = "Windows install & Codex proof / ";
  const known = [...PACKAGED_JOBS, ...SKIPPED_BY_DESIGN];
  expect(known.filter((name) => name.startsWith(windows)).toSorted()).toEqual(
    (await jobNamesIn("windows-codex.yml", windows)).toSorted()
  );
  const portable = await Bun.file(
    join(import.meta.dir, "../../.github/workflows/portable.yml")
  ).text();
  for (const name of PACKAGED_JOBS.slice(0, 2)) {
    expect(portable).toContain(`name: ${name}\n`);
  }
});

it("expects a promotion to skip each job that only main runs", async () => {
  const { jobs } = z
    .object({
      jobs: z.record(
        z.string(),
        z.object({ if: z.string().default(""), name: z.string().default("") })
      ),
    })
    .parse(
      Bun.YAML.parse(
        await Bun.file(
          join(import.meta.dir, "../../.github/workflows/portable.yml")
        ).text()
      )
    );
  const onlyOnMain = Object.values(jobs)
    .filter((j) => j.if.includes("&& github.ref == 'refs/heads/main'"))
    .map((j) => j.name);
  expect(onlyOnMain.toSorted()).toEqual([
    "Prune Mac app build caches",
    "Prune Swift build caches",
  ]);
  expect(onlyOnMain.filter((name) => !SKIPPED_BY_DESIGN.has(name))).toEqual([]);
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
    ["breaks the checkout", `cat "$LOG"; rm .git`, "unproven"],
    [
      "answers through a terminal",
      `sed "s/$/$(printf '\\r')/" "$LOG"`,
      "passed",
    ],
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
      const deadline = Date.now() + SWIFT_WAIT_MS;
      const receipt = await answerFor(
        ws.path,
        { candidate: head, deadline },
        command
      );
      expect(receipt).toMatchObject({ candidate: head, outcome });
      expect(await readSwiftReceipt(ws.path, head)).toEqual(receipt);
      expect(
        await Bun.file(join(ws.path, "life-promotion/swift/.git")).exists()
      ).toBe(false);
    }
  );

  it("is no answer once the hour is over", async () => {
    using ws = testWorkspace();
    const head = execSyncResult(["git", "rev-parse", "HEAD"], {
      cwd: import.meta.dir,
    }).stdout.trim();
    const log = join(ws.path, "log");
    await writeFile(log, `Xcode 27.2\n${everyStep}\n`);
    const late = await answerFor(
      ws.path,
      { candidate: head, deadline: Date.now() - 1 },
      `cat ${log} #`
    );
    expect(late.outcome).toBe("unproven");
  });
});
