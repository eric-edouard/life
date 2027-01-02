import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { releasePath, takeOwned } from "@life/server/src/core/lock";
import { MACHINE_DIR } from "@life/server/src/core/platform";

import { readJson, writeJson } from "../../apps/server/src/core/files";

// What the replay's copies share (`replay.ts`, `replay-checks.ts`): their settings stripped of every writer outward,
// and one copy process at a time on this Mac.

/** Where the replay keeps its copies, in Life's folder on this Mac (never a checkout). */
export const COPIES = join(MACHINE_DIR, "replay");

/**
 * A measured copy's settings, rewritten in place at `file`: no writer outward (his to-do list, calendars, mail,
 * backup), no connector of his (a copy's is served on loopback, never his tunnel) and no agents repo.
 */
export function writeMeasuredSettings(file: string) {
  const {
    appointmentsCalendar: _a,
    backup: _b,
    connector: _c,
    nightlyReportAccount: _n,
    pastCalendar: _p,
    todoList: _t,
    ...kept
  } = readJson<Record<string, unknown>>(file) ?? {};
  if (typeof kept.agentService === "object" && kept.agentService !== null) {
    kept.agentService = { ...kept.agentService, agentsRepo: undefined };
  }
  writeJson(file, kept);
}

/**
 * Runs `run` as the one replay process on this Mac (a lock file in `COPIES`, stale once its process is gone): a copy
 * being made, its clones and its ports are never shared.
 */
export async function alone<T>(run: () => Promise<T>) {
  mkdirSync(COPIES, { mode: 0o700, recursive: true });
  const lock = join(COPIES, "run.lock");
  const owner = takeOwned(lock);
  if (owner === null || owner === "") {
    throw new Error(`another replay process holds ${lock}`);
  }
  try {
    return await run();
  } finally {
    releasePath(lock, owner);
  }
}
