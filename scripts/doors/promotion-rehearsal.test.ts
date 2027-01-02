// The promotion rehearsal: pinned snapshots, folds, approvals, lost responses, untraced commits.
import { describe, expect, it, setDefaultTimeout } from "bun:test";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

import { z } from "zod";

import { execSyncResult } from "../shared/script-cli";
import { stepPromotion } from "./promotion";
import { approve } from "./promotion-approval";
import type { Rehearsal } from "./promotion-rehearsal-fixture";
import {
  APPROVAL_TOKEN,
  advance,
  CASE_TIMEOUT_MS,
  coordinate,
  FIRST_RUN_ID,
  failNextBatch,
  finishRecheck,
  finishRun,
  git,
  ioOf,
  landHotfix,
  landReviewed,
  MERGE_PARENT_LINE_PARTS,
  ownerDataEnvOf,
  promoteNextBatch,
  rehearsalOf,
  repairs,
  SHORT_SHA,
  sh,
  step,
  tip,
} from "./promotion-rehearsal-fixture";
import type { PromotionState } from "./promotion-state";
import { readState } from "./promotion-state";

setDefaultTimeout(CASE_TIMEOUT_MS);

describe("promotion rehearsal: pinned snapshot", () => {
  it("refuses a raw production push and promotes only the pinned snapshot while writers keep landing", async () => {
    await using r = await rehearsalOf();
    git(r.trusted, "fetch", "-q", "origin");
    await writeFile(join(r.trusted, "x.md"), "x");
    git(r.trusted, "add", "x.md");
    git(r.trusted, "commit", "-qm", "raw");
    const refused = sh(
      ["git", "push", "origin", "HEAD:refs/heads/production"],
      r.trusted,
      ownerDataEnvOf(r.dir)
    );
    expect(refused.code).not.toBe(0);
    expect(refused.out).toContain("Production moves only by the promoter");
    git(r.trusted, "checkout", "-q", "--detach", "origin/production");

    const c = await landReviewed(r, "a.md", "a");
    await landReviewed(r, "b.md", "b");
    const pinned = tip(r, "main");
    const started = await step(r, true);
    expect(started.phase).toBe("hosted");
    expect(started.candidate).toBe(pinned);
    expect(r.runs).toHaveLength(1);
    // A third builder lands while the batch runs: no new run, no restart.
    const later = await landReviewed(r, "d.md", "d");
    await step(r);
    expect(r.runs).toHaveLength(1);
    finishRun(r, "success");
    expect((await step(r)).phase).toBe("idle");
    expect(tip(r, "production")).toBe(pinned);
    expect(
      git(r.origin, "merge-base", "--is-ancestor", c, tip(r, "production"))
    ).toBe("");
    expect(git(r.origin, "for-each-ref", "refs/heads/promote")).toBe("");
    // The next cycle carries the later work.
    const next = await promoteNextBatch(r);
    expect(tip(r, "production")).toBe(later);
    expect(next.lastPromoted?.head).toBe(later);
    // Healthy batches make no model call.
    expect(r.agents).toHaveLength(0);
  });
});

describe("promotion rehearsal: emergency fold", () => {
  it("folds an emergency production fix into main, then promotes twice without drift", async () => {
    await using r = await rehearsalOf();
    const hotfix = await landHotfix(r);
    await landReviewed(r, "e.md", "e");
    advance(r);
    await step(r);
    const main = tip(r, "main");
    expect(
      git(r.origin, "rev-list", "--parents", "-n", "1", main).split(" ")
    ).toHaveLength(MERGE_PARENT_LINE_PARTS);
    expect(git(r.origin, "log", "-1", "--format=%B", main)).toContain(
      `Synced-production: ${hotfix}`
    );
    await step(r, true);
    finishRun(r, "success");
    await step(r);
    expect(tip(r, "production")).toBe(main);
    await landReviewed(r, "f.md", "f");
    const last = await promoteNextBatch(r);
    expect(tip(r, "production")).toBe(tip(r, "main"));
    expect(
      git(r.origin, "merge-base", "--is-ancestor", hotfix, tip(r, "main"))
    ).toBe("");
    expect(last.phase).toBe("idle");
  });
});

