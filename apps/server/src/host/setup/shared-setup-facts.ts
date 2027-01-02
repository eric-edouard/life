import type { Settings } from "../../core/settings";
import { isBackupOn } from "../../core/settings";
import {
  connectorAddressOf,
  connectorOrigin,
} from "../connector/connector-http";
import {
  readWebAddressCertInfo,
  readWebAddressState,
  remoteOf,
} from "../connector/web-address-state";
import type { BackupProblem } from "../health/backup-status";
import { backupProblemOf, readBackup } from "../health/backup-status";
import { readBackupTarget } from "../platform/backup-target";
import { mustSetupShowKey } from "./setup-key-page";

// Where a step stands both among the setup steps (`../status/setup-steps.ts`) and at the computer (`mac-steps.ts`): one
// fact each, so the card that says a thing stopped never opens a page that says it is on.

/** What the facts say of a step, before a skip or an opened Mac step. */
export type SetupStepFact =
  | { isTested: boolean; state: "done" }
  | {
      by?: "phone";
      problem?: BackupProblem;
      reason?: string;
      state: "broken" | "needed";
    }
  | { state: "unknown" }
  | { state: "working" }
  /** He turned it off by its own setting: `undo` turns it on again. */
  | { state: "skipped"; undo: { key: string; value: unknown } };

export const done = (isTested: boolean): SetupStepFact => ({
  isTested,
  state: "done",
});
export const needed = (reason?: string): SetupStepFact => ({
  state: "needed",
  ...(reason === undefined ? {} : { reason }),
});
/** What is wrong and what he does there. A failed copy is tried again by itself (`decide`). */
const REPAIR: Record<BackupProblem, string> = {
  full: "The disk for your backup is full. Free some space on it: Life tries again by itself.",
  gone: "Life couldn’t find your backup’s folder. If it’s on a drive, plug it in. Life tries again at its next backup.",
  late: "No backup finished in the last two days.",
  unchecked: "The last backup was made, but checking it failed.",
  unfinished: "The last backup didn’t finish. Life tries again by itself.",
};

/** The backup, by the overview's own rule of when one is late or failed. Pure. */
export function backupStepOf(
  backup: Settings["backup"],
  isPasswordRead: boolean,
  last: ReturnType<typeof readBackup>,
  now: Date,
  keyPending = false
): SetupStepFact {
  if (keyPending) return needed("Save your backup recovery key.");
  if (backup === undefined) {
    return needed();
  }
  if (!isBackupOn({ backup })) {
    // One never set up has nothing to turn on: its choice is forgotten.
    return {
      state: "skipped",
      undo: { key: "backup", value: "repository" in backup ? true : null },
    };
  }
  const problem = backupProblemOf(last ?? {}, now);
  if (isPasswordRead && problem === undefined) {
    return done(last?.okAt !== undefined);
  }
  return {
    ...(isPasswordRead && problem !== undefined ? { problem } : {}),
    reason:
      isPasswordRead && problem !== undefined
        ? REPAIR[problem]
        : "Life can’t read your backup’s password.",
    state: last?.okAt === undefined ? "needed" : "broken",
  };
}

/** The backup as it stands now. */
export const readBackupStep = async (
  { backup }: Pick<Settings, "backup">,
  now: Date
): Promise<SetupStepFact> =>
  backupStepOf(
    backup,
    // A backup turned off never runs its password's command.
    isBackupOn({ backup }) && (await readBackupTarget()) !== undefined,
    readBackup(),
    now,
    mustSetupShowKey()
  );

/** A custom origin is configured but untested. Only Life's own certificate can prove an outage. */
export function readReachStep(now: Date, origin = connectorOrigin()): SetupStepFact {
  if (connectorAddressOf(origin).connectorAddress === undefined) return needed();
  try {
    const { address } = readWebAddressState();
    if (address === undefined || origin !== `https://${address}`) return done(false);
    const expires = readWebAddressCertInfo()?.notAfter.toISOString() ?? null;
    const remote = remoteOf(origin, { address: origin, expires }, now);
    if (remote === "stopped") {
      return { reason: "Life’s web address certificate expired.", state: "broken" };
    }
    return remote === "on" ? done(false) : { state: "unknown" };
  } catch {
    return { state: "unknown" };
  }
}
