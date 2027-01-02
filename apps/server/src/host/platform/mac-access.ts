import { closeSync, openSync, statfsSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

import { z } from "zod";

import { forgetCached } from "../../core/cached";
import { clock, MIN } from "../../core/clock";
import { TCC_DB } from "../../core/file-access";
import { writeJson } from "../../core/files";
import type { readImessageAutomation } from "../../core/imessage-automation";
import {
  isAutomationStaleOf,
  provenActsOf,
} from "../../core/imessage-automation";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { HOME, permissionsHelperPath } from "../../core/platform";
import { exec, execOk } from "../../core/proc";
import type { AccessStatuses } from "../../memory/asks/access";
import {
  ACCESS_STATUSES,
  AccessStatus,
  readAccessStatuses,
} from "../../memory/asks/access";
import type { ComputerHandoffStep } from "../../memory/asks/computer-handoff";
import {
  computerHandoffShownLine,
  handoffSummaryOf,
} from "../../memory/asks/computer-handoff";
import { readOwnerHandles } from "../../memory/identity/read-truth";
import type { CheckMessagesAutomation } from "../../memory/needs-owner/answer-owner-request";
import { SOURCES } from "../../memory/units/sources";
import type { AutomationProver } from "../../sources/shared/contract";
import type { AccessCheck } from "../../wire/integration";
import {
  clearComputerHandoff,
  placeComputerHandoff,
} from "./computer-handoffs";
import { isWindowsHost } from "./host-platform-os";

// The Mac's side of an access card: its statuses read silently and a missing step shown to him. Every read and prompt
// runs in the permissions helper (`life-eventkit access`), a process Life.app started, so the answer is Life's grant, never
// Terminal's or bun's (macOS gives a child's access to its responsible app). Full Disk Access has no status call: it is
// a read of a file only it opens; free space is the home volume's.

const GB = 1024 ** 3;
/** How long a prompt may wait for his answer on the Mac before its helper gives up. */
const PROMPT_WAIT = 10 * MIN;

/** The panes he turns a step on in (System Settings' own links). */
const PANES: Record<AccessCheck, string> = {
  accessibility:
    "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
  automation:
    "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation",
  calendars:
    "x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars",
  contacts:
    "x-apple.systempreferences:com.apple.preference.security?Privacy_Contacts",
  disk_free: "x-apple.systempreferences:com.apple.settings.Storage",
  full_disk_access:
    "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles",
  photos:
    "x-apple.systempreferences:com.apple.preference.security?Privacy_Photos",
  reminders:
    "x-apple.systempreferences:com.apple.preference.security?Privacy_Reminders",
  screen_recording:
    "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
};
/** What the permissions helper reads: the checks with a prompt of their own (Accessibility's is the system's alert, which opens its pane and has no "no", so it is shown again until it is on; the others are asked once, then only their pane turns them on). */
const HelperStatuses = z
  .object({
    accessibility: AccessStatus,
    automation: AccessStatus,
    calendars: AccessStatus,
    contacts: AccessStatus,
    photos: AccessStatus,
    reminders: AccessStatus.optional(),
    screen_recording: AccessStatus,
  })
  .strict();

const helper = (): string => {
  const path = permissionsHelperPath();
  if (!path) {
    throw new Error("no permissions helper: Life.app is not running Life");
  }
  return path;
};

/** Read-only bootstrap for `life app`: no helper, gateway or protected file contents. */
export function readFullDiskAccessBootstrap(
  windows = isWindowsHost,
  probe: () => void = () => closeSync(openSync(TCC_DB, "r"))
): boolean | null {
  if (windows) return null;
  try {
    probe();
    return true;
  } catch (error) {
    // Only permission errors establish a refusal. A missing probe or an I/O failure proves nothing.
    return typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error.code === "EACCES" || error.code === "EPERM")
      ? false
      : null;
  }
}

