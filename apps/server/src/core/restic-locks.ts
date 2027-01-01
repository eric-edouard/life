import { lstatSync, readFileSync, readdirSync, unlinkSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";

import { SECOND } from "./clock";
import { sha256Hex } from "./hash";
import { isLocalRepository } from "./restic";

const LOCK_ID = /^[a-f0-9]{64}$/;
interface Result {
  code: number;
  stdout: string;
  timedOut: boolean;
}

function hasDeadOwner(stdout: string): boolean {
  const lock: unknown = JSON.parse(stdout);
  if (
    lock === null ||
    typeof lock !== "object" ||
    !("hostname" in lock) ||
    lock.hostname !== hostname() ||
    !lock.hostname ||
    !("exclusive" in lock) ||
    typeof lock.exclusive !== "boolean" ||
    !("time" in lock) ||
    typeof lock.time !== "string" ||
    !Number.isFinite(Date.parse(lock.time)) ||
    !("pid" in lock) ||
    typeof lock.pid !== "number" ||
    !Number.isInteger(lock.pid) ||
    lock.pid < 1 ||
    lock.pid > 2_147_483_647
  )
    return false;
  try {
    process.kill(lock.pid, 0);
    return false;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "ESRCH";
  }
}

// Restic unlock treats age alone as stale, even for another computer. Inspect only
// immutable, content-addressed lock records. Never bypass locking on the actual job.
async function removeDeadLocks(
  repository: string,
  probe: (args: string[], timeout: number) => Promise<Result>,
  budget: number
) {
  const deadline = performance.now() + Math.min(budget, 10 * SECOND);
  const dir = join(repository, "locks");
  const root = lstatSync(dir);
  if (!root.isDirectory()) return false;
  let removed = false;
  for (const id of readdirSync(dir)
    .filter((name) => LOCK_ID.test(name))
    .slice(0, 8)) {
    const remaining = Math.floor(deadline - performance.now());
    if (remaining <= 0) break;
    try {
      const path = join(dir, id);
      const file = lstatSync(path);
      if (!file.isFile() || file.size > 16_384) continue;
      const result = await probe(["cat", "lock", id, "--no-lock"], remaining);
      if (result.timedOut || result.code !== 0 || !hasDeadOwner(result.stdout))
        continue;
      const current = lstatSync(dir);
      const entry = lstatSync(path);
      if (
        !current.isDirectory() ||
        current.ino !== root.ino ||
        current.dev !== root.dev ||
        !entry.isFile() ||
        entry.ino !== file.ino ||
        entry.dev !== file.dev ||
        entry.size !== file.size ||
        sha256Hex(readFileSync(path)) !== id
      )
        continue;
      unlinkSync(path);
      removed = true;
    } catch {
      // A disappearing or unreadable lock says nothing about the other owners.
      continue;
    }
  }
  return removed;
}

/** Retry only a refused lock acquisition, never an interrupted or partial write. */
export async function runWithResticLockRecovery<T extends Result>(
  repository: string,
  args: string[],
  timeout: number,
  run: (args: string[], timeout: number) => Promise<T>
): Promise<T> {
  const first = await run(args, timeout);
  if (
    first.code !== 11 ||
    first.timedOut ||
    !repository.trim() ||
    !isLocalRepository(repository)
  )
    return first;
  // Preserve the original contention error if a lock changed or could not be inspected.
  const recovered = await removeDeadLocks(repository, run, timeout).catch(
    () => false
  );
  return recovered ? await run(args, timeout) : first;
}
