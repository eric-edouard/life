import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { realTime, SECOND } from "../../core/clock";
import { isWindowsRenameBusy, writeWhole } from "../../core/files";
import { LIFE_STATE_DIR } from "../../core/paths";

// Shared production migration progress writer and write-boundary acknowledgement handshake.
// Both Mac (`LifeRecovery`) and Windows (`recover-update.ps1`) read `<host-update>/<attemptId>/migration.json`
// and stamp `<host-update>/<attemptId>/write-boundary.ack` with the quoted attempt ID once they have durably
// transitioned the transaction journal to `migrating` (making rollback permanently impossible).

const HOST_UPDATE_DIR = "host-update";
// The watcher answers only once the installer has gone quiet; under its own 120 s stall limit.
const DEFAULT_ACK_TIMEOUT_MS = 90 * SECOND;
const DEFAULT_HEARTBEAT_MS = 15 * SECOND;

export type MigrationStage =
  | "backingUp"
  | "failed"
  | "migrating"
  | "preflight"
  | "verifying";

export interface MigrationProgressRecord {
  at: number;
  attempt: string;
  error?: string;
  requestWriteBoundary: boolean;
  stage: MigrationStage;
  step?: number;
  total?: number;
  version: string;
}

const ActiveTransactionSchema = z.looseObject({
  id: z.string().min(1),
  old: z.string().min(1).optional(),
  phase: z.string().min(1),
  recoveryProtocol: z.number().int().positive().optional(),
  shape: z.string().optional(),
  target: z.string().min(1),
  targetShape: z.string().nullish(),
});

const MigrationProgressSchema = z.strictObject({
  at: z.number().int().positive(),
  attempt: z.string().min(1),
  error: z.string().optional(),
  requestWriteBoundary: z.boolean(),
  stage: z.enum(["backingUp", "failed", "migrating", "preflight", "verifying"]),
  step: z.number().int().nonnegative().optional(),
  total: z.number().int().positive().optional(),
  version: z.string().min(1),
});

export interface ActiveRecoveryTransaction {
  /** The new version stores data differently, by the packages' own rollback shapes. */
  changesStoredData: boolean;
  id: string;
  old?: string;
  phase: string;
  recoveryProtocol: number;
  target: string;
}

/** Stuck for the user, but over: the watcher has exited and never puts the previous app back. */
const PARKED_PHASES = new Set(["manual", "repairNeeded"]);
/** The update is over: nothing watches, so nothing can put an older app back. */
const SETTLED_PHASES = new Set([
  ...PARKED_PHASES,
  "failed",
  "rolledBack",
  "updated",
]);
const ACKNOWLEDGING_PHASES = new Set(["installing", "preflight", "migrating"]);

export const isParkedPhase = (phase: string): boolean =>
  PARKED_PHASES.has(phase);

const hostUpdateDirOf = (stateDir: string) => join(stateDir, HOST_UPDATE_DIR);

/** Retries briefly when Windows holds a file during atomic replacement (`[IO.File]::Replace`). */
function readUtf8Retried(file: string): string {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return readFileSync(file, "utf8");
    } catch (error) {
      if (attempt >= 5 || !isWindowsRenameBusy(error)) {
        throw error;
      }
      Bun.sleepSync(20 * (attempt + 1));
    }
  }
}

export const hasRecoveryTransactionFile = (
  stateDir = LIFE_STATE_DIR
): boolean => existsSync(join(hostUpdateDirOf(stateDir), "transaction.json"));

/** Reads the active host update transaction journal without depending on `settings()`. */
export function readActiveRecoveryTransaction(
  stateDir = LIFE_STATE_DIR
): ActiveRecoveryTransaction | undefined {
  const file = join(hostUpdateDirOf(stateDir), "transaction.json");
  if (!existsSync(file)) {
    return undefined;
  }
  try {
    const parsed = ActiveTransactionSchema.safeParse(
      JSON.parse(readUtf8Retried(file))
    );
    if (!parsed.success) {
      return undefined;
    }
    const { shape, targetShape } = parsed.data;
    return {
      changesStoredData: Boolean(targetShape) && targetShape !== shape,
      id: parsed.data.id,
      ...(parsed.data.old === undefined ? {} : { old: parsed.data.old }),
      phase: parsed.data.phase,
      recoveryProtocol: parsed.data.recoveryProtocol ?? 1,
      target: parsed.data.target,
    };
  } catch {
    return undefined;
  }
}

const attemptDirOf = (stateDir: string, attemptId: string) =>
  join(hostUpdateDirOf(stateDir), attemptId);

/** Atomically publishes migration progress for the active recovery transaction (or diagnostic state). */
export function writeMigrationProgress(
  progress: MigrationProgressRecord,
  stateDir = LIFE_STATE_DIR
): void {
  const dir = attemptDirOf(stateDir, progress.attempt);
  mkdirSync(dir, { recursive: true });
  writeWhole(join(dir, "migration.json"), JSON.stringify(progress));
}

