// The promotion rehearsal's fixture: a file-only origin, two writers, a trusted production checkout, the real publisher and the
// real pre-push hook. GitHub's PR squashes, Actions runs, the local private check, the repair agent and mail are fakes.
// No credentials or network. Each case builds its own origin.
import {
  chmod,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { execSyncResult } from "../shared/script-cli";
import { stepPromotion } from "./promotion";
import type { Io } from "./promotion-io";
import { claimRepair, reportRepair } from "./promotion-repair";
import { PACKAGED_JOBS, SKIPPED_BY_DESIGN } from "./promotion-run";
import type { PromotionState } from "./promotion-state";
import { readState } from "./promotion-state";

const ROOT = join(import.meta.dir, "../..");
const REPOSITORY = "owner/life";
const SHA_LENGTH = 40;
const MINUTE = 60_000;
const NEXT_BATCH_MINUTES = 31;
const FIRST_RUN_ID = 100;
const EXECUTABLE = 0o755;
const DISPLAY_TITLE = "display_title";
const FULL_NAME = "full_name";
const HEAD_BRANCH = "head_branch";
const HEAD_SHA = "head_sha";
const WORKFLOW_RUNS = "workflow_runs";
const JOBS_PAGE = 50;
const COMPLETED_AT = "completed_at";
const CREATED_AT = "created_at";
const RUNS_OF_BRANCH = /branch=(?<b>[^&]+)/u;
const JOBS_OF_RUN =
  /actions\/runs\/(?<id>\d+)(?:\/attempts\/(?<attempt>\d+))?\/jobs/u;
const JOB_LOG = /actions\/jobs\/\d+\/logs$/u;
const WORKFLOW_DISPATCH = /workflows\/portable\.yml\/dispatches$/u;
const RUN_CANCEL = /actions\/runs\/(?<id>\d+)\/cancel$/u;
const RUN_OF_ID = /actions\/runs\/(?<id>\d+)$/u;
const ENV: Record<string, string | undefined> = {
  ...Bun.env,
  ...Object.fromEntries([
    ["GIT_AUTHOR_EMAIL", "test@example.test"],
    ["GIT_AUTHOR_NAME", "Test"],
    ["GIT_COMMITTER_EMAIL", "test@example.test"],
    ["GIT_COMMITTER_NAME", "Test"],
    ["GIT_CONFIG_GLOBAL", "/dev/null"],
    ["GIT_CONFIG_NOSYSTEM", "1"],
  ]),
};
const RUNNER_NAME = "runner_name";
const RUN_ATTEMPT = "run_attempt";
const JOBS = [
  "Plan checks",
  "Static checks (Linux)",
  "Voice tests (Linux)",
  "Server & script tests (Linux)",
  "iOS & macOS Swift checks (macOS)",
  ...PACKAGED_JOBS,
  // As on GitHub, a full run lists the jobs it skips.
  ...SKIPPED_BY_DESIGN,
];
// The publisher, with a lost response after the production push when the rehearsal asks for one.
const PUBLISHER = `import os, sys, publication as p
if os.environ.get("LIFE_TEST_KILL_AFTER_PUSH"):
    real = p.fetch
    def lost(branch):
        if branch == "production" and p.Path(p.files_of("production")[1]).exists() and "publishing" in p.files_of("production")[1].read_text():
            os._exit(75)
        return real(branch)
    p.fetch = lost
p.main(*sys.argv[1:])`;

const LOCAL_PASS: { isPassed: boolean; log: string } = {
  isPassed: true,
  log: "synthetic private checks",
};

interface Run {
  /** The jobs answer of each attempt a rerun replaced. */
  attempts?: string[];
  branch: string;
  conclusion?: string;
  /** When its jobs ended, as GitHub reports it: a finished run's own clock. */
  completedAt?: string;
  createdAt: string;
  failJob?: string;
  group?: string;
  headSha: string;
  id: number;
  /** `failJob` never got a runner. */
  isUnstarted?: boolean;
  /** Jobs already passed while the run is still in progress. */
  passed?: string[];
  /** Jobs still queued with no runner while the run is in progress. */
  queued?: string[];
  /** More jobs that never got a runner. */
  starved?: string[];
  /** Jobs GitHub skipped, as it does when a run is cancelled before they start. */
  skipped?: string[];
  status: string;
  /** The title the promoter dispatched it under. */
  title?: string;
}

const JOBS_BY_GROUP: Record<string, string[]> = {
  "all-without-apple": JOBS.filter(
    (name: string): boolean => name !== "iOS & macOS Swift checks (macOS)"
  ),
  apple: ["Plan checks", "iOS & macOS Swift checks (macOS)"],
  application: ["Plan checks", "Server & script tests (Linux)"],
  "mac-e2e": ["Plan checks", "Mac packaged onboarding & Codex proof"],
  static: ["Plan checks", "Static checks (Linux)"],
  voice: ["Plan checks", "Voice tests (Linux)"],
};

type Rehearsal = AsyncDisposable &
  Paths &
  Record<"autofixFile" | "autofixPatch" | "common", string> &
  Record<"agentFailures" | "clock" | "localCalls" | "prs", number> &
  Record<
    | "hasSwiftMac"
    | "isGitHubDown"
    | "isKillingAfterPush"
    | "isMailDown"
    | "isSpareAnswerLost"
    | "isTagRefused",
    boolean
  > &
  Record<"agents" | "logs" | "mails", string[]> & {
    cancelledRuns: number[];
    runs: Run[];
  };

interface GhResult {
  code: number;
  stderr: string;
  stdout: string;
}

const sh = (
  cmd: string[],
  cwd: string,
  extra: Record<string, string | undefined> = {}
): { code: number; out: string } => {
  const res = execSyncResult(cmd, { cwd, env: { ...ENV, ...extra } });
  return { code: res.code, out: `${res.stdout}${res.stderr}` };
};
const git = (cwd: string, ...args: string[]): string => {
  const res = sh(["git", ...args], cwd);
  if (res.code !== 0) {
    throw new Error(`git ${args.join(" ")}: ${res.out}`);
  }
  return res.out.trim();
};
const tip = (r: Rehearsal, branch: string): string =>
  git(r.origin, "rev-parse", `refs/heads/${branch}`);
const fakeSha = (letter: string): string => letter.repeat(SHA_LENGTH);
const ok = (data: unknown): GhResult => ({
  code: 0,
  stderr: "",
  stdout: JSON.stringify(data),
});

/** GitHub's server-side squash of a reviewed PR onto main: no hook runs, as on GitHub. */
const landReviewed = async (
  r: Rehearsal,
  file: string,
  text: string,
  trailer = "reviewed"
): Promise<string> => {
  r.prs += 1;
  git(r.writer, "fetch", "-q", "origin");
  git(r.writer, "checkout", "-q", "--detach", "origin/main");
  await mkdir(join(r.writer, file, ".."), { recursive: true });
  await writeFile(join(r.writer, file), text);
  git(r.writer, "add", file);
  const tree = git(r.writer, "write-tree");
  const message =
    trailer === "reviewed"
      ? `Change ${file} (#${r.prs})\n\nReviewed-landing: ${fakeSha("a")} ${tree} clear\nShown-outcome: synthetic`
      : `Unreviewed ${file}`;
  const commit = git(
    r.writer,
    "commit-tree",
    tree,
    "-p",
    "origin/main",
    "-m",
    message
  );
  git(
    r.writer,
    "push",
    "-q",
    "--no-verify",
    "origin",
    `${commit}:refs/heads/main`
  );
  return commit;
};

const jobConclusionOf = (
  run: Run | undefined,
  name: string
): "success" | "cancelled" | "failure" | "skipped" => {
  if (SKIPPED_BY_DESIGN.has(name) || run?.skipped?.includes(name) === true) {
    return "skipped";
  }
  if (run?.starved?.includes(name) === true) {
    return "cancelled";
  }
  if (run?.failJob !== name) {
    return "success";
  }
  return run.conclusion === "cancelled" ? "cancelled" : "failure";
};

/** GitHub's answer for the jobs of a run's latest attempt. */
const jobsAnswerOf = (run: Run | undefined): string => {
  const runJobs =
    run?.group !== undefined && run.group !== "all"
      ? (JOBS_BY_GROUP[run.group] ?? JOBS)
      : JOBS;
  return JSON.stringify({
    jobs: runJobs.map((name: string, index: number) => {
      const isStarved = run?.starved?.includes(name) === true;
      const isQueued = run?.queued?.includes(name) === true;
      const isPassed = run?.passed?.includes(name) === true;
      const isDone =
        run?.status === "completed" ||
        run?.failJob === name ||
        isStarved ||
        isPassed;
      const isUnstarted =
        isStarved ||
        isQueued ||
        (run?.isUnstarted === true && run.failJob === name);
      return {
        // As GitHub reports a job no runner took.
        [RUNNER_NAME]: isUnstarted ? null : "GitHub Actions 1",
        steps: isUnstarted ? [] : [{ name: "Run" }],
        // GitHub's null for a job still running; any non-passing value reads the same.
        [COMPLETED_AT]: isDone ? (run.completedAt ?? null) : null,
        conclusion: isDone
          ? isPassed
            ? "success"
            : jobConclusionOf(run, name)
          : "",
        id: (run?.id ?? 0) * JOBS.length + index,
        name,
        status: isDone ? "completed" : isQueued ? "queued" : "in_progress",
      };
    }),
  });
};

const pushRun = (
  r: Rehearsal,
  run: Pick<Run, "branch" | "group" | "title">
): number => {
  const id = FIRST_RUN_ID + r.runs.length;
  r.runs.push({
    ...run,
    createdAt: new Date(r.clock).toISOString(),
    headSha: tip(r, run.branch),
    id,
    status: "in_progress",
  });
  return id;
};

/** GitHub's dispatch endpoint: it names the new run only when asked to, else answers 204 with no body. */
const dispatchByApi = (r: Rehearsal, fields: string[]): GhResult => {
  const field = (name: string): string | undefined =>
    fields.find((f) => f.startsWith(`${name}=`))?.slice(name.length + 1);
  const id = pushRun(r, {
    branch: field("ref") ?? "",
    group: field("inputs[group]"),
    title: field("inputs[title]"),
  });
  return field("return_run_details") === "true" && !r.isSpareAnswerLost
    ? ok(Object.fromEntries([["workflow_run_id", id]]))
    : { code: 0, stderr: "", stdout: "" };
};

/** Ref writes and workflow dispatches against the file origin. */
const writeGh = (r: Rehearsal, verb: string, rest: string[]): GhResult => {
  if (rest[1] === "POST") {
    if (WORKFLOW_DISPATCH.test(rest[2] ?? "")) {
      return dispatchByApi(r, rest);
    }
    const cancel = RUN_CANCEL.exec(rest[2] ?? "");
    if (cancel) {
      const id = Number(cancel.groups?.id);
      r.cancelledRuns.push(id);
      const run = r.runs.find((x: Run): boolean => x.id === id);
      if (run !== undefined && run.status !== "completed") {
        run.status = "completed";
        run.conclusion = "cancelled";
      }
      return ok({});
    }
    const ref = rest.find((a: string): boolean => a.startsWith("ref="));
    if (r.isTagRefused && ref?.startsWith("ref=refs/tags/") === true) {
      return { code: 1, stderr: "HTTP 502", stdout: "" };
    }
    const sha = rest.find((a: string): boolean => a.startsWith("sha="));
    git(
      r.origin,
      "update-ref",
      ref?.slice("ref=".length) ?? "",
      sha?.slice("sha=".length) ?? ""
    );
  } else if (rest[1] === "DELETE") {
    const ref = rest.at(-1)?.split("/git/refs/")[1] ?? "";
    sh(["git", "update-ref", "-d", `refs/${ref}`], r.origin);
  } else if (verb === "workflow") {
    const branch = rest[rest.indexOf("--ref") + 1] ?? "";
    const group =
      rest
        .find((a: string): boolean => a.startsWith("group="))
        ?.slice("group=".length) ?? "all";
    pushRun(r, {
      branch,
      group,
      title: rest
        .find((a: string): boolean => a.startsWith("title="))
        ?.slice("title=".length),
    });
  } else {
    const run = r.runs.find((x: Run): boolean => x.id === Number(rest[1]));
    if (run !== undefined) {
      run.attempts = [...(run.attempts ?? []), jobsAnswerOf(run)];
      run.status = "in_progress";
      run.conclusion = undefined;
      run.failJob = undefined;
      run.isUnstarted = false;
      run.starved = undefined;
    }
  }
  return ok({});
};

const runJsonOf = (run: Run | undefined): Record<string, unknown> => ({
  conclusion: run?.conclusion,
  [CREATED_AT]: run?.createdAt,
  [DISPLAY_TITLE]: run?.title ?? "Life CI",
  event: "workflow_dispatch",
  [HEAD_BRANCH]: run?.branch,
  [HEAD_SHA]: run?.headSha,
  id: run?.id,
  path: ".github/workflows/portable.yml",
  repository: { [FULL_NAME]: REPOSITORY },
  [RUN_ATTEMPT]: (run?.attempts?.length ?? 0) + 1,
  status: run?.status,
});

/** Actions reads: the runs of a branch, one run, its jobs. */
const readGh = (r: Rehearsal, path: string): GhResult | undefined => {
  const runOf = (id: string | undefined): Run | undefined =>
    r.runs.find((x: Run): boolean => x.id === Number(id));
  if (path.includes("/workflows/portable.yml/runs")) {
    const branch = RUNS_OF_BRANCH.exec(path)?.groups?.b;
    return ok({
      [WORKFLOW_RUNS]: r.runs
        .filter((x: Run): boolean => x.branch === branch)
        .map(runJsonOf),
    });
  }
  if (r.isGitHubDown) {
    return { code: 1, stderr: "HTTP 502", stdout: "" };
  }
  const jobsOf = JOBS_OF_RUN.exec(path);
  if (jobsOf) {
    const run = runOf(jobsOf.groups?.id);
    const attempt = jobsOf.groups?.attempt;
    return {
      code: 0,
      stderr: "",
      stdout:
        attempt === undefined
          ? jobsAnswerOf(run)
          : (run?.attempts?.[Number(attempt) - 1] ?? ""),
    };
  }
  if (JOB_LOG.test(path)) {
    return { code: 0, stderr: "", stdout: "synthetic failed job log" };
  }
  const single = RUN_OF_ID.exec(path);
  return single ? ok(runJsonOf(runOf(single.groups?.id))) : undefined;
};

const fakeGhOf =
  (r: Rehearsal) =>
  (args: string[]): GhResult => {
    const [verb = "", ...rest] = args;
    const isRefWrite = verb === "api" && rest[0] === "-X";
    if (
      isRefWrite ||
      verb === "workflow" ||
      (verb === "run" && rest[0] === "rerun")
    ) {
      return writeGh(r, verb, rest);
    }
    return (
      readGh(r, rest[0] ?? "") ?? {
        code: 1,
        stderr: `unhandled gh ${args.join(" ")}`,
        stdout: "",
      }
    );
  };

const finishRun = (
  r: Rehearsal,
  conclusion: "success" | "failure" | "cancelled",
  failJob?: string,
  run: Run | undefined = r.runs.at(-1)
): void => {
  if (!run) {
    throw new Error("no run");
  }
  run.completedAt = new Date(r.clock).toISOString();
  run.status = "completed";
  run.conclusion = conclusion;
  run.failJob = failJob;
};

/** The run ends with one job GitHub dropped before any runner took it. */
const starveJob = (
  r: Rehearsal,
  job: string,
  conclusion: "cancelled" | "failure" = "cancelled"
): void => {
  finishRun(r, conclusion, job);
  Object.assign(r.runs.at(-1) ?? {}, { isUnstarted: true });
};

/** One job fails for the code while the rest of the run still runs. */
const failJobEarly = (r: Rehearsal, failJob: string): void => {
  const run = r.runs.at(-1);
  if (!run) {
    throw new Error("no run");
  }
  run.failJob = failJob;
};

// GitHub as the publisher and the pre-push hook read it back: each run and its jobs, from the rehearsal's runs.
const FAKE_GH = `#!/usr/bin/env bun
const answers = JSON.parse(await Bun.file(process.env.LIFE_FAKE_GH ?? "").text());
const path = Bun.argv[3] ?? "";
if (Bun.argv[2] === "api" && path in answers) {
  process.stdout.write(answers[path]);
} else {
  process.exit(1);
}
`;

const writeGitHubAnswers = async (r: Rehearsal): Promise<string> => {
  const answers: Record<string, string> = {};
  for (const run of r.runs) {
    const runPath = `repos/${REPOSITORY}/actions/runs/${run.id}`;
    const jobsPath = `${runPath}/jobs?per_page=${JOBS_PAGE}`;
    answers[runPath] = readGh(r, runPath)?.stdout ?? "";
    answers[jobsPath] = readGh(r, jobsPath)?.stdout ?? "";
    for (const [index, jobs] of (run.attempts ?? []).entries()) {
      answers[`${runPath}/attempts/${index + 1}/jobs?per_page=${JOBS_PAGE}`] =
        jobs;
    }
  }
  const file = join(r.dir, "gh-answers.json");
  await writeFile(file, JSON.stringify(answers));
  const bin = join(r.dir, "bin");
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, "gh"), FAKE_GH);
  await chmod(join(bin, "gh"), EXECUTABLE);
  return file;
};

