// Static-check merge gate: requires green `Static checks (Linux)` on the exact PR head SHA.
// Allows `Static-check-inherited: <reason>` ONLY when `main` itself is
// proven red (`Base / Static checks (Linux)` failed on the PR's run or `Static checks (Linux)` failed on `baseOid`).
import { execSyncResult } from "../shared/script-cli";
import type {
  StaticGateRun,
  StaticGateJob,
  StaticRunVerdict,
  StaticRunClass,
} from "./static-gate-verdict";
import {
  WORKFLOW_FILE,
  STATIC_JOB_NAME,
  ACTIVE_STATUSES,
  GH_DISPATCH_TIMEOUT_MS,
  RUNS_PAGE,
  JOBS_PAGE,
  DEFAULT_WAIT_TIMEOUT_MS,
  DEFAULT_POLL_INTERVAL_MS,
  DEFAULT_JOBS_APPEAR_TIMEOUT_MS,
  MAX_AUTO_RETRIES,
  RunsResponseSchema,
  JobsResponseSchema,
  isTrustedUnfilteredRun,
  isBaseStaticFailed,
  inspectBaseShaStaticRed,
  hasInheritedBypass,
  ghJson,
  needsStaticGate,
  staticRunVerdictOf,
  classifyStaticRun,
} from "./static-gate-verdict";

export type {
  StaticCheckMergeInput,
  StaticGateJob,
  StaticGateRun,
  StaticRunClass,
  StaticRunVerdict,
} from "./static-gate-verdict";
export {
  checkStaticCheckForMerge,
  classifyStaticRun,
  isShaStaticRedOf,
  needsStaticGate,
  staticRunVerdictOf,
} from "./static-gate-verdict";

const hasActiveJob = (jobs: StaticGateJob[]): boolean =>
  jobs.some((job) => ACTIVE_STATUSES.has(job.status));

const runUrlOf = (run: StaticGateRun, repository: string): string =>
  run.html_url ??
  (repository
    ? `https://github.com/${repository}/actions/runs/${run.id}`
    : `run #${run.id}`);

export interface EnsureStaticCheckInput {
  baseOid: string;
  body: string;
  dispatchStaticWorkflow: (
    headRefName: string,
    timeoutMs?: number
  ) => {
    error?: string;
    ok: boolean;
  };
  files: string[];
  headRefName: string;
  headRefOid: string;
  headRepositoryNameWithOwner?: string;
  isBaseShaStaticRed: (
    baseOid: string,
    remainingMs?: () => number
  ) => boolean | "timeout" | undefined;
  isCrossRepository?: boolean;
  isReadOnly?: boolean;
  jobsAppearTimeoutMs?: number;
  log?: (message: string) => void;
  mergeBaseOid: string;
  now?: () => number;
  pollIntervalMs?: number;
  readJobs: (runId: number, timeoutMs?: number) => StaticGateJob[] | undefined;
  readRuns: (sha: string, timeoutMs?: number) => StaticGateRun[] | undefined;
  repository: string;
  sleep?: (ms: number) => void;
  waitTimeoutMs?: number;
}

export interface EnsureStaticCheckOutcome {
  errors: string[];
  waited: boolean;
}

interface InspectedRun {
  classification: StaticRunClass;
  jobs: StaticGateJob[];
  run: StaticGateRun;
}

const inspectTrustedRuns = (
  runs: StaticGateRun[],
  headRefOid: string,
  readJobs: (runId: number) => StaticGateJob[] | undefined,
  hasBudget?: () => boolean
): InspectedRun[] | "timeout" | undefined => {
  const out: InspectedRun[] = [];
  for (const run of runs) {
    if (!isTrustedUnfilteredRun(run, headRefOid)) {
      continue;
    }
    if (hasBudget !== undefined && !hasBudget()) {
      return "timeout";
    }
    const jobs = readJobs(run.id);
    if (hasBudget !== undefined && !hasBudget()) {
      return "timeout";
    }
    if (jobs === undefined) {
      return undefined;
    }
    out.push({ classification: classifyStaticRun(run, jobs), jobs, run });
  }
  return out;
};

/**
 * Ensures `"Static checks (Linux)"` is green on `headRefOid`. In read-only mode (`--check-only` or locked merge),
 * never dispatches or waits. Otherwise (`--prepare`), adopts an active static run or dispatches `group=static` once,
 * polls under one shared deadline (6m), and retries at most once on `cancelled` or proven `actions/checkout` failure.
 */