describe("promotion rehearsal: verifier approval", () => {
  it("holds verifier changes for an approval bound to the candidate and refuses untraced main commits", async () => {
    await using r = await rehearsalOf();
    await landReviewed(r, "scripts/gates/check.ts", "export {};\n");
    advance(r);
    const held = await step(r);
    expect(held.phase).toBe("approval");
    expect(held.note).toBe("awaiting approval");
    await step(r);
    expect(
      r.agents.filter((a: string): boolean => a.includes("\n[approve]\n"))
    ).toHaveLength(1);
    expect(r.runs.at(-1)?.branch).not.toBe(held.branch);
    // A self-approval without the approver's token, or a hand-written entry, grants nothing.
    const candidate = held.candidate ?? "";
    await expect(
      approve(r.common, {
        candidate,
        note: "",
        reviewer: "builder",
        token: "guess",
      })
    ).rejects.toThrow("only the launched approver");
    const approvals = join(r.common, "life-promotion-approvals.jsonl");
    const stateHash = z
      .object({ approval: z.object({ tokenHash: z.string() }) })
      .parse(
        JSON.parse(
          await readFile(join(r.common, "life-promotion.json"), "utf8")
        )
      ).approval.tokenHash;
    await writeFile(
      approvals,
      [
        { candidate, reviewer: "builder", token: "guess" },
        { candidate, receipt: stateHash, reviewer: "builder" },
      ]
        .map((entry) => `${JSON.stringify(entry)}\n`)
        .join("")
    );
    expect((await step(r)).phase).toBe("approval");
    // The launched approver's own token approves exactly this candidate.
    const brief =
      r.agents.find((a: string): boolean => a.includes("\n[approve]\n")) ?? "";
    const token = APPROVAL_TOKEN.exec(brief)?.groups?.token ?? "";
    const approval = { candidate, note: "clear", reviewer: "astra", token };
    expect(await approve(r.common, approval)).toBe(
      `Approved ${candidate}, receipt hash ${stateHash}\n`
    );
    // The journal keeps a receipt, never the token, and the token approves once.
    expect(await readFile(approvals, "utf8")).not.toContain(token);
    await expect(approve(r.common, approval)).rejects.toThrow("already used");
    expect((await step(r)).phase).toBe("hosted");
    finishRun(r, "success");
    await step(r);
    expect(tip(r, "production")).toBe(tip(r, "main"));
  });
});

/** Promotes one reviewed change, losing the publisher's response once; returns what landed and the phase left. */
const promoteLosingResponse = async (
  r: Rehearsal
): Promise<{ fixed: string; phase: string }> => {
  const fixed = await landReviewed(r, "g.md", "reviewed g");
  advance(r);
  await step(r);
  finishRun(r, "success");
  Object.assign(r, { isKillingAfterPush: true });
  const lost = await step(r);
  Object.assign(r, { isKillingAfterPush: false });
  return { fixed, phase: lost.phase };
};

const forgeEvidence = async (
  r: Rehearsal,
  fields: Record<string, unknown>
): Promise<string> => {
  const dir = join(r.common, "life-promotion");
  const local = join(dir, "forged-local.log");
  await writeFile(local, "forged");
  const evidence = join(dir, "forged.json");
  await writeFile(
    evidence,
    JSON.stringify({
      base: tip(r, "production"),
      branch: `promote/${tip(r, "main").slice(0, SHORT_SHA)}`,
      candidate: tip(r, "main"),
      local,
      run: FIRST_RUN_ID,
      verdict: "green",
      ...fields,
    })
  );
  return evidence;
};

const promoteWith = (
  r: Rehearsal,
  evidence: string
): Promise<{ code: number; out: string }> =>
  ioOf(r).publication([
    "promote",
    tip(r, "production"),
    tip(r, "main"),
    evidence,
  ]);