const publicationOf =
  (r: Rehearsal) =>
  async (args: string[]): Promise<{ code: number; out: string }> => {
    const answers = await writeGitHubAnswers(r);
    return sh(["python3", "-c", PUBLISHER, ...args], r.trusted, {
      ...Object.fromEntries(
        r.isKillingAfterPush ? [["LIFE_TEST_KILL_AFTER_PUSH", "1"]] : []
      ),
      ...ownerDataEnvOf(r.dir),
      ...Object.fromEntries([
        ["LIFE_FAKE_GH", answers],
        ["LIFE_PROMOTION_REPOSITORY", REPOSITORY],
        ["PATH", `${join(r.dir, "bin")}:${Bun.env.PATH ?? ""}`],
        ["PYTHONPATH", join(ROOT, "scripts/doors")],
      ]),
    });
  };

const ioOf = (r: Rehearsal): Io => ({
  agent: (brief: string, title: string, role: string): Promise<string> => {
    if (r.agentFailures > 0) {
      r.agentFailures -= 1;
      return Promise.reject(new Error("launcher down"));
    }
    r.agents.push(`${title}\n[${role}]\n${brief}`);
    return Promise.resolve(`thread-${r.agents.length}`);
  },
  autofix: async (): Promise<{ landed: string; patch: string }> => ({
    landed:
      r.autofixFile === ""
        ? ""
        : await landReviewed(r, r.autofixFile, "formatted"),
    patch: r.autofixPatch,
  }),
  common: r.common,
  gh: fakeGhOf(r),
  // The promoter's own pushes (a picked candidate's branch) run the real pre-push hook.
  git: (
    args: string[],
    cwd: string = r.trusted,
    _timeoutMs?: number,
    env?: Record<string, string | undefined>
  ): string => {
    const res = sh(["git", ...args], cwd, { ...ownerDataEnvOf(r.dir), ...env });
    if (res.code !== 0) {
      throw new Error(`git ${args.join(" ")}: ${res.out}`);
    }
    return res.out.trim();
  },
  gitOk: (args: string[]): boolean =>
    sh(["git", ...args], r.trusted).code === 0,
  hasSwiftMac: r.hasSwiftMac,
  localCheck: (): Promise<typeof LOCAL_PASS> => {
    r.localCalls += 1;
    return Promise.resolve(LOCAL_PASS);
  },
  log: (line: string): Promise<void> => {
    r.logs.push(line);
    return Promise.resolve();
  },
  mail: (subject: string): Promise<boolean> => {
    if (!r.isMailDown) {
      r.mails.push(subject);
    }
    return Promise.resolve(!r.isMailDown);
  },
  now: (): number => r.clock,
  publication: publicationOf(r),
  pushed: (): Set<string> => new Set<string>(),
  repository: REPOSITORY,
});