export const ensureStaticCheckForMerge = (
  input: EnsureStaticCheckInput
): EnsureStaticCheckOutcome => {
  if (!needsStaticGate(input.files)) {
    return { errors: [], waited: false };
  }
  const shortHead = input.headRefOid.slice(0, 12);
  const log =
    input.log ??
    ((message: string): void => {
      process.stderr.write(`${message}\n`);
    });
  const now = input.now ?? Date.now;
  const sleep =
    input.sleep ??
    ((ms: number): void => {
      Bun.sleepSync(ms);
    });
  const waitTimeoutMs = input.waitTimeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS;
  const pollIntervalMs = input.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const jobsAppearTimeoutMs =
    input.jobsAppearTimeoutMs ?? DEFAULT_JOBS_APPEAR_TIMEOUT_MS;
  const deadline = now() + waitTimeoutMs;
  const remainingMs = (): number => deadline - now();
  let waited = false;
  let lastRunUrl: string | undefined;

  const timedOutOutcome = (): EnsureStaticCheckOutcome => {
    const suffix = lastRunUrl === undefined ? "" : ` (${lastRunUrl})`;
    return {
      errors: [
        `Timed out after ${Math.ceil(waitTimeoutMs / 60_000)}m waiting for "${STATIC_JOB_NAME}" on ${shortHead}${suffix}.`,
      ],
      waited,
    };
  };

  const initialRunsBudget = remainingMs();
  if (initialRunsBudget <= 0) {
    return timedOutOutcome();
  }
  const initialRuns = input.readRuns(input.headRefOid, initialRunsBudget);
  if (remainingMs() <= 0) {
    return timedOutOutcome();
  }
  if (initialRuns === undefined) {
    return {
      errors: [
        `Could not verify "${STATIC_JOB_NAME}" on ${shortHead} from GitHub Actions; retry once GitHub is reachable`,
      ],
      waited: false,
    };
  }
  const initialInspected = inspectTrustedRuns(
    initialRuns,
    input.headRefOid,
    (runId) => input.readJobs(runId, remainingMs()),
    () => remainingMs() > 0
  );
  if (initialInspected === "timeout" || remainingMs() <= 0) {
    return timedOutOutcome();
  }
  if (initialInspected === undefined) {
    return {
      errors: [
        `Could not verify "${STATIC_JOB_NAME}" jobs on ${shortHead} from GitHub Actions; retry once GitHub is reachable`,
      ],
      waited: false,
    };
  }
  if (initialInspected.some((item) => item.classification === "green")) {
    return { errors: [], waited: false };
  }
  if (hasInheritedBypass(input.body)) {
    const isBaseRed = initialInspected.some((item) =>
      item.jobs.some(isBaseStaticFailed)
    );
    if (input.mergeBaseOid === input.baseOid && isBaseRed) {
      return { errors: [], waited: false };
    }
    if (remainingMs() <= 0) {
      return timedOutOutcome();
    }
    const baseStaticRed = input.isBaseShaStaticRed(input.baseOid, remainingMs);
    if (baseStaticRed === "timeout" || remainingMs() <= 0) {
      return timedOutOutcome();
    }
    if (baseStaticRed === true) {
      return { errors: [], waited: false };
    }
    if (baseStaticRed === undefined) {
      return {
        errors: [
          `Static-check-inherited refused: could not verify "${STATIC_JOB_NAME}" on origin/main (${input.baseOid.slice(0, 12)}) from GitHub Actions; retry once GitHub is reachable.`,
        ],
        waited: false,
      };
    }
    return {
      errors: [
        `Static-check-inherited refused: origin/main (${input.baseOid.slice(0, 12)}) is not proven red in "${STATIC_JOB_NAME}". Fix the static check failure and re-run \`gh workflow run portable.yml --ref <branch> -f group=static\`.`,
      ],
      waited: false,
    };
  }
  if (input.isReadOnly === true) {
    return {
      errors: [
        `Main requires passing "${STATIC_JOB_NAME}" (~90s) on exact head ${shortHead}. Dispatch \`gh workflow run portable.yml --ref <branch> -f group=static\` and wait for it to pass (or, only when origin/main itself is red, add \`Static-check-inherited: <reason>\` to the PR body).`,
      ],
      waited: false,
    };
  }

  const headRepo = input.headRepositoryNameWithOwner?.trim() ?? "";
  if (
    input.isCrossRepository === true ||
    headRepo === "" ||
    headRepo.toLowerCase() !== input.repository.toLowerCase() ||
    input.headRefName.trim() === ""
  ) {
    return {
      errors: [
        `Refusing to auto-dispatch "${STATIC_JOB_NAME}" for cross-repo/fork PR (${headRepo || "unknown"} !== ${input.repository}); run static checks manually or push to a same-repo branch.`,
      ],
      waited: false,
    };
  }

  const preDispatchRunIds = new Set<number>();
  const ignoredRunIds = new Set<number>();
  let retriesUsed = 0;
  let trackedRunId: number | undefined;
  let pendingJobsSince: number | undefined;
  let dispatched = false;

  const dispatchOnce = (
    reason: string
  ): { error?: string; timedOut: boolean } => {
    const left = remainingMs();
    if (left <= 0) {
      return { timedOut: true };
    }
    log(
      `Dispatching "${STATIC_JOB_NAME}" (${WORKFLOW_FILE} --ref ${input.headRefName} -f group=static; ${reason})...`
    );
    const res = input.dispatchStaticWorkflow(input.headRefName, left);
    if (!res.ok) {
      return remainingMs() <= 0
        ? { timedOut: true }
        : {
            error: `Failed to dispatch "${STATIC_JOB_NAME}" on ${input.headRefName}: ${res.error ?? "unknown error"}`,
            timedOut: false,
          };
    }
    return { timedOut: false };
  };

  const maybeRetry = (
    failedRun: StaticGateRun,
    runs: StaticGateRun[]
  ): { error?: string; timedOut: boolean } => {
    const url = runUrlOf(failedRun, input.repository);
    if (retriesUsed >= MAX_AUTO_RETRIES) {
      return {
        error: `"${STATIC_JOB_NAME}" was cancelled or hit an infra failure again after automatic retry on ${shortHead} (${url}).`,
        timedOut: false,
      };
    }
    retriesUsed += 1;
    ignoredRunIds.add(failedRun.id);
    for (const r of runs) {
      preDispatchRunIds.add(r.id);
    }
    const dispatchedRetry = dispatchOnce(
      `automatic retry ${retriesUsed}/${MAX_AUTO_RETRIES} after cancelled/checkout failure at ${url}`
    );
    if (dispatchedRetry.timedOut) {
      return { timedOut: true };
    }
    return dispatchedRetry.error === undefined
      ? { timedOut: false }
      : {
          error: `${dispatchedRetry.error} (previous run: ${url})`,
          timedOut: false,
        };
  };

  const activeStatic = initialInspected.find(
    (item) =>
      ACTIVE_STATUSES.has(item.run.status) && item.classification === "active"
  );
  const pendingJobsRun = initialInspected.find(
    (item) =>
      ACTIVE_STATUSES.has(item.run.status) &&
      item.classification === "pending-jobs"
  );
  if (activeStatic !== undefined) {
    trackedRunId = activeStatic.run.id;
    lastRunUrl = runUrlOf(activeStatic.run, input.repository);
    log(
      `Waiting for active "${STATIC_JOB_NAME}" on ${shortHead} (${lastRunUrl})...`
    );
  } else if (pendingJobsRun !== undefined) {
    trackedRunId = pendingJobsRun.run.id;
    pendingJobsSince = now();
    lastRunUrl = runUrlOf(pendingJobsRun.run, input.repository);
    log(
      `Waiting briefly for jobs on active workflow run (${lastRunUrl}) to see if it includes "${STATIC_JOB_NAME}"...`
    );
  } else {
    const priorFailed = initialInspected
      .filter((item) => item.classification === "failed")
      .sort((a, b) => b.run.id - a.run.id)[0];
    if (priorFailed !== undefined) {
      return {
        errors: [
          `"${STATIC_JOB_NAME}" failed on ${shortHead} (${runUrlOf(priorFailed.run, input.repository)}); fix the failure and re-run.`,
        ],
        waited: false,
      };
    }
    for (const r of initialRuns) {
      preDispatchRunIds.add(r.id);
    }
    const initialDispatch = dispatchOnce(`head ${shortHead}`);
    if (initialDispatch.timedOut) {
      return timedOutOutcome();
    }
    if (initialDispatch.error !== undefined) {
      return { errors: [initialDispatch.error], waited: false };
    }
    dispatched = true;
    waited = true;
  }

  while (remainingMs() > 0) {
    const beforeSleep = remainingMs();
    if (beforeSleep <= 0) {
      break;
    }
    sleep(Math.min(pollIntervalMs, beforeSleep));
    waited = true;

    const beforeRuns = remainingMs();
    if (beforeRuns <= 0) {
      break;
    }
    const runs = input.readRuns(input.headRefOid, beforeRuns);
    if (remainingMs() <= 0) {
      break;
    }
    if (runs === undefined) {
      return {
        errors: [
          `Could not verify "${STATIC_JOB_NAME}" on ${shortHead} from GitHub Actions while waiting; retry once GitHub is reachable`,
        ],
        waited,
      };
    }
    const inspected = inspectTrustedRuns(
      runs,
      input.headRefOid,
      (runId) => input.readJobs(runId, remainingMs()),
      () => remainingMs() > 0
    );
    if (inspected === "timeout" || remainingMs() <= 0) {
      break;
    }
    if (inspected === undefined) {
      return {
        errors: [
          `Could not verify "${STATIC_JOB_NAME}" jobs on ${shortHead} from GitHub Actions while waiting; retry once GitHub is reachable`,
        ],
        waited,
      };
    }
    if (inspected.some((item) => item.classification === "green")) {
      return { errors: [], waited };
    }

    if (!dispatched) {
      const currentTrackedId = trackedRunId;
      const tracked =
        currentTrackedId === undefined
          ? undefined
          : inspected.find((item) => item.run.id === currentTrackedId);
      if (tracked === undefined || tracked.classification === "not-static") {
        const otherActive = inspected.find(
          (item) =>
            ACTIVE_STATUSES.has(item.run.status) &&
            item.classification === "active"
        );
        if (otherActive !== undefined) {
          trackedRunId = otherActive.run.id;
          lastRunUrl = runUrlOf(otherActive.run, input.repository);
          pendingJobsSince = undefined;
          continue;
        }
        const existingFailed = inspected
          .filter((item) => item.classification === "failed")
          .sort((a, b) => b.run.id - a.run.id)[0];
        if (existingFailed !== undefined) {
          return {
            errors: [
              `"${STATIC_JOB_NAME}" failed on ${shortHead} (${runUrlOf(existingFailed.run, input.repository)}); fix the failure and re-run.`,
            ],
            waited,
          };
        }
        for (const r of runs) {
          preDispatchRunIds.add(r.id);
        }
        const dispatchedNext = dispatchOnce(
          "active run did not include static checks"
        );
        if (dispatchedNext.timedOut) {
          break;
        }
        if (dispatchedNext.error !== undefined) {
          return { errors: [dispatchedNext.error], waited };
        }
        trackedRunId = undefined;
        pendingJobsSince = undefined;
        dispatched = true;
        continue;
      }
      lastRunUrl = runUrlOf(tracked.run, input.repository);
      if (tracked.classification === "active") {
        pendingJobsSince = undefined;
        continue;
      }
      if (tracked.classification === "pending-jobs") {
        // Never auto-dispatch a replacement while this run still has queued/in_progress jobs (e.g. Plan checks).
        if (hasActiveJob(tracked.jobs)) {
          pendingJobsSince = now();
          continue;
        }
        if (
          pendingJobsSince === undefined ||
          now() - pendingJobsSince < jobsAppearTimeoutMs
        ) {
          pendingJobsSince ??= now();
          continue;
        }
        const otherActive = inspected.find(
          (item) =>
            ACTIVE_STATUSES.has(item.run.status) &&
            item.classification === "active"
        );
        if (otherActive !== undefined) {
          trackedRunId = otherActive.run.id;
          lastRunUrl = runUrlOf(otherActive.run, input.repository);
          pendingJobsSince = undefined;
          continue;
        }
        const otherPlanning = inspected.find(
          (item) =>
            item.run.id !== tracked.run.id &&
            ACTIVE_STATUSES.has(item.run.status) &&
            item.classification === "pending-jobs" &&
            hasActiveJob(item.jobs)
        );
        if (otherPlanning !== undefined) {
          trackedRunId = otherPlanning.run.id;
          lastRunUrl = runUrlOf(otherPlanning.run, input.repository);
          pendingJobsSince = now();
          continue;
        }
        const existingFailed = inspected
          .filter((item) => item.classification === "failed")
          .sort((a, b) => b.run.id - a.run.id)[0];
        if (existingFailed !== undefined) {
          return {
            errors: [
              `"${STATIC_JOB_NAME}" failed on ${shortHead} (${runUrlOf(existingFailed.run, input.repository)}); fix the failure and re-run.`,
            ],
            waited,
          };
        }
        for (const r of runs) {
          preDispatchRunIds.add(r.id);
        }
        const dispatchedNext = dispatchOnce(
          "no active run includes static checks"
        );
        if (dispatchedNext.timedOut) {
          break;
        }
        if (dispatchedNext.error !== undefined) {
          return { errors: [dispatchedNext.error], waited };
        }
        trackedRunId = undefined;
        pendingJobsSince = undefined;
        dispatched = true;
        continue;
      }
      if (tracked.classification === "retryable") {
        const retried = maybeRetry(tracked.run, runs);
        if (retried.timedOut) {
          break;
        }
        if (retried.error !== undefined) {
          return { errors: [retried.error], waited };
        }
        trackedRunId = undefined;
        pendingJobsSince = undefined;
        dispatched = true;
        continue;
      }
      return {
        errors: [
          `"${STATIC_JOB_NAME}" failed on ${shortHead} (${lastRunUrl}); fix the failure and re-run.`,
        ],
        waited,
      };
    }

    const current = inspected
      .filter(
        (item) =>
          !preDispatchRunIds.has(item.run.id) &&
          !ignoredRunIds.has(item.run.id) &&
          item.classification !== "not-static"
      )
      .sort((a, b) => b.run.id - a.run.id)[0];
    if (current === undefined) {
      continue;
    }
    lastRunUrl = runUrlOf(current.run, input.repository);
    if (
      current.classification === "active" ||
      current.classification === "pending-jobs"
    ) {
      continue;
    }
    if (current.classification === "retryable") {
      const retried = maybeRetry(current.run, runs);
      if (retried.timedOut) {
        break;
      }
      if (retried.error !== undefined) {
        return { errors: [retried.error], waited };
      }
      continue;
    }
    return {
      errors: [
        `"${STATIC_JOB_NAME}" failed on ${shortHead} (${lastRunUrl}); fix the failure and re-run.`,
      ],
      waited,
    };
  }

  return timedOutOutcome();
};