describe("promotion rehearsal: lost response", () => {
  it("reconciles a lost promotion response once", async () => {
    await using r = await rehearsalOf();
    const { fixed, phase } = await promoteLosingResponse(r);
    expect(phase).toBe("publishing");
    expect(tip(r, "production")).toBe(fixed);
    const record = join(r.common, "life-publication-production.json");
    expect(
      z
        .object({ phase: z.string() })
        .parse(JSON.parse(await readFile(record, "utf8"))).phase
    ).toBe("publishing");
    const reconciled = await step(r);
    expect(await Bun.file(record).exists()).toBe(false);
    expect(reconciled.phase).toBe("idle");
    expect(reconciled.lastPromoted?.head).toBe(fixed);
    expect(r.localCalls).toBeGreaterThan(0);
  });

  it("settles an interrupted promotion once production moved elsewhere", async () => {
    await using r = await rehearsalOf();
    await promoteLosingResponse(r);
    const record = join(r.common, "life-publication-production.json");
    // The interrupted write named a snapshot production never got, and production moved on by a hotfix since.
    const unpublished = await landReviewed(r, "u.md", "u");
    await writeFile(
      record,
      JSON.stringify({
        ...JSON.parse(await readFile(record, "utf8")),
        head: unpublished,
      })
    );
    await landHotfix(r);
    const settled = await step(r);
    expect(await Bun.file(record).exists()).toBe(false);
    expect(settled.phase).not.toBe("publishing");
    expect(
      r.logs.some((line: string): boolean => line.includes("uncertain write"))
    ).toBe(false);
  });
});

describe("promotion rehearsal: forged evidence", () => {
  it("refuses stale, fabricated and outside evidence", async () => {
    await using r = await rehearsalOf();
    const { fixed } = await promoteLosingResponse(r);
    await step(r);
    await landReviewed(r, "h.md", "h");
    // Stale evidence: a green record for another candidate cannot move production.
    const stale = await promoteWith(
      r,
      await forgeEvidence(r, { candidate: fixed })
    );
    expect(stale.code).not.toBe(0);
    expect(stale.out).toContain("does not verify this candidate");
    // Fabricated evidence naming exactly this range: its run is another commit's, and GitHub says so.
    const fabricated = await promoteWith(r, await forgeEvidence(r, {}));
    expect(fabricated.code).not.toBe(0);
    expect(fabricated.out).toContain(`run ${FIRST_RUN_ID} does not verify`);
    // Evidence outside the promoter's own directory is refused outright.
    const outside = join(r.dir, "outside.json");
    await writeFile(outside, await Bun.file(await forgeEvidence(r, {})).text());
    expect((await promoteWith(r, outside)).out).toContain(
      "must be the promoter's own record"
    );
    expect(tip(r, "production")).toBe(fixed);
  });
});

describe("promotion rehearsal: untraced commits", () => {
  it("lists a main commit no door admitted and still verifies it in full", async () => {
    await using r = await rehearsalOf();
    const raw = await landReviewed(r, "i.md", "i", "raw");
    advance(r);
    const listed = await step(r);
    expect(r.logs).toContain(`untraced on main: ${raw.slice(0, SHORT_SHA)}`);
    expect(listed.phase).toBe("hosted");
    finishRun(r, "success");
    await step(r);
    expect(tip(r, "production")).toBe(raw);
  });
});

const PROMOTE_SH = join(import.meta.dir, "../../tools/promote.sh");
const EXEC_MODE = 0o755;
const TRIGGER_MAX_MS = 5000;
const REPORT_FAIL_EXIT = 7;
const ROOT_FALLBACK = ["$", "{LIFE_PROMOTION_ROOT:-unset}"].join("");

// The detached step and the test meet at named pipes: opening one blocks until the other side opens it, so the test
// waits on the step's own write, never on a clock. Each wait is bounded by its spawn's timeout.
const makeTrigger = (path: string): string => {
  const made = execSyncResult(["/usr/bin/mkfifo", path]);
  if (made.code !== 0) {
    throw new Error(`mkfifo ${path}: ${made.stderr}`);
  }
  return path;
};