const advance = (r: Rehearsal, minutes = NEXT_BATCH_MINUTES): void => {
  r.clock += minutes * MINUTE;
};
const step = (r: Rehearsal, isNow = false): Promise<PromotionState> =>
  stepPromotion(ioOf(r), { isNow });
const repairs = (r: Rehearsal): string[] =>
  r.agents.filter((a: string): boolean => a.includes("\n[coordinate]\n"));

/** The coordinator's side: claim the open batch, then report it. */
const coordinate = async (
  r: Rehearsal,
  thread: string,
  outcome: "escalate" | "repaired" | "retry" | "unrepaired",
  causes: {
    hunks?: Record<string, number[]>;
    id: string;
    landed?: string[];
    paths?: string[];
    replace?: boolean;
    status: "fixed" | "unfixed";
  }[]
): Promise<void> => {
  const batch = (await readState(r.common)).repair?.batch ?? "";
  await claimRepair(r.common, batch, thread, r.clock);
  await reportRepair(r.common, {
    batch,
    by: thread,
    causes: JSON.stringify(causes),
    outcome,
  });
};

/** A combined recheck that fails its server tests again. */
const failRecheck = async (r: Rehearsal): Promise<PromotionState> => {
  await step(r);
  finishRun(r, "failure", "Server & script tests (Linux)");
  return step(r);
};