/** Reads the latest migration progress for the active recovery transaction (used by local `/status/migration`). */
export function readMigrationProgress(stateDir = LIFE_STATE_DIR): {
  active?: ActiveRecoveryTransaction;
  progress?: MigrationProgressRecord;
} {
  const active = readActiveRecoveryTransaction(stateDir);
  if (!active) {
    return {};
  }
  const file = join(attemptDirOf(stateDir, active.id), "migration.json");
  if (!existsSync(file)) {
    return { active };
  }
  try {
    const parsed = MigrationProgressSchema.safeParse(
      JSON.parse(readUtf8Retried(file))
    );
    return parsed.success ? { active, progress: parsed.data } : { active };
  } catch {
    return { active };
  }
}

const hasWriteBoundaryAck = (stateDir: string, attemptId: string): boolean => {
  const file = join(attemptDirOf(stateDir, attemptId), "write-boundary.ack");
  if (!existsSync(file)) {
    return false;
  }
  try {
    const parsed: unknown = JSON.parse(readUtf8Retried(file));
    return parsed === attemptId;
  } catch {
    return false;
  }
};

/**
 * Whether `version` is an update that stores data differently and whose watcher may still put the previous app back:
 * only the commands that lead to the boundary run until then (`buildProgram`).
 */
export function isBeforeWriteBoundary(
  version = process.env.LIFE_VERSION ?? "",
  stateDir = LIFE_STATE_DIR
): boolean {
  const active = readActiveRecoveryTransaction(stateDir);
  return (
    active !== undefined &&
    active.recoveryProtocol >= 2 &&
    active.target === version &&
    active.changesStoredData &&
    !SETTLED_PHASES.has(active.phase) &&
    !hasWriteBoundaryAck(stateDir, active.id)
  );
}

/**
 * Coordinates the write boundary with the active recovery watcher before the first durable storage write.
 * - When no protocol v2+ recovery transaction is under way for `version`, returns `{ acknowledged: false, coordinated: false }`.
 * - When its watcher can no longer acknowledge (`restoring`, `validating`…) or its journal can't be read, throws.
 * - When an active protocol v2+ transaction matches `version`, publishes `requestWriteBoundary: true` and waits
 *   for `<attempt>/write-boundary.ack` matching the attempt ID. Throws if the watcher does not acknowledge in time
 *   so durable writes never proceed while rollback is still armed.
 */
export async function requestWriteBoundary({
  now = realTime,
  pollMs = 100,
  stateDir = LIFE_STATE_DIR,
  step,
  timeoutMs = DEFAULT_ACK_TIMEOUT_MS,
  total,
  version,
}: {
  now?: () => number;
  pollMs?: number;
  stateDir?: string;
  step?: number;
  timeoutMs?: number;
  total?: number;
  version: string;
}): Promise<{
  acknowledged: boolean;
  attemptId?: string;
  coordinated: boolean;
}> {
  const active = readActiveRecoveryTransaction(stateDir);
  if (
    !active &&
    existsSync(join(hostUpdateDirOf(stateDir), "transaction.json"))
  ) {
    throw new Error("The host update's journal can't be read, so no write yet");
  }
  if (
    !active ||
    active.recoveryProtocol < 2 ||
    active.target !== version ||
    SETTLED_PHASES.has(active.phase)
  ) {
    return { acknowledged: false, coordinated: false };
  }
  // Acknowledged once, this update can never be rolled back: a restart or the gateway's own pass goes on.
  if (hasWriteBoundaryAck(stateDir, active.id)) {
    return { acknowledged: true, attemptId: active.id, coordinated: true };
  }
  // A watcher already putting the previous app back never answers: converting now would leave it over converted data.
  if (!ACKNOWLEDGING_PHASES.has(active.phase)) {
    throw new Error(
      `Host update ${active.id} is ${active.phase}: no durable write until it settles`
    );
  }
  writeMigrationProgress(
    {
      at: now(),
      attempt: active.id,
      requestWriteBoundary: true,
      stage: "migrating",
      ...(step === undefined ? {} : { step }),
      ...(total === undefined ? {} : { total }),
      version,
    },
    stateDir
  );
  const deadline = now() + timeoutMs;
  while (now() <= deadline) {
    if (hasWriteBoundaryAck(stateDir, active.id)) {
      return { acknowledged: true, attemptId: active.id, coordinated: true };
    }
    await Bun.sleep(pollMs);
  }
  throw new Error(
    `Recovery watcher did not acknowledge write boundary for attempt ${active.id}`
  );
}

/**
 * Keeps `migration.json`'s heartbeat timestamp fresh during long migrations so the recovery watcher's
 * 120s stall detector never mistakes active work for a dead process.
 */
export function startMigrationHeartbeat(
  initial: Omit<MigrationProgressRecord, "at">,
  {
    intervalMs = DEFAULT_HEARTBEAT_MS,
    now = realTime,
    stateDir = LIFE_STATE_DIR,
  }: {
    intervalMs?: number;
    now?: () => number;
    stateDir?: string;
  } = {}
) {
  let current = initial;
  const beat = () => {
    writeMigrationProgress({ ...current, at: now() }, stateDir);
  };
  beat();
  const timer = setInterval(beat, intervalMs);
  timer.unref();
  return {
    stop() {
      clearInterval(timer);
    },
    update(patch: Partial<Omit<MigrationProgressRecord, "at" | "attempt">>) {
      current = { ...current, ...patch };
      beat();
    },
  };
}
