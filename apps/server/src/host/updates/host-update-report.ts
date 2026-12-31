import { lstatSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { realTime } from "../../core/clock";
import {
  HostUpdateFailureCause,
  reportToDeveloper,
} from "../../core/developer-reporting";
import { readJson, writeJson } from "../../core/files";
import { hostUpdateDirOf } from "../../core/host-update-dir";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { LIFE_STATE_DIR } from "../../core/paths";
import type { HostUpdateStatus } from "./host-update-status";
import { readHostUpdateStatus } from "./host-update-status";

// The computer's own update as the developer hears of it (SECURITY.md, "What leaves the Mac"): fixed steps and versions.

const Reported = z.strictObject({
  running: z.string().optional(),
  step: z.string().optional(),
  unreadable: z.number().optional(),
});

const REPORTED_STEPS = {
  available: "offered",
  desktop: "offered",
  downloading: "downloading",
  failed: "host_update_failed",
  installing: "installing",
  manual: "host_update_needs_help",
  rolledBack: "host_update_rolled_back",
  waiting: "installing",
} as const;
const reportedStepOf = (phase: HostUpdateStatus["phase"]) =>
  phase === "checking" || phase === "current" || phase === "updated"
    ? undefined
    : REPORTED_STEPS[phase];

const reporterOf = (stateDir: string) => ({
  dir: hostUpdateDirOf(stateDir),
  now: realTime,
  report: (
    event: Parameters<typeof reportToDeveloper>[1],
    updateCause?: z.infer<typeof HostUpdateFailureCause>
  ) =>
    reportToDeveloper(
      stateDir,
      event,
      undefined,
      updateCause === undefined ? undefined : { updateCause }
    ),
  reported: join(stateDir, "watch", "host-update-reported.json"),
});
/** The updater's own word for why, or `other` for one this list doesn't know. */
const causeOf = (reason: string | undefined) =>
  HostUpdateFailureCause.catch("other").parse(reason);
const stepKeyOf = (step: string, target?: string, attemptId?: string) =>
  `${step} ${target} ${attemptId}`;

/**
 * Tells the developer, once, that an update is parked for repair: if the start that finds it so fails too, the watcher
 * that reports the rest never runs.
 */
export function reportParkedUpdate(
  parked: { id: string; target?: string },
  stateDir: string,
  host = reporterOf(stateDir)
): void {
  try {
    const last = Reported.safeParse(readJson(host.reported)).data ?? {};
    const step = stepKeyOf("host_update_needs_help", parked.target, parked.id);
    if (last.step !== step) {
      host.report("host_update_needs_help");
      writeJson(host.reported, { ...last, step });
    }
  } catch (error) {
    // A report never holds the start.
    log("run.error", { ...errorOf(error), step: "host-update.report" });
  }
}

/**
 * Tells the developer, once, that an update's journal couldn't be read: at the start that finds it (`transaction.json`),
 * or once the Mac app or Windows' watcher moved it aside (`transaction.json.unreadable`). Moving it keeps its time.
 */
export function reportUnreadableUpdate(
  file: "transaction.json" | "transaction.json.unreadable",
  stateDir = LIFE_STATE_DIR,
  host = reporterOf(stateDir)
): void {
  try {
    const at = lstatSync(join(host.dir, file), {
      throwIfNoEntry: false,
    })?.mtimeMs;
    const last = Reported.safeParse(readJson(host.reported)).data ?? {};
    if (at !== undefined && last.unreadable !== at) {
      host.report("host_update_needs_help");
      writeJson(host.reported, { ...last, unreadable: at });
    }
  } catch (error) {
    // A report never holds the start.
    log("run.error", { ...errorOf(error), step: "host-update.report" });
  }
}

/** Tells the developer, once each, the update steps and failures the installed updater published, and the first run of a new version. */
export function reportHostUpdate(host = reporterOf(LIFE_STATE_DIR)): void {
  const status = readHostUpdateStatus(host.dir, host.now())?.status;
  if (status === undefined) {
    return;
  }
  const last = Reported.safeParse(readJson(host.reported)).data ?? {};
  const next = { ...last, running: status.current };
  if (last.running !== status.current) {
    host.report({
      event: "host_update_step",
      ...(last.running === undefined ? {} : { from: last.running }),
      step: "started",
      to: status.current,
    });
  }
  const step = reportedStepOf(status.phase);
  const key = step && stepKeyOf(step, status.target, status.attemptId);
  if (step !== undefined && last.step !== key) {
    next.step = key;
    if (step === "offered" || step === "downloading" || step === "installing") {
      if (status.target !== undefined) {
        host.report({
          event: "host_update_step",
          from: status.current,
          step,
          to: status.target,
        });
      }
    } else {
      host.report(
        step,
        step === "host_update_needs_help" ? undefined : causeOf(status.reason)
      );
    }
  }
  if (next.running !== last.running || next.step !== last.step) {
    writeJson(host.reported, next);
  }
}