/** Finishes a repaired batch's hosted recheck (scoped precheck when present, then full `group=all` proof). */
const finishRecheck = async (r: Rehearsal): Promise<PromotionState> => {
  finishRun(r, "success");
  const after = await step(r);
  if (after.phase !== "hosted") {
    return after;
  }
  finishRun(r, "success");
  return step(r);
};

/** A batch whose hosted run fails its server tests. */
const failNextBatch = async (r: Rehearsal): Promise<PromotionState> => {
  advance(r);
  await step(r);
  finishRun(r, "failure", "Server & script tests (Linux)");
  return step(r);
};

interface Paths {
  dir: string;
  origin: string;
  trusted: string;
  writer: string;
}

const ownerDataEnvOf = (dir: string): Record<string, string> =>
  Object.fromEntries([["LIFE_OWNER_DATA_DIR", join(dir, "no-data")]]);

/** The real pre-push hook logic, from this checkout's code. Seeding production at main passes it. */
const installHookAndSeed = async (p: Paths): Promise<void> => {
  const hooks = join(p.dir, "hooks");
  await mkdir(hooks);
  await writeFile(
    join(hooks, "pre-push"),
    `#!/bin/sh\ncd "$(git rev-parse --show-toplevel)" || exit 1\nexec bun ${ROOT}/scripts/gates/outgoing.ts\n`
  );
  await chmod(join(hooks, "pre-push"), EXECUTABLE);
  git(p.trusted, "config", "core.hooksPath", hooks);
  const seeded = sh(
    ["git", "push", "-q", "origin", "origin/main:refs/heads/production"],
    p.trusted,
    ownerDataEnvOf(p.dir)
  );
  if (seeded.code !== 0) {
    throw new Error(`seeding production failed: ${seeded.out}`);
  }
  git(p.trusted, "fetch", "-q", "origin");
  git(p.trusted, "checkout", "-q", "--detach", "origin/production");
};