/** What the step wrote into the pipe; fails when nothing writes within the bound. */
const readTrigger = (path: string): string => {
  const read = execSyncResult(["/bin/cat", path], { timeout: TRIGGER_MAX_MS });
  if (read.code !== 0) {
    throw new Error(`nothing wrote ${path} within ${TRIGGER_MAX_MS} ms`);
  }
  return read.stdout.trim();
};

/** Frees any step still blocked opening a pipe (only after a failure), so no stray process outlives the test. */
const releaseTriggers = (dir: string): void => {
  // Opening a pipe read-write never blocks, and unblocks whichever side waits in open().
  execSyncResult(
    [
      "/bin/sh",
      "-c",
      'for f in "$1"/*; do [ -p "$f" ] && : 3<>"$f"; done; exit 0',
      "sh",
      dir,
    ],
    { timeout: TRIGGER_MAX_MS }
  );
};

const pullTrigger = (path: string): void => {
  const wrote = execSyncResult(
    ["/bin/sh", "-c", 'printf go >"$1"', "sh", path],
    { timeout: TRIGGER_MAX_MS }
  );
  if (wrote.code !== 0) {
    throw new Error(`nothing read ${path} within ${TRIGGER_MAX_MS} ms`);
  }
};

// A step that records which call kicked it, then signals. Proving "no kick" runs a kicking call after the one under
// test: a wrong kick is forked earlier, so it would almost always log first; the kick log must hold only the later tag.
const KICK_LOG_STEP = [
  "#!/bin/zsh",
  'print -r -- "$KICK_TAG" >>"$LIFE_PROMOTION_STATE/kicks"',
  'print "started" >"$LIFE_PROMOTION_STATE/step-started"',
].join("\n");

interface PromoteShellFixture extends AsyncDisposable {
  binDir: string;
  env: Record<string, string>;
  rootDir: string;
  stateDir: string;
}

const makePromoteShellFixture = async (
  bunScript: string,
  trustedStepScript?: string
): Promise<PromoteShellFixture> => {
  const base = await mkdtemp(join(tmpdir(), "life-promote-kick-"));
  const repoDir = join(base, "repo");
  const stateDir = join(base, "state");
  const binDir = join(base, "bin");
  const homeDir = join(base, "home");
  const rootDir = join(base, "untrusted-root");
  await Promise.all([
    mkdir(repoDir, { recursive: true }),
    mkdir(stateDir, { recursive: true }),
    mkdir(binDir, { recursive: true }),
    mkdir(homeDir, { recursive: true }),
    mkdir(rootDir, { recursive: true }),
  ]);
  git(repoDir, "init", "-q");
  const fakeBun = join(binDir, "bun");
  await writeFile(fakeBun, bunScript);
  await chmod(fakeBun, EXEC_MODE);
  if (trustedStepScript !== undefined) {
    const trustedPromote = join(stateDir, "promote.sh");
    await writeFile(trustedPromote, trustedStepScript);
    await chmod(trustedPromote, EXEC_MODE);
  }
  return {
    binDir,
    env: Object.fromEntries([
      ["HOME", homeDir],
      ["LIFE_PROMOTION_ROOT", rootDir],
      ["LIFE_PROMOTION_STATE", stateDir],
      ["LIFE_RELEASE_REPO", repoDir],
      ["PATH", `${binDir}:/usr/bin:/bin`],
    ]),
    rootDir,
    stateDir,
    [Symbol.asyncDispose]: async (): Promise<void> => {
      releaseTriggers(stateDir);
      await rm(base, { force: true, recursive: true });
    },
  };
};

const runPromote = (
  env: Record<string, string>,
  ...args: string[]
): { code: number; stderr: string; stdout: string } =>
  // Bounded: a kick that stopped detaching would block on the step's pipe, and must fail rather than hang.
  execSyncResult(["/bin/zsh", PROMOTE_SH, ...args], {
    env,
    timeout: TRIGGER_MAX_MS,
  });

/** The fixture's env with the tag the kick-logging step records. */
const kickTagged = (
  env: Record<string, string>,
  tag: string
): Record<string, string> =>
  Object.fromEntries([...Object.entries(env), ["KICK_TAG", tag]]);

const REPORT_ARGS = ["report", "batch-1", "thread-1", "repaired", "[]"];

