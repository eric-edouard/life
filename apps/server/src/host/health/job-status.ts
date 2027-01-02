import { join } from "node:path";

import { clock, HOUR, MIN } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { LIFE_STATE_DIR } from "../../core/paths";
import type { SourceName } from "../../core/source-name";
import { SOURCE_NAMES } from "../../core/source-name";

const JOB_FAILURE_LOOP = 3;
const NIGHT_MAX_HOURS = 8;
const BACKUP_MAX_HOURS = 6;
const POLL_GRACE_MINUTES = 5;

const JOB_STATUS = join(LIFE_STATE_DIR, "jobs");

// Every supervised job is declared here: a name that isn't does not compile (`JobName`), so none is left out of the
// health read. The agent service tells its own health (`agent-service-health.ts`).
// Only current declarations are read; retired files cannot keep a warning alive.
const NAMED_JOB_TIMEOUTS = {
  backfill: NIGHT_MAX_HOURS * HOUR,
  backup: BACKUP_MAX_HOURS * HOUR,
  "chat-sync.changed": undefined,
  "chat-sync.files": undefined,
  "chat-sync.imessage-typing": undefined,
  "chat-sync.index": undefined,
  "chat-sync.reach": undefined,
  "chat-sync.sync": 2 * MIN,
  "chat-sync.translations": undefined,
  "chat-sync.typing": undefined,
  "gateway.start": POLL_GRACE_MINUTES * MIN,
  nightly: NIGHT_MAX_HOURS * HOUR,
  "screen-words": undefined,
  "todo.pull": POLL_GRACE_MINUTES * MIN,
  "voice.start": 2 * HOUR,
  "watch.access-seen": undefined,
  "watch.apple-health": undefined,
  "watch.appointments": undefined,
  // Up to four chunks of model calls a pass, each up to 9 min on the live log (22 Dec 2026).
  "watch.arrivals": HOUR,
  // A start waits for another change of the bridges, then for the homeserver.
  "watch.bridges": 5 * MIN,
  "watch.chat-filters": HOUR / 2,
  "watch.describe": HOUR / 2,
  "watch.done-seen": undefined,
  "watch.draft-files": undefined,
  // Measuring Life's folder takes up to 10 min on a large memory.
  "watch.encryption": 15 * MIN,
  "watch.send-files": undefined,
  "watch.embed": HOUR / 2,
  // Its first run downloads the model.
  "watch.embedder-model": 2 * HOUR,
  "watch.exact-alerts": undefined,
  "watch.files": undefined,
  "watch.host-update": undefined,
  "watch.card-visuals": HOUR / 2,
  "watch.icons": undefined,
  // The first pass writes every open matter's briefing, two calls at a time.
  "watch.matter-briefing": HOUR,
  "watch.matter-waits": undefined,
  "watch.message-translations": undefined,
  "watch.never-sleep": undefined,
  "watch.paused-imports": undefined,
  // The first pass writes everyone's page, two calls at a time.
  "watch.person-now": HOUR,
  // Up to 10 minutes a person, two at a time: the first pass draws everyone.
  "watch.person-portrait": 3 * HOUR,
  "watch.pictures": undefined,
  "watch.plugin-sources": undefined,
  "watch.poll": POLL_GRACE_MINUTES * MIN,
  "watch.process-logs": undefined,
  "watch.requests_for_owner": undefined,
  "watch.resources": undefined,
  "watch.sign-back-in": undefined,
  "watch.sign-ins": undefined,
  "watch.style-refresh": HOUR / 2,
  "watch.today": HOUR / 2,
  "watch.todo-list": undefined,
  "watch.unlock-asks": MIN,
  "watch.voice-naming": undefined,
  "watch.withdraw": POLL_GRACE_MINUTES * MIN,
} satisfies Record<string, number | undefined>;

type JobName =
  | keyof typeof NAMED_JOB_TIMEOUTS
  | `archive.${SourceName}`
  | `chat-sync.in-place.${SourceName}`;

const JOB_TIMEOUTS: Record<string, number | undefined> = {
  ...NAMED_JOB_TIMEOUTS,
  ...Object.fromEntries(
    SOURCE_NAMES.flatMap((name) => [
      [`archive.${name}`, POLL_GRACE_MINUTES * MIN],
      [`chat-sync.in-place.${name}`, MIN],
    ])
  ),
};
const jobTimeoutOf = (job: {
  name: string;
  timeout?: number;
  every: number;
}): number => job.timeout ?? JOB_TIMEOUTS[job.name] ?? job.every;

// Healthy hot runs stay in memory. Persist only a health transition, failure-loop threshold or real overrun.
const healthKeyOf = (status: JobStatus | undefined): string =>
  JSON.stringify(
    status && [
      status.isOff,
      Math.min(status.consecutiveFailures ?? 0, JOB_FAILURE_LOOP),
      status.lastError,
      status.missingSetup,
      Boolean(status.startedAt),
      status.pid,
      status.timeout,
    ]
  );

/** What a job says it can't work without, when the job itself read that it is missing: never guessed from an error's words. */
type MissingSetup = "screen_recording" | "text_reading";