/** A bare origin with one seed commit on main and production, a writer clone and the trusted production checkout. */
const seedOrigin = async (p: Paths): Promise<string> => {
  await mkdir(join(p.dir, "no-data"));
  git(p.dir, "init", "-q", "--bare", "-b", "main", p.origin);
  git(p.dir, "clone", "-q", p.origin, p.writer);
  await writeFile(join(p.writer, "README.md"), "seed\n");
  git(p.writer, "add", ".");
  git(p.writer, "commit", "-qm", "seed");
  git(p.writer, "push", "-q", "origin", "HEAD:main");
  git(p.dir, "clone", "-q", p.origin, p.trusted);
  await installHookAndSeed(p);
  return git(
    p.trusted,
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir"
  );
};

const rehearsalOf = async (): Promise<Rehearsal> => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "life-promotion-")));
  const removeDir = (): Promise<void> =>
    rm(dir, { force: true, recursive: true });
  const paths: Paths = {
    dir,
    origin: join(dir, "origin.git"),
    trusted: join(dir, "production"),
    writer: join(dir, "writer"),
  };
  const common = await seedOrigin(paths).catch(
    async (error: unknown): Promise<never> => {
      await removeDir();
      throw error;
    }
  );
  return {
    ...paths,
    agentFailures: 0,
    agents: [],
    autofixFile: "",
    autofixPatch: "",
    cancelledRuns: [],
    clock: 0,
    common,
    hasSwiftMac: false,
    isGitHubDown: false,
    isKillingAfterPush: false,
    isMailDown: false,
    isSpareAnswerLost: false,
    isTagRefused: false,
    localCalls: 0,
    logs: [],
    mails: [],
    prs: 0,
    runs: [],
    [Symbol.asyncDispose]: removeDir,
  };
};