describe("promote.sh and the shell keys", () => {
  it("ticks-never-load-keys: a step runs without them, a mail loads them once", async () => {
    // regression case: ticks-never-load-keys
    await using f = await makePromoteShellFixture(
      ["#!/bin/sh", "cat"].join("\n"),
      "#!/bin/zsh"
    );
    const home = String(f.env["HOME"]);
    const loads = join(home, "loads");
    const mail = join(home, "mail");
    const releaseState = join(home, ".local/state/life-release");
    const resend = join(f.binDir, "resend");
    await Promise.all([
      mkdir(releaseState, { recursive: true }),
      mkdir(join(f.stateDir, "production"), { recursive: true }),
      writeFile(
        join(home, ".zshrc"),
        `[[ -n $AGENT_KEYS_LOADED ]] || { print load >>'${loads}'; export RESEND_PERSONAL_API_KEY=fake-mail-key }\n`
      ),
      writeFile(loads, ""),
      writeFile(resend, `#!/bin/sh\necho "$RESEND_API_KEY" >'${mail}'\n`),
    ]);
    await Promise.all([
      chmod(resend, EXEC_MODE),
      writeFile(join(releaseState, "mail-to"), "owner@example.invalid"),
    ]);
    runPromote(f.env, "step");
    expect(await readFile(loads, "utf-8")).toBe("");
    expect(runPromote(f.env, "mail", "made-up subject", "made-up").code).toBe(
      0
    );
    expect((await readFile(mail, "utf-8")).trim()).toBe("fake-mail-key");
    expect(await readFile(loads, "utf-8")).toBe("load\n");
  });
});

describe.each(["approve", "report"])("promote.sh %s kick", (command) => {
  it("releases its lock and starts the trusted step detached", async () => {
    const bunScript = [
      "#!/bin/sh",
      '[ -d "$LIFE_PROMOTION_STATE/lock" ] || exit 42',
      'echo "report-ok"',
      "exit 0",
    ].join("\n");
    const stepScript = [
      "#!/bin/zsh",
      'lock_state=free; [[ -d "$LIFE_PROMOTION_STATE/lock" ]] && lock_state=held',
      `print "args=$* lock=$lock_state root=${ROOT_FALLBACK}" >"$LIFE_PROMOTION_STATE/step-started"`,
      'print "noisy-stdout"',
      'print "noisy-stderr" >&2',
      'read -r _ <"$LIFE_PROMOTION_STATE/release-step"',
      'print "done" >"$LIFE_PROMOTION_STATE/step-done"',
    ].join("\n");
    await using f = await makePromoteShellFixture(bunScript, stepScript);
    const startedPath = makeTrigger(join(f.stateDir, "step-started"));
    const releasePath = makeTrigger(join(f.stateDir, "release-step"));
    const res = runPromote(f.env, command);
    expect(res.code).toBe(0);
    expect(res.stdout.trim()).toBe("report-ok");
    expect(res.stderr).toBe("");
    expect(await Bun.file(join(f.stateDir, "step-done")).exists()).toBe(false);
    expect(await Bun.file(join(f.stateDir, "lock", "pid")).exists()).toBe(
      false
    );
    // The step is held at its first write until read, so it cannot have written step-done yet.
    const donePath = makeTrigger(join(f.stateDir, "step-done"));
    expect(readTrigger(startedPath)).toBe("args=now lock=free root=unset");
    pullTrigger(releasePath);
    expect(readTrigger(donePath)).toBe("done");
    expect(await readFile(join(f.stateDir, "agent.log"), "utf8")).toContain(
      "noisy-stdout"
    );
  });
});

