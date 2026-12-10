import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { clock } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { LIFE_STATE_DIR } from "../../core/paths";

const JOB_STATUS = join(LIFE_STATE_DIR, "jobs");

export interface JobStatus {
  consecutiveFailures?: number;
  every: number;
  isOff?: boolean;
  lastError?: string;
  lastFailedAt?: string;
  lastOkAt?: string;
  name: string;
  pid: number;
  startedAt: string | null;
  timeout: number;
}

/** One named job at a time. A status timeout reports a stuck writer, never releases it. */
export function supervisedJob<T, A extends unknown[]>(
  job: {
    every: number;
    failureOf?: (value: T) => string | undefined;
    isOn?: () => boolean;
    name: string;
    run: (...args: A) => T | Promise<T>;
    onFailure?: (error: unknown) => void;
    timeout?: number;
  },
  deps = {
    now: () => clock().toISOString(),
    read: () => readJson<JobStatus>(join(JOB_STATUS, `${job.name}.json`)),
    write: (status: JobStatus) =>
      writeJson(join(JOB_STATUS, `${job.name}.json`), status),
  }
) {
  let running = false;
  const run = async (...args: A) => {
    if (running) {
      return;
    }
    const previous = deps.read();
    const status: JobStatus = {
      ...previous,
      every: job.every,
      isOff: job.isOn?.() === false,
      name: job.name,
      pid: process.pid,
      startedAt: deps.now(),
      timeout: job.timeout ?? job.every,
    };
    if (status.isOff) {
      status.startedAt = null;
      deps.write(status);
      return;
    }
    if (previous?.startedAt && previous.pid !== process.pid) {
      status.lastError = "process exited before completion";
      status.lastFailedAt = previous.startedAt;
      status.consecutiveFailures = (previous.consecutiveFailures ?? 0) + 1;
    }
    running = true;
    const failed = (error: unknown) => {
      status.lastError = (error as Error).message;
      status.consecutiveFailures = (status.consecutiveFailures ?? 0) + 1;
      status.lastFailedAt = deps.now();
      if (job.onFailure) {
        job.onFailure(error);
      } else {
        log("run.error", { ...errorOf(error), step: job.name });
      }
    };
    try {
      deps.write(status);
      const value = await job.run(...args);
      const failure = job.failureOf?.(value);
      if (failure) {
        failed(new Error(failure));
      } else {
        status.lastOkAt = deps.now();
        status.consecutiveFailures = 0;
      }
      return { ok: true as const, value };
    } catch (e) {
      failed(e);
      return { error: e, ok: false as const };
    } finally {
      status.startedAt = null;
      try {
        deps.write(status);
      } finally {
        running = false;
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
    timeout: job.timeout ?? job.every,
  };
}

/** One small machine record per declared job, never the historical run log. */
export function readJobStatuses(now = clock().getTime()) {
  const files = existsSync(JOB_STATUS) ? readdirSync(JOB_STATUS) : [];
  return files
    .filter((name) => name.endsWith(".json"))
    .flatMap((file) => {
      const status = readJson<JobStatus>(join(JOB_STATUS, file));
      if (!status) {
        return [];
      }
      const state = jobStateOf(status, now);
      return [{ ...status, state }];
    });
}

/** A timeout is a read-time warning; neither a warning nor a dead process releases a service lock here. */
export function jobStateOf(
  status: JobStatus,
  now: number,
  alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }
) {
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
}