export const readFullDiskAccess = (): AccessStatus | undefined => {
  const granted = readFullDiskAccessBootstrap();
  return granted === null ? undefined : granted ? "done" : "missing";
};

const readHelperStatuses = async (timeout?: number) =>
  HelperStatuses.parse(
    JSON.parse(await execOk([helper(), "access", "status"], { timeout }))
  );

/** EventKit's current grant for edits. Never prompt, update the access cache or use an old answer. */
export const readRemindersPermission = async () =>
  (await readHelperStatuses(2000)).reminders;

/** The Mac's statuses now, from the helper, the protected file and the disk, written whole to `ACCESS_STATUSES` when they changed (the open requests' key moves with it). */
export async function readAccessNow(): Promise<AccessStatuses> {
  const read = await readHelperStatuses();
  const disk = statfsSync(HOME);
  const fullDiskAccess = readFullDiskAccess();
  const now: AccessStatuses = {
    freeGb: Math.floor((disk.bavail * disk.bsize) / GB),
    statuses: {
      ...read,
      ...(fullDiskAccess && { full_disk_access: fullDiskAccess }),
    },
  };
  const previous = readAccessStatuses();
  if (!isDeepStrictEqual(previous, now)) {
    if (previous.statuses.full_disk_access !== now.statuses.full_disk_access) {
      forgetCached("integration mac");
    }
    writeJson(ACCESS_STATUSES, now);
  }
  return now;
}

/**
 * Shows him `check` on the Mac: its prompt while it was never asked (the helper waits for his answer, never awaited
 * here), else its pane in System Settings, where only he turns it on. Screen Recording's prompt shows once ever and only
 * points at its pane, so it is asked first (which lists Life there), then its pane opens.
 */
export async function showAccessStepOnMac(
  check: AccessCheck,
  status: z.infer<typeof AccessStatus>
) {
  if (check === "screen_recording") {
    await execOk([helper(), "access", "ask", `--of=${check}`]);
  } else if (
    status === "missing" &&
    Object.hasOwn(HelperStatuses.shape, check)
  ) {
    exec([helper(), "access", "ask", `--of=${check}`], {
      timeout: PROMPT_WAIT,
    }).then(
      (r) =>
        r.code === 0 ||
        log("run.error", {
          ...errorOf(new Error(r.stderr.trim() || `exit ${r.code}`)),
          step: "access.ask",
        })
    );
    return;
  }
  await openAccessPaneOnMac(check);
}

/** Navigation alone, even for a permission that could otherwise prompt or start a check. */
export async function openAccessPaneOnMac(check: AccessCheck) {
  await execOk(["open", PANES[check]]);
}

/**
 * His tap on "Check Messages" (the computer's setup step; on the phone, the fix ask's "Check Messages again" /
 * `run-check` uses `checkMessagesAutomation`): Accessibility first, shown on his Mac while it is off (undefined); else
 * iMessage automation's live test in his note-to-self chat, started (`proveAutomation`, up to a few minutes): its
 * `proof`, still running; throws while another check runs. Never called on its own.
 */
const defaultProveAutomation: AutomationProver = (ownHandles) => {
  const prover = SOURCES.find((s) => s.proveAutomation)?.proveAutomation;
  if (!prover) {
    return Promise.reject(new Error("no automation prover configured"));
  }
  return prover(ownHandles);
};

export async function startMessagesAutomationCheck(
  read = readAccessNow,
  prove: AutomationProver = defaultProveAutomation
) {
  const { statuses } = await read();
  for (const check of ["accessibility", "automation"] satisfies AccessCheck[]) {
    const status = statuses[check] ?? "missing";
    if (status !== "done") {
      await showAccessStepOnMac(check, status);
      return { asked: check };
    }
  }
  return { proof: prove(readOwnerHandles()) };
}

/** Live Accessibility and Automation steps for the Messages automation handoff. Pure. */
export const messagesAutomationStepsOf = (
  access: AccessStatuses
): ComputerHandoffStep[] => [
  {
    check: "accessibility",
    status: access.statuses.accessibility ?? "missing",
    text: "Accessibility",
  },
  {
    check: "automation",
    status: access.statuses.automation ?? "missing",
    text: "Automation for Messages",
  },
];