describe("promote.sh kick exclusions", () => {
  it.each(["approve", "report"])(
    "releases without a kick on failed %s",
    async (command) => {
      await using failing = await makePromoteShellFixture(
        `#!/bin/sh\n[ "$KICK_TAG" = later ] && { echo "report-ok"; exit 0; }\necho "report rejected" >&2\nexit ${REPORT_FAIL_EXIT}\n`,
        KICK_LOG_STEP
      );
      const startedPath = makeTrigger(join(failing.stateDir, "step-started"));
      const failed = runPromote(kickTagged(failing.env, "under-test"), command);
      expect(failed.code).toBe(REPORT_FAIL_EXIT);
      expect(failed.stderr.trim()).toBe("report rejected");
      expect(
        await Bun.file(join(failing.stateDir, "lock", "pid")).exists()
      ).toBe(false);
      expect(
        runPromote(kickTagged(failing.env, "later"), ...REPORT_ARGS).code
      ).toBe(0);
      expect(readTrigger(startedPath)).toBe("started");
      expect(
        (await readFile(join(failing.stateDir, "kicks"), "utf8")).trim()
      ).toBe("later");
    }
  );

  it("does not kick on claim and releases the lock", async () => {
    await using claim = await makePromoteShellFixture(
      '#!/bin/sh\necho "claim-ok"\nexit 0\n',
      KICK_LOG_STEP
    );
    const startedPath = makeTrigger(join(claim.stateDir, "step-started"));
    const claimed = runPromote(
      kickTagged(claim.env, "under-test"),
      "claim",
      "batch-1",
      "thread-1"
    );
    expect(claimed.code).toBe(0);
    expect(claimed.stdout.trim()).toBe("claim-ok");
    expect(
      runPromote(kickTagged(claim.env, "later"), ...REPORT_ARGS).code
    ).toBe(0);
    expect(readTrigger(startedPath)).toBe("started");
    expect((await readFile(join(claim.stateDir, "kicks"), "utf8")).trim()).toBe(
      "later"
    );
  });
});

describe("promote.sh report kick: fallback and lock contention", () => {
  it("never fails report when trusted promote.sh is missing, and now no-ops under a live lock", async () => {
    await using missing = await makePromoteShellFixture(
      '#!/bin/sh\necho "report-ok"\nexit 0\n'
    );
    const res = runPromote(missing.env, ...REPORT_ARGS);
    expect(res.code).toBe(0);
    expect(res.stdout.trim()).toBe("report-ok");
    expect(res.stderr).toBe("");
    expect(await Bun.file(join(missing.stateDir, "lock", "pid")).exists()).toBe(
      false
    );

    const lockDir = join(missing.stateDir, "lock");
    await mkdir(lockDir, { recursive: true });
    await writeFile(join(lockDir, "pid"), `${process.pid}\n`);
    const busy = runPromote(missing.env, "now");
    expect(busy.code).toBe(0);
    expect((await readFile(join(lockDir, "pid"), "utf8")).trim()).toBe(
      String(process.pid)
    );
  });

  it("still starts the detached step when agent.log is unwritable", async () => {
    const stepScript = [
      "#!/bin/zsh",
      'print "ran-without-log" >"$LIFE_PROMOTION_STATE/step-started"',
    ].join("\n");
    await using badLog = await makePromoteShellFixture(
      '#!/bin/sh\necho "report-ok"\nexit 0\n',
      stepScript
    );
    await mkdir(join(badLog.stateDir, "agent.log"), { recursive: true });
    const startedPath = makeTrigger(join(badLog.stateDir, "step-started"));
    const res = runPromote(badLog.env, ...REPORT_ARGS);
    expect(res.code).toBe(0);
    expect(res.stdout.trim()).toBe("report-ok");
    expect(res.stderr).toBe("");
    expect(readTrigger(startedPath)).toBe("ran-without-log");
  });
});

/** Fails a batch, lands one fix on main and files a repaired report for it. */
const reportFixedBatch = async (
  r: Rehearsal,
  fixFile = "bad.md",
  fixText = "fixed"
): Promise<{ fix: string; runsBefore: number }> => {
  await landReviewed(r, "bad.md", "bad");
  await failNextBatch(r);
  const fix = await landReviewed(r, fixFile, fixText);
  await coordinate(r, "thread-1", "repaired", [
    { id: "server-test", landed: [fix], status: "fixed" },
  ]);
  return { fix, runsBefore: r.runs.length };
};

const hasPendingReport = (state: PromotionState): boolean => {
  const { reported } = state.repair ?? {};
  return reported !== undefined;
};