export const createGitHubStaticGateReader = (repository: string) => {
  const readRuns = (
    sha: string,
    timeoutMs?: number
  ): StaticGateRun[] | undefined =>
    ghJson(
      `repos/${repository}/actions/workflows/${WORKFLOW_FILE}/runs?head_sha=${sha}&per_page=${RUNS_PAGE}`,
      RunsResponseSchema,
      timeoutMs
    )?.workflow_runs;
  const readJobs = (
    runId: number,
    timeoutMs?: number
  ): StaticGateJob[] | undefined =>
    ghJson(
      `repos/${repository}/actions/runs/${runId}/jobs?per_page=${JOBS_PAGE}`,
      JobsResponseSchema,
      timeoutMs
    )?.jobs;
  const dispatchStaticWorkflow = (
    headRefName: string,
    timeoutMs?: number
  ): { error?: string; ok: boolean } => {
    const timeout =
      timeoutMs === undefined
        ? GH_DISPATCH_TIMEOUT_MS
        : Math.min(GH_DISPATCH_TIMEOUT_MS, Math.floor(timeoutMs));
    if (timeout <= 0) {
      return { error: "wait deadline exceeded before dispatch", ok: false };
    }
    const res = execSyncResult(
      [
        "gh",
        "workflow",
        "run",
        WORKFLOW_FILE,
        "--repo",
        repository,
        "--ref",
        headRefName,
        "-f",
        "group=static",
      ],
      { timeout }
    );
    if (res.code !== 0) {
      return {
        error:
          res.stderr.trim() ||
          res.stdout.trim() ||
          `gh workflow run exited ${res.code}`,
        ok: false,
      };
    }
    return { ok: true };
  };
  return {
    dispatchStaticWorkflow,
    isBaseShaStaticRed: (
      baseOid: string,
      remainingMs?: () => number
    ): boolean | "timeout" | undefined => {
      if (remainingMs !== undefined && remainingMs() <= 0) {
        return "timeout";
      }
      const runs = readRuns(baseOid, remainingMs?.());
      if (remainingMs !== undefined && remainingMs() <= 0) {
        return "timeout";
      }
      return runs === undefined
        ? undefined
        : inspectBaseShaStaticRed(
            runs,
            (runId) => readJobs(runId, remainingMs?.()),
            baseOid,
            remainingMs === undefined ? undefined : () => remainingMs() > 0
          );
    },
    readJobs,
    readRuns,
    readVerdictForHead: (headRefOid: string): StaticRunVerdict | undefined => {
      const runs = readRuns(headRefOid);
      return runs === undefined
        ? undefined
        : staticRunVerdictOf(runs, readJobs, headRefOid);
    },
  };
};