/** A run that failed only for want of a step of setup he alone can do. */
class MissingSetupError extends Error {
  readonly missingSetup: MissingSetup;
  constructor(message: string, missingSetup: MissingSetup) {
    super(message);
    this.missingSetup = missingSetup;
  }
}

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
  /** Set by the last failure alone: a run that worked, or failed otherwise, clears it. */
  missingSetup: MissingSetup;
  startedAt: string;
}>;

interface JobDefinition<T, A extends unknown[]> {
  every: number;
  failureOf?: (value: T) => string | undefined;
  isOn?: () => boolean;
  /** Logs only an outage's first failure, as the watcher's poll does: a retry every 30 s is not a line each time. */
  isQuietWhileFailing?: boolean;
  name: JobName;
  onFailure?: (error: unknown) => void;
  persistRuns?: boolean;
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
    timeout: jobTimeoutOf(job),
  };
  if (
    previous?.startedAt !== undefined &&
    previous.startedAt !== "" &&
    previous.pid !== process.pid
  ) {
    status.lastError = "process exited before completion";
    status.lastFailedAt = previous.startedAt;
    status.consecutiveFailures = (previous.consecutiveFailures ?? 0) + 1;
  }
  return status;
};
const failureReporter =
  (
    job: Pick<
      JobDefinition<unknown, never[]>,
      "isQuietWhileFailing" | "name" | "onFailure"
    >,
    status: JobStatus,
    now: () => string
  ) =>
  (error: unknown): void => {
    status.lastError = errorOf(error).error;
    status.missingSetup =
      error instanceof MissingSetupError ? error.missingSetup : undefined;
    status.consecutiveFailures = (status.consecutiveFailures ?? 0) + 1;
    status.lastFailedAt = now();
    if (job.onFailure) {
      job.onFailure(error);
    } else if (
      job.isQuietWhileFailing !== true ||
      status.consecutiveFailures === 1
    ) {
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
  let latest = deps.read();
  let persisted = latest && { ...latest };
  // Bookkeeping only: a status file that cannot be written is logged, never a reason not to run the job.
  const save = (status: JobStatus): void => {
    if (healthKeyOf(status) === healthKeyOf(persisted)) {
      return;
    }
    try {
      deps.write(status);
      persisted = { ...status };
    } catch (error) {
      log("run.error", { ...errorOf(error), step: job.name });
    }
  };
  const run = async (...args: A) => {
    if (isRunning) {
      return undefined;
    }
    const status = startedJobStatus(job, latest, deps.now());
    latest = status;
    if (status.isOff === true) {
      status.startedAt = undefined;
      save(status);
      return undefined;
    }
    isRunning = true;
    const failed = failureReporter(job, status, deps.now);
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      if (job.persistRuns ?? job.every >= MIN) {
        save(status);
      } else {
        deadline = setTimeout(() => save(status), status.timeout);
        deadline.unref();
      }
      const value = await job.run(...args);
      const failure = job.failureOf?.(value);
      if (failure !== undefined && failure !== "") {
        failed(new Error(failure));
      } else {
        Object.assign(status, {
          consecutiveFailures: 0,
          lastOkAt: deps.now(),
          missingSetup: undefined,
        });
      }
      return { ok: true as const, value };
    } catch (e) {
      failed(e);
      return { error: e, ok: false as const };
    } finally {
      clearTimeout(deadline);
      status.startedAt = undefined;
      save(status);
      isRunning = false;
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
    timeout: jobTimeoutOf(job),
  };
};

/** Every declared job: one with no record has never run, or never said so. */
const DECLARED_JOBS = Object.keys(JOB_TIMEOUTS);

/** One small machine record per declared job, never the historical run log. */
const readJobStatuses = (now = clock().getTime()) =>
  Object.keys(JOB_TIMEOUTS).flatMap((name) => {
    const status = readJson<JobStatus>(join(JOB_STATUS, `${name}.json`));
    if (!status || status.name !== name) {
      return [];
    }
    // Use current policy even when an older process wrote a retired timeout.
    const current = {
      ...status,
      timeout: JOB_TIMEOUTS[name] ?? status.every,
    };
    return [{ ...current, state: jobStateOf(current, now) }];
  });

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
  if (status.isOff === true) {
    return "off";
  }
  if (status.startedAt !== undefined && status.startedAt !== "") {
    if (!alive(status.pid)) {
      return "failed";
    }
    return now - Date.parse(status.startedAt) >= status.timeout
      ? "stuck"
      : "running";
  }
  if (
    (status.consecutiveFailures ?? 0) > 0 ||
    (status.lastFailedAt !== undefined &&
      status.lastFailedAt !== "" &&
      (status.lastOkAt === undefined ||
        status.lastOkAt === "" ||
        Date.parse(status.lastFailedAt) > Date.parse(status.lastOkAt)))
  ) {
    return "failed";
  }
  return "ok";
};

export type { JobName, JobStatus, MissingSetup };

export {
  DECLARED_JOBS,
  JOB_FAILURE_LOOP,
  jobStateOf,
  MissingSetupError,
  readJobStatuses,
  supervisedJob,
};