describe("promotion rehearsal: immediate combined recheck", () => {
  it("pins and dispatches the combined recheck in one step after a repaired report", async () => {
    await using r = await rehearsalOf();
    const { fix, runsBefore } = await reportFixedBatch(r);
    const later = await landReviewed(r, "feature.md", "later broken feature");
    const recheck = await step(r, true);
    expect(tip(r, "main")).toBe(later);
    expect(recheck.phase).toBe("hosted");
    expect(recheck.candidate).toBe(fix);
    expect(recheck.repair?.rounds).toBe(1);
    expect(hasPendingReport(recheck)).toBe(false);
    expect(recheck.repair?.claimedBy).toBeUndefined();
    expect(r.runs).toHaveLength(runsBefore + 1);
    expect(r.runs.at(-1)?.headSha).toBe(fix);
    const promoted = await finishRecheck(r);
    expect(promoted.phase).toBe("idle");
    expect(promoted.repair).toBeUndefined();
    expect(tip(r, "production")).toBe(fix);
    expect(
      git(r.origin, "merge-base", "--is-ancestor", fix, tip(r, "production"))
    ).toBe("");
  });
});

describe("promotion rehearsal: immediate combined recheck approval", () => {
  it("requests verifier approval in the same step when the combined recheck touches a trust path", async () => {
    await using r = await rehearsalOf();
    const { fix, runsBefore } = await reportFixedBatch(
      r,
      "scripts/gates/check.ts",
      "export {};\n"
    );
    await landReviewed(r, "later.md", "later");
    const held = await step(r, true);
    expect(held.phase).toBe("approval");
    expect(held.note).toBe("awaiting approval");
    expect(held.candidate).toBe(fix);
    expect(held.repair?.rounds).toBe(1);
    expect(hasPendingReport(held)).toBe(false);
    expect(r.runs).toHaveLength(runsBefore);
    const brief =
      r.agents.find((a: string): boolean => a.includes("\n[approve]\n")) ?? "";
    expect(brief).not.toBe("");
    const token = APPROVAL_TOKEN.exec(brief)?.groups?.token ?? "";
    await approve(r.common, {
      candidate: fix,
      note: "clear",
      reviewer: "astra",
      token,
    });
    const dispatched = await step(r);
    expect(dispatched.phase).toBe("hosted");
    expect(dispatched.candidate).toBe(fix);
    expect(dispatched.repair?.rounds).toBe(1);
    expect(r.runs).toHaveLength(runsBefore + 1);
  });
});

describe("promotion rehearsal: immediate combined recheck failures", () => {
  it("keeps the ended round and retries cleanly when the immediate recheck dispatch hits an infra error", async () => {
    await using r = await rehearsalOf();
    const { fix } = await reportFixedBatch(r);
    const base = ioOf(r);
    const downIo = {
      ...base,
      gh: (args: string[]) =>
        args[0] === "workflow"
          ? { code: 1, stderr: "HTTP 502", stdout: "" }
          : base.gh(args),
    };
    const failedDispatch = await stepPromotion(downIo, { isNow: true });
    expect(failedDispatch.phase).toBe("approval");
    expect(failedDispatch.infra).toBe(1);
    expect(failedDispatch.candidate).toBe(fix);
    expect(failedDispatch.repair?.rounds).toBe(1);
    expect(hasPendingReport(failedDispatch)).toBe(false);
    expect(repairs(r)).toHaveLength(1);
    expect(r.mails).toHaveLength(0);
    const retried = await step(r);
    expect(retried.phase).toBe("hosted");
    expect(retried.candidate).toBe(fix);
    expect(retried.repair?.rounds).toBe(1);
  });

  it("persists the ended round before starting the recheck so a mid-step error recovers without re-running endRound", async () => {
    await using r = await rehearsalOf();
    const { fix } = await reportFixedBatch(r);
    const base = ioOf(r);
    const throwingIo = {
      ...base,
      git: (args: string[], cwd?: string): string => {
        if (args[0] === "ls-remote") {
          throw new Error("ls-remote failed");
        }
        return base.git(args, cwd);
      },
    };
    await expect(stepPromotion(throwingIo, { isNow: true })).rejects.toThrow(
      "ls-remote failed"
    );
    const persisted = await readState(r.common);
    expect(persisted.phase).toBe("idle");
    expect(persisted.note).toBe("combined recheck due");
    expect(persisted.lastStart).toBe(r.clock);
    expect(persisted.repair?.rounds).toBe(1);
    expect(hasPendingReport(persisted)).toBe(false);
    await landReviewed(r, "restart.md", "later");
    const recovered = await step(r);
    expect(recovered.phase).toBe("hosted");
    expect(recovered.candidate).toBe(fix);
    expect(recovered.repair?.rounds).toBe(1);
  });
});

