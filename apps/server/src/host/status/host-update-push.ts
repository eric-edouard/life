import { join } from "node:path";

import { z } from "zod";

import { HOUR, realTime } from "../../core/clock";
import { reportToDeveloper } from "../../core/developer-reporting";
import { readJson, writeJson } from "../../core/files";
import { LIFE_STATE_DIR } from "../../core/paths";
import { notifyPhone } from "../../sources/voice-server/voice-server-push";
import { hasPairedPhone } from "../connector/oauth-store";
import type { HostUpdateStatus } from "./host-update-status";
import { readHostUpdateStatus } from "./host-update-status";
import { isUpdateChecksAllowed } from "./update-checks-policy";

// Tells his phone once per version that a new Life for this computer is ready. It reads what the installed updater
// already found (`status.json`), never a feed of its own, and the push names no version (SECURITY.md, "What leaves the Mac").

const Announced = z.strictObject({
  at: z.number().int(),
  sent: z.boolean(),
  target: z.string(),
});

const local = {
  announced: join(LIFE_STATE_DIR, "watch", "host-update-push.json"),
  dir: join(LIFE_STATE_DIR, "host-update"),
  isEnabled: () => isUpdateChecksAllowed(),
  isPaired: () => hasPairedPhone(),
  now: realTime,
  push: () => notifyPhone({ kind: "hostUpdate.available" }),
};

/** Pushes when an update waits on him and this version was not announced; a refused push is tried again an hour later. */
export async function announceHostUpdate(host = local): Promise<boolean> {
  if (!host.isEnabled() || !host.isPaired()) {
    return false;
  }
  const now = host.now();
  const status = readHostUpdateStatus(host.dir, now)?.status;
  if (
    status?.target === undefined ||
    status.target === status.current ||
    status.deferred === true ||
    !["available", "desktop"].includes(status.phase)
  ) {
    return false;
  }
  const last = Announced.safeParse(readJson(host.announced)).data;
  if (last?.target === status.target && (last.sent || now - last.at < HOUR)) {
    return false;
  }
  const sent = await host.push();
  writeJson(host.announced, { at: now, sent, target: status.target });
  return sent;
}

const Reported = z.strictObject({
  running: z.string().optional(),
  step: z.string().optional(),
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

const reporter = {
  dir: join(LIFE_STATE_DIR, "host-update"),
  now: realTime,
  report: (event: Parameters<typeof reportToDeveloper>[1]) =>
    reportToDeveloper(LIFE_STATE_DIR, event),
  reported: join(LIFE_STATE_DIR, "watch", "host-update-reported.json"),
};

/** Tells the developer, once each, the update steps and failures the installed updater published, and the first run of a new version. */
export function reportHostUpdate(host = reporter): void {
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
  const key = `${step} ${status.target} ${status.attemptId}`;
  if (step !== undefined && last.step !== key) {
    next.step = key;
    if (
      step === "offered" ||
      step === "downloading" ||
      step === "installing"
    ) {
      if (status.target !== undefined) {
        host.report({
          event: "host_update_step",
          from: status.current,
          step,
          to: status.target,
        });
      }
    } else {
      host.report(step);
    }
  }
  if (next.running !== last.running || next.step !== last.step) {
    writeJson(host.reported, next);
  }
}
