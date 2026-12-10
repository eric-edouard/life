import { statfsSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { Command } from "commander";
import { z } from "zod";
import { clock, MIN } from "../../core/clock";
import { unreadable } from "../../core/file-access";
import { readJson, writeJson } from "../../core/files";
import {
  automationBuildNow,
  changeImessageAutomation,
  isAutomationStaleOf,
  provenActsOf,
  readImessageAutomation,
} from "../../core/imessage-automation";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { HOME, permissionsHelperPath } from "../../core/platform";
import { exec, execOk } from "../../core/proc";
import type { AccessStatuses } from "../../memory/asks/access";
import { ACCESS_STATUSES, AccessStatus } from "../../memory/asks/access";
import type { CheckMessagesAutomation } from "../../memory/decisions/answer-decision";
import { readOwnerHandles } from "../../memory/identity/read-truth";
import { SOURCES } from "../../memory/units/sources";
import type { AutomationProver } from "../../sources/shared/contract";
import type { AccessCheck } from "../../wire/integration";
import type { ExitSlot } from "../commands/cli-output";
import { addSub } from "../commands/cli-output";

// The Mac's side of an access card: its statuses read silently and a missing step shown to him. Every read and prompt
// runs in the permissions helper (`life-eventkit access`), a process Life.app started, so the answer is Life's grant, never
// Terminal's or bun's (macOS gives a child's access to its responsible app). Full Disk Access has no status call: it is
// a read of a file only it opens; free space is the home volume's.

/** A file only Full Disk Access opens: the system's privacy database, on every Mac (the user's own is gone on macOS 27). */
export const TCC_DB = "/Library/Application Support/com.apple.TCC/TCC.db";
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
};
/** What the permissions helper reads: the checks with a prompt of their own (Accessibility's is the system's alert, which opens its pane and has no "no", so it is shown again until it is on; the others are asked once, then only their pane turns them on). */
const HelperStatuses = z
  .object({
    accessibility: AccessStatus,
    automation: AccessStatus,
    calendars: AccessStatus,
    contacts: AccessStatus,
    photos: AccessStatus,
  })
  .strict();

const helper = () => {
  const path = permissionsHelperPath();
  if (!path) {
    throw new Error("no permissions helper: Life.app is not running Life");
  }
  return path;
};

/** Whether Full Disk Access is on: read from the one file only it opens, never by asking the helper. */
export const readFullDiskAccess = (): z.infer<typeof AccessStatus> =>
  unreadable(TCC_DB, "no") ? "missing" : "done";

/** The Mac's statuses now, from the helper, the protected file and the disk, written whole to `ACCESS_STATUSES` when they changed (the inbox's key moves with it). */
export async function readAccessNow(): Promise<AccessStatuses> {
  const read = HelperStatuses.parse(
    JSON.parse(await execOk([helper(), "access", "status"]))
  );
  const disk = statfsSync(HOME);
  const now: AccessStatuses = {
    freeGb: Math.floor((disk.bavail * disk.bsize) / GB),
    statuses: {
      ...read,
      full_disk_access: readFullDiskAccess(),
    },
  };
  if (!isDeepStrictEqual(readJson(ACCESS_STATUSES), now)) {
    writeJson(ACCESS_STATUSES, now);
  }
  return now;
}

/**
 * Shows him `check` on the Mac: its prompt while it was never asked (the helper waits for his answer, never awaited
 * here), else its pane in System Settings, where only he turns it on.
 */
export async function showAccessStepOnMac(
  check: AccessCheck,
  status: z.infer<typeof AccessStatus>
) {
  if (status === "missing" && Object.hasOwn(HelperStatuses.shape, check)) {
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
  await execOk(["open", PANES[check]]);
}

/**
 * His tap on "Check Messages" (the Mac's setup step, or the fix ask's "At my Mac"): Accessibility first, shown on
 * his Mac while it is off (undefined); else iMessage automation's live test in his note-to-self chat, started
 * (`proveAutomation`, up to a few minutes): its `proof`, still running; throws while another check runs. Never called on
 * its own.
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
      // biome-ignore lint/performance/noAwaitInLoops: permission steps are asked in order, one per tap
      await showAccessStepOnMac(check, status);
      return { asked: check };
    }
  }
  return { proof: prove(readOwnerHandles()) };
}

/** The fix ask's "At my Mac": the check started, never awaited to its end; the card leaves once it passed. */
export async function checkMessagesAutomation(): ReturnType<CheckMessagesAutomation> {
  const started = await startMessagesAutomationCheck();
  const at = clock().toISOString();
  if ("asked" in started) {
    return {
      at,
      kind: "done-seen",
      line: `Allow Life under ${started.asked === "automation" ? "Automation for Messages" : "Accessibility"} on your Mac, then tap again.`,
      state: "not_found",
    };
  }
  started.proof.catch((e: Error) =>
    log("run.error", { ...errorOf(e), step: "imessage-automation.check" })
  );
  return { at, kind: "messages-check" };
}

async function printImessageAutomationState() {
  const { statuses } = await readAccessNow();
  const proven = readImessageAutomation();
  const build = proven.provenFor === "" ? "" : automationBuildNow();
  console.log(JSON.stringify(automationReadOf(statuses, proven, build)));
  return 0;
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

/** Builds `bun life imessage-automation` (`[status]|check|off`). Zero options on `imessage-automation` itself. */
export function buildImessageAutomationCommand(slot: ExitSlot): Command {
  const cmd = new Command("imessage-automation");
  addSub(cmd, "status", slot, () => printImessageAutomationState(), {
    cmd: { hidden: true, isDefault: true },
  });
  addSub(cmd, "check", slot, async () => {
    try {
      const started = await startMessagesAutomationCheck();
      console.log(
        JSON.stringify(
          automationCheckAnswerOf(
            "proof" in started ? { proof: await started.proof } : started
          )
        )
      );
      return 0;
    } catch (e) {
      console.error((e as Error).message);
      return 1;
    }
  });
  addSub(cmd, "off", slot, () => {
    changeImessageAutomation({ acts: [], provenFor: "" });
    return printImessageAutomationState();
  });
  return cmd;
}