describe("promotion rehearsal: immediate combined recheck unrepaired", () => {
  it("keeps today's path for an unrepaired report by starting the next round without dispatching a recheck", async () => {
    await using r = await rehearsalOf();
    await landReviewed(r, "bad.md", "bad");
    await failNextBatch(r);
    await coordinate(r, "thread-1", "unrepaired", [
      { id: "server-test", status: "unfixed" },
    ]);
    const runsBefore = r.runs.length;
    const next = await step(r, true);
    expect(next.phase).toBe("repairing");
    expect(next.repair?.rounds).toBe(1);
    expect(r.runs).toHaveLength(runsBefore);
    expect(repairs(r)).toHaveLength(2);
  });
});

describe("promotion rehearsal: first complete snapshot", () => {
  it("keeps a completed round across a hotfix and pins the fold before later work", async () => {
    await using r = await rehearsalOf();
    const { fix, runsBefore } = await reportFixedBatch(r);
    const emergency = await landHotfix(r);
    expect((await step(r)).recheck).toBe(fix);
    const fold = tip(r, "main");
    await landReviewed(r, "later.md", "later");
    expect(r.runs).toHaveLength(runsBefore);
    expect(await step(r)).toMatchObject({
      base: emergency,
      candidate: fold,
      phase: "hosted",
      repair: { rounds: 1 },
    });
  });
});

describe("release publication lock", () => {
  it(
    "holds the production publication lock through release-notes and rejects a concurrent writer",
    async () => {
      await using fixture = await makePromoteShellFixture(
        [
          "#!/bin/sh",
          'if [ "$2" = complete ]; then',
          '  python3 - "$LOCK" <<PY',
          "import fcntl, sys",
          "with open(sys.argv[1], 'a') as f:",
          "    try: fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)",
          "    except BlockingIOError: sys.exit(0)",
          "    sys.exit(42)",
          "PY",
          "fi",
        ].join("\n")
      );
      const repo = join(fixture.rootDir, "..", "repo");
      const lock = join(repo, ".git", "life-publication-production.lock");
      const notes = join(fixture.rootDir, "notes");
      await writeFile(notes, "Changes");
      await mkdir(join(repo, "tools"));
      await writeFile(join(repo, "tools/promote.sh"), "#!/bin/zsh");
      git(repo, "add", "tools/promote.sh");
      git(repo, "commit", "-qm", "seed");
      git(repo, "branch", "production");
      git(repo, "remote", "add", "origin", repo);
      const env = { ...fixture.env, ...Object.fromEntries([["LOCK", lock]]) };
      const args = ["zsh", PROMOTE_SH, "release-notes", "v0.10.0", notes];
      const free = execSyncResult(args, { env });
      expect(free.stderr).toBe("");
      expect(free.code).toBe(0);
      const held = execSyncResult(
        [
          "python3",
          "-c",
          [
            "import fcntl, subprocess, sys",
            "with open(sys.argv[1], 'a') as f:",
            "    fcntl.flock(f, fcntl.LOCK_EX)",
            "    sys.exit(subprocess.call(sys.argv[2:]))",
          ].join("\n"),
          lock,
          ...args,
        ],
        { env }
      );
      expect(held.code).not.toBe(0);
      expect(held.stderr).toContain("Production write in progress");
    },
    CASE_TIMEOUT_MS
  );
});