/** One due batch: a step dispatches, the hosted run passes, the next step promotes. */
const promoteNextBatch = async (r: Rehearsal): Promise<PromotionState> => {
  advance(r);
  await step(r);
  finishRun(r, "success");
  return step(r);
};

/** An emergency PR squash onto production (GitHub, server side). */
const landHotfix = async (r: Rehearsal): Promise<string> => {
  git(r.writer, "fetch", "-q", "origin");
  git(r.writer, "checkout", "-q", "--force", "--detach", "origin/production");
  await writeFile(join(r.writer, "hotfix.md"), "hotfix");
  git(r.writer, "add", "hotfix.md");
  const tree = git(r.writer, "write-tree");
  const hotfix = git(
    r.writer,
    "commit-tree",
    tree,
    "-p",
    "origin/production",
    "-m",
    `Hotfix (#7)\n\nMerged-through-door: ${fakeSha("b")} ${tree}`
  );
  git(
    r.writer,
    "push",
    "-q",
    "--no-verify",
    "origin",
    `${hotfix}:refs/heads/production`
  );
  return hotfix;
};

export const APPROVAL_TOKEN: RegExp =
  /(?<token>[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})/u;
export const CASE_TIMEOUT_MS = 120_000;
export const CLAIM_WAIT_MINUTES = 11;
export const MERGE_PARENT_LINE_PARTS = 3;
export const RUN_LOOKUP_WAIT_MINUTES = 11;
export const SHORT_SHA = 12;
export const SILENT_COORDINATOR_MINUTES = 361;

export type { GhResult, Paths, Rehearsal, Run };
export {
  advance,
  CREATED_AT,
  coordinate,
  FIRST_RUN_ID,
  failJobEarly,
  failNextBatch,
  failRecheck,
  fakeSha,
  finishRecheck,
  finishRun,
  git,
  ioOf,
  starveJob,
  landHotfix,
  landReviewed,
  ownerDataEnvOf,
  promoteNextBatch,
  rehearsalOf,
  repairs,
  sh,
  step,
  tip,
  WORKFLOW_RUNS,
};