/** Detail line for the next missing Messages automation step, or undefined when both are granted. Pure. */
export const messagesAutomationDetailOf = (
  steps: readonly ComputerHandoffStep[]
): string | undefined => {
  const next = steps.find((s) => s.status !== "done");
  return next === undefined
    ? undefined
    : `Allow Life under ${next.text}, then check Messages again`;
};

/**
 * His "Show on my computer" on the Messages automation fix ask: reads live access statuses and places the missing
 * Accessibility or Automation step in Life's menu bar without opening prompts or starting a live test. If live access
 * is already complete on a stale card, clears any handoff and asks him to tap "Check Messages again" (`run-check`).
 */
export async function showMessagesAutomationOnComputer(
  ref = "fix:messages-automation",
  read = readAccessNow,
  place = placeComputerHandoff
): Promise<{
  at: string;
  computerHandoff?: ReturnType<typeof handoffSummaryOf>;
  kind: "done-seen";
  line: string;
  state: "not_found";
}> {
  const access = await read();
  const at = clock().toISOString();
  const steps = messagesAutomationStepsOf(access);
  const next = steps.find((s) => s.status !== "done");
  if (next !== undefined) {
    const label = next.text;
    const placed = await place({
      action: { kind: "messages-automation" },
      detail: messagesAutomationDetailOf(steps),
      id: ref,
      steps,
      title: "Let Life react and reply in Messages again",
    });
    const computerHandoff = handoffSummaryOf(placed);
    return {
      at,
      computerHandoff,
      kind: "done-seen",
      line:
        computerHandoff.state === "shown"
          ? `${computerHandoffShownLine()}: allow Life under ${label}, then tap again.`
          : `Waiting for your computer: allow Life under ${label}, then tap again.`,
      state: "not_found",
    };
  }
  clearComputerHandoff(ref);
  return {
    at,
    kind: "done-seen",
    line: "Access is ready. Tap Check Messages again to test.",
    state: "not_found",
  };
}

/**
 * The fix ask's "Check Messages again" (`run-check`) for Messages automation: if Accessibility or Automation is off,
 * puts the live steps on his computer (never opening permission prompts or System Settings by itself); once both are
 * on, starts the live test, never awaited to its end, and clears the handoff.
 */
export async function checkMessagesAutomation(
  ref = "fix:messages-automation",
  read = readAccessNow,
  prove: AutomationProver = defaultProveAutomation,
  place = placeComputerHandoff
): ReturnType<CheckMessagesAutomation> {
  const shown = await showMessagesAutomationOnComputer(ref, read, place);
  if (shown.computerHandoff !== undefined) {
    return shown;
  }
  prove(readOwnerHandles()).catch((e: unknown) =>
    log("run.error", { ...errorOf(e), step: "imessage-automation.check" })
  );
  return { at: shown.at, kind: "messages-check" };
}

/** `imessage-automation`'s answer with no verb (Life.app's `AutomationCheck.Read`): the permissions, the acts proven on
 * this build, and whether a proof of another build waits on a new check. Pure. */
export const automationReadOf = (
  statuses: AccessStatuses["statuses"],
  proven: ReturnType<typeof readImessageAutomation>,
  build: string
) => ({
  accessibility: statuses.accessibility,
  acts: provenActsOf(proven, build),
  automation: statuses.automation,
  isStale: isAutomationStaleOf(proven, build),
});

/** `imessage-automation check`'s answer (Life.app's `AutomationCheck.Outcome`): the step asked, or each act's proof. Pure. */
export const automationCheckAnswerOf = (
  started:
    | { asked: AccessCheck }
    | { proof: Awaited<ReturnType<AutomationProver>> | undefined }
) =>
  "proof" in started ? { proof: started.proof } : { [started.asked]: "asked" };
