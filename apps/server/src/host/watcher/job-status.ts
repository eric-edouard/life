import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { clock } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { LIFE_STATE_DIR } from "../../core/paths";

const JOB_STATUS = join(LIFE_STATE_DIR, "jobs");

type JobStatus = {
  every: number;
  name: string;
  pid: number;
  timeout: number;
} & Partial<{
  consecutiveFailures: number;
  isOff: boolean;
  lastError: string;
  lastFailedAt: string;
  lastOkAt: string;
  startedAt: string;
}>;

interface JobDefinition<T, A extends unknown[]> {
  every: number;
  failureOf?: (value: T) => string | undefined;
  isOn?: () => boolean;
  name: string;
  onFailure?: (error: unknown) => void;
  run: (...args: A) => T | Promise<T>;
  timeout?: number;
}
const startedJobStatus = (
  job: Pick<
    JobDefinition<unknown, never[]>,
    "every" | "isOn" | "name" | "timeout"
  >,
  previous: JobStatus | undefined,
  now: string
): JobStatus => {
  const status: JobStatus = {
    ...previous,
    every: job.every,
    isOff: job.isOn?.() === false,
    name: job.name,
    pid: process.pid,
    startedAt: now,
    timeout: job.timeout ?? job.every,
  };
  if (previous?.startedAt && previous.pid !== process.pid) {
    status.lastError = "process exited before completion";
    status.lastFailedAt = previous.startedAt;
    status.consecutiveFailures = (previous.consecutiveFailures ?? 0) + 1;
  }
  return status;
};
const failureReporter =
  (
    job: Pick<JobDefinition<unknown, never[]>, "name" | "onFailure">,
    status: JobStatus,
    now: () => string
  ) =>
  (error: unknown): void => {
    status.lastError = errorOf(error).error;
    status.consecutiveFailures = (status.consecutiveFailures ?? 0) + 1;
    status.lastFailedAt = now();
    if (job.onFailure) {
      job.onFailure(error);
    } else {
      log("run.error", { ...errorOf(error), step: job.name });
    }
  };

/** One named job at a time. A status timeout reports a stuck writer, never releases it. */
const supervisedJob = <T, A extends unknown[]>(
  job: JobDefinition<T, A>,
  deps = {
    now: (): string => clock().toISOString(),
    read: () => readJson<JobStatus>(join(JOB_STATUS, `${job.name}.json`)),
    write: (status: JobStatus): void =>
      writeJson(join(JOB_STATUS, `${job.name}.json`), status),
  }
) => {
  let isRunning = false;
  const run = async (...args: A) => {
    if (isRunning) {
      return;
    }
    const status = startedJobStatus(job, deps.read(), deps.now());
    if (status.isOff) {
      status.startedAt = undefined;
      deps.write(status);
      return;
    }
    isRunning = true;
    const failed = failureReporter(job, status, deps.now);
    try {
      deps.write(status);
      const value = await job.run(...args);
      const failure = job.failureOf?.(value);
      if (failure) {
        failed(new Error(failure));
      } else {
        Object.assign(status, { lastOkAt: deps.now(), consecutiveFailures: 0 });
      }
      return { ok: true as const, value };
    } catch (e) {
      failed(e);
      return { error: e, ok: false as const };
    } finally {
      status.startedAt = undefined;
      try {
        deps.write(status);
      } finally {
        isRunning = false;
      }
    }
  };
  const runSafely = (...args: A) =>
    run(...args).catch((error: unknown) => {
      log("run.error", { ...errorOf(error), step: job.name });
      return { error, ok: false as const };
    });
  return {
    ...job,
    /** Direct callers retain the domain return value and original thrown failure. */
    perform: async (...args: A) => {
      const result = await runSafely(...args);
      if (result && !result.ok) {
        throw result.error;
      }
      return result?.value;
    },
    run: runSafely,
    start: (...args: A): void => {
      run(...args).catch((error: unknown) => {
        log("run.error", { ...errorOf(error), step: job.name });
      });
    },
    timeout: job.timeout ?? job.every,
  };
};

/** One small machine record per declared job, never the historical run log. */
const readJobStatuses = (now = clock().getTime()) => {
  const files = existsSync(JOB_STATUS) ? readdirSync(JOB_STATUS) : [];
  return files
    .filter((name): boolean => name.endsWith(".json"))
    .flatMap((file) => {
      const status = readJson<JobStatus>(join(JOB_STATUS, file));
      if (!status) {
        return [];
      }
      const state = jobStateOf(status, now);
      return [{ ...status, state }];
    });
};

/** A timeout is a read-time warning; neither a warning nor a dead process releases a service lock here. */
const jobStateOf = (
  status: JobStatus,
  now: number,
  alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }
): "ok" | "failed" | "running" | "off" | "stuck" => {
  if (status.isOff) {
    return "off";
  }
  if (status.startedAt) {
    if (!alive(status.pid)) {
      return "failed";
    }
    return now - Date.parse(status.startedAt) >= status.timeout
      ? "stuck"
      : "running";
  }
  if (
    (status.consecutiveFailures ?? 0) > 0 ||
    (status.lastFailedAt &&
      (!status.lastOkAt ||
        Date.parse(status.lastFailedAt) > Date.parse(status.lastOkAt)))
  ) {
    return "failed";
  }
  return "ok";
};

export type { JobStatus };

export { jobStateOf, readJobStatuses, supervisedJob };
