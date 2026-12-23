import { readAgentChoices } from "../../agent-service-reads/agent-choices";
import { cached } from "../../core/cached";
import { clock } from "../../core/clock";
import { wasLastAccountsReadFailed } from "../../core/gog";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { OUTPUTS } from "../../core/outputs";
import type { Settings } from "../../core/settings";
import { isBackupOn, settings } from "../../core/settings";
import { readMemoryHoldings } from "../../memory/reads/memory-holdings";
import { readOwnerVoiceState } from "../../voice-server/teach-owner-voice";
import type {
  SetupStepId,
  SetupStepState,
} from "../../wire/settings/setup-step-catalog";
import { SETUP_STEPS } from "../../wire/settings/setup-step-catalog";
import { readBackup } from "../backups/backup";
import { connectorOrigin } from "../connector/connector-http";
import { GOOGLE_UNCHECKED_WHY } from "../integrations/integration-health";
import type { Integration } from "../integrations/integrations";
import {
  integrationsNow,
  readIntegrationReads,
} from "../integrations/integrations";
import { readBackupTarget } from "../platform/backup-target";
import { hostPlatform } from "../platform/host-platform";
import { readUnlock } from "../platform/unlock-mac";
import { makeDisplayProbeCache } from "../settings/display-probes";
import {
  readAccess,
  readOpenedMacSteps,
  transcriptionStepStatus,
} from "../setup/mac-steps";
import { connectorAddressOf } from "../setup/settings-view";
import { backupNodeOf } from "./life-nodes";

// The setup steps' states (`wire/settings/setup-step-catalog.ts`), for every phone alike: each worked out from facts Life
// already reads, never from what a screen remembers. It starts, opens and stores nothing. A fact that couldn't be read is
// `unknown`, never "not set up"; `broken` needs a fact that it worked before.

/** What the facts say of a step, before a skip or an opened Mac step. */
export type SetupStepFact =
  | { isTested: boolean; state: "done" }
  | { by?: "phone"; reason?: string; state: "broken" | "needed" }
  | { state: "unknown" }
  | { state: "working" }
  /** He turned it off by its own setting: `undo` turns it on again. */
  | { state: "skipped"; undo: { key: string; value: unknown } };

/** A step not in the facts doesn't exist here and isn't listed. */
export type SetupStepFacts = Partial<Record<SetupStepId, SetupStepFact>>;

const done = (isTested: boolean): SetupStepFact => ({
  isTested,
  state: "done",
});
const needed = (reason?: string): SetupStepFact => ({
  state: "needed",
  ...(reason === undefined ? {} : { reason }),
});
const unknown: SetupStepFact = { state: "unknown" };

/** Google's: signed out after it was signed in is broken; a check that failed says nothing of him. Pure. */
export function googleStepOf(
  google: Pick<Integration, "state" | "why"> | undefined,
  accounts: readonly { isUnchecked?: true; valid: boolean }[],
  isUnread: boolean
): SetupStepFact {
  if (google?.state === "working") {
    return done(true);
  }
  if (!google || isUnread || google.why === GOOGLE_UNCHECKED_WHY) {
    return unknown;
  }
  if (google.state === "off") {
    return needed();
  }
  return accounts.some((a) => !a.valid && a.isUnchecked !== true)
    ? { reason: google.why, state: "broken" }
    : needed(google.why);
}

/** The memory's AI: reachable is not proof that it answers, and offline is no missing setup. Pure. */
export function aiStepOf(
  ai: Pick<Integration, "requirements" | "state" | "why"> | undefined
): SetupStepFact {
  if (ai?.state === "working") {
    return done(false);
  }
  return ai?.state === "waiting_on_user" &&
    ai.requirements.some((r) => !r.done && r.isUnread !== true)
    ? needed(ai.why)
    : unknown;
}

/** The messaging apps as one step: one that works is enough. Pure. */
export function messagingStepOf(
  networks:
    | readonly Pick<
        Integration,
        | "bridgeLinked"
        | "canReconnectFromPhone"
        | "holds"
        | "needsSignIn"
        | "state"
        | "why"
      >[]
    | undefined
): SetupStepFact {
  if (!networks) {
    return unknown;
  }
  const linked = networks.filter((n) => n.bridgeLinked === true);
  if (linked.some((n) => n.state === "working")) {
    return done(true);
  }
  if (linked.some((n) => n.state === "connecting")) {
    return { state: "working" };
  }
  // One he turned off keeps its bridge, signed out: nothing to finish.
  const signedOut = networks.filter(
    (n) => n.state !== "off" && n.needsSignIn === true
  );
  const lost = signedOut.find((n) => n.holds !== undefined);
  const asks = lost ?? signedOut[0];
  if (asks) {
    return {
      ...(asks.canReconnectFromPhone === true ? { by: "phone" as const } : {}),
      reason: asks.why,
      state: lost ? "broken" : "needed",
    };
  }
  return networks.some((n) => n.state === "broken") ? unknown : needed();
}

/** The backup, by the overview's own rule of when one is late or failed. Pure. */
export function backupStepOf(
  backup: Settings["backup"],
  isPasswordRead: boolean,
  last: ReturnType<typeof readBackup>,
  now: Date
): SetupStepFact {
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
  const node = backupNodeOf({ backup: { ...last, isOn: true }, now });
  if (isPasswordRead && node.health !== "broken") {
    return done(last?.okAt !== undefined);
  }
  return {
    reason: isPasswordRead
      ? node.status
      : "Life can’t read your backup’s password.",
    state: last?.okAt === undefined ? "needed" : "broken",
  };
}

/** Unlock from his iPhone: its three states on the Mac, against his switch. Pure. */
export function unlockStepOf(
  isWanted: boolean,
  unlock: Pick<
    Awaited<ReturnType<typeof readUnlock>>,
    "hasRule" | "isInstalled" | "pendingCode" | "trustedCode"
  >
): SetupStepFact {
  if (unlock.hasRule && !unlock.isInstalled) {
    return {
      reason: "Part of it is missing on your Mac.",
      state: isWanted ? "broken" : "needed",
    };
  }
  if (!(isWanted && unlock.isInstalled)) {
    return needed();
  }
  return unlock.pendingCode !== undefined &&
    unlock.pendingCode !== unlock.trustedCode
    ? needed("Your Mac doesn’t trust this iPhone yet.")
    : done(true);
}

/**
 * How far back: a memory with no day picked means he started from today, and is not asked again. No index yet (null) is
 * a new Life; undefined, one that couldn't be read. Pure.
 */
export const howFarBackStepOf = (
  picked: string | undefined,
  holdings: ReturnType<typeof readMemoryHoldings> | undefined
): SetupStepFact =>
  picked !== undefined || (holdings?.size ?? 0) > 0
    ? done(false)
    : holdings === undefined
      ? unknown
      : needed();

/** The pendant and what only it needs: its two voice steps are listed once there is one. Pure. */
export function pendantStepsOf({
  hasBeenHeard,
  hasPendant,
  isNoPendant,
  isTranscriptionSet,
  ownerVoice,
}: {
  hasBeenHeard: boolean;
  /** Undefined: the voice server gave no answer. */
  hasPendant: boolean | undefined;
  isNoPendant: boolean;
  isTranscriptionSet: boolean;
  ownerVoice: Awaited<ReturnType<typeof readOwnerVoiceState>>["state"];
}): SetupStepFacts {
  if (isNoPendant) {
    return {
      pendant: {
        state: "skipped",
        undo: { key: "phone.noPendant", value: false },
      },
    };
  }
  if (hasPendant === undefined) {
    // No voice server runs before speech is set up, where the computer has none of its own: then that comes first.
    return {
      pendant: unknown,
      ...(isTranscriptionSet ? {} : { transcription: needed() }),
    };
  }
  if (!hasPendant) {
    return { pendant: needed() };
  }
  return {
    owner_voice:
      ownerVoice === "ready"
        ? done(true)
        : ownerVoice === "needed"
          ? needed()
          : unknown,
    pendant: done(hasBeenHeard),
    transcription: isTranscriptionSet ? done(false) : needed(),
  };
}

/** `read`, or undefined when it fails: one failed read leaves its own steps unknown, never the whole list unread. */
const tried = async <T>(read: () => Promise<T> | T): Promise<T | undefined> => {
  try {
    return await read();
  } catch (error) {
    log("run.error", { ...errorOf(error), step: "setup-steps.read" });
    return undefined;
  }
};

const readFacts = async (
  current: Settings,
  now: Date
): Promise<SetupStepFacts> => {
  const { asksFullDiskAccess, unlocksFromPhone } = hostPlatform;
  const isPhoneWithoutPendant = current.phone?.noPendant === true;
  const [
    integrations,
    reads,
    access,
    power,
    unlock,
    backupTarget,
    ownerVoice,
    holdings,
  ] = await Promise.all([
    tried(() => integrationsNow(now)),
    tried(() => readIntegrationReads(now)),
    asksFullDiskAccess ? tried(readAccess) : undefined,
    tried(() => hostPlatform.power.read()),
    unlocksFromPhone ? tried(readUnlock) : undefined,
    tried(readBackupTarget),
    isPhoneWithoutPendant
      ? undefined
      : cached("owner voice state", 30_000, readOwnerVoiceState),
    tried(readMemoryHoldings),
  ]);
  const integration = (id: string) => integrations?.find((i) => i.id === id);
  const permissionOf = (id: "full_disk_access" | "screen_recording") =>
    access?.statuses[id];
  const accountChoices = readAgentChoices();
  const { host } = current;
  return {
    ...(asksFullDiskAccess && {
      full_disk_access:
        permissionOf("full_disk_access") === undefined
          ? unknown
          : permissionOf("full_disk_access") === "done"
            ? done(true)
            : needed(),
    }),
    ai: aiStepOf(integration("ai")),
    power:
      host?.neverSleep === false
        ? { state: "skipped", undo: { key: "host.neverSleep", value: true } }
        : power === undefined
          ? unknown
          : power.isGranted
            ? done(true)
            : needed(),
    ...(unlocksFromPhone && {
      unlock: unlock
        ? unlockStepOf(host?.unlockFromPhone === true, unlock)
        : unknown,
    }),
    // An address that is set, not one Life has reached from outside.
    reach:
      connectorAddressOf(connectorOrigin()).connectorAddress === undefined
        ? needed()
        : done(false),
    backup: backupStepOf(
      current.backup,
      backupTarget !== undefined,
      readBackup(),
      now
    ),
    how_far_back: howFarBackStepOf(current.backfillFrom, holdings),
    ...(OUTPUTS.agentService.on() && {
      agents: accountChoices
        ? accountChoices.instances.length > 0
          ? done(true)
          : needed()
        : unknown,
    }),
    google: googleStepOf(
      integration("google"),
      reads?.google ?? [],
      wasLastAccountsReadFailed()
    ),
    ...pendantStepsOf({
      hasBeenHeard: reads?.turn.ok === true && Boolean(reads.turn.value),
      hasPendant:
        reads?.life.ok === true ? Boolean(reads.life.value.pendant) : undefined,
      isNoPendant: isPhoneWithoutPendant,
      isTranscriptionSet: transcriptionStepStatus(current) === "done",
      ownerVoice: ownerVoice?.state ?? "unread",
    }),
    messaging: messagingStepOf(
      integrations?.filter((i) => i.bridgeLinked !== undefined)
    ),
    computer_screen:
      host?.screenOnPhone !== true
        ? needed()
        : !asksFullDiskAccess
          ? done(true)
          : permissionOf("screen_recording") === undefined
            ? unknown
            : permissionOf("screen_recording") === "done"
              ? done(true)
              : needed("Your Mac hasn’t allowed it yet."),
    // Each phone knows its own.
    health: unknown,
    interview: unknown,
    location: unknown,
    notifications: unknown,
  };
};

/** A setup step as the phone reads it. */
export interface SetupStep {
  by: "computer" | "life" | "phone";
  gain: string;
  id: SetupStepId;
  isSkippable: boolean;
  /** Only when done: Life saw it work, not only that it is set. */
  isTested?: boolean;
  label: string;
  macStep?: string;
  /** Why it is needed or broken, when Life knows. */
  reason?: string;
  state: SetupStepState;
  /** Only when skipped: the one `change_setting` change that asks for it again. */
  undo?: { key: string; value: unknown };
}

/** The list, in the catalog's order: done first, then skipped, then waiting at the computer, then what the facts say. Pure. */
export function setupStepsOf(
  facts: SetupStepFacts,
  {
    opened,
    skipped,
    words = (text) => text,
  }: {
    opened: ReadonlySet<string>;
    skipped: readonly string[];
    words?: (text: string) => string;
  }
): SetupStep[] {
  return SETUP_STEPS.flatMap((step): SetupStep[] => {
    const fact = facts[step.id];
    if (!fact) {
      return [];
    }
    const { by, gain, id, isSkippable, label } = step;
    const macStep = "macStep" in step ? step.macStep : undefined;
    const base = {
      by,
      gain: words(gain),
      id,
      isSkippable,
      label: words(label),
      ...(macStep === undefined ? {} : { macStep }),
    };
    if (fact.state === "done" || fact.state === "skipped") {
      return [{ ...base, ...fact }];
    }
    if (isSkippable && skipped.includes(id)) {
      const left = skipped.filter((s) => s !== id);
      return [
        {
          ...base,
          state: "skipped",
          undo: { key: "setupSkipped", value: left.length > 0 ? left : null },
        },
      ];
    }
    if (fact.state === "working") {
      return [{ ...base, by: "life", state: "working" }];
    }
    if (fact.state === "unknown") {
      return [{ ...base, state: "unknown" }];
    }
    return [
      {
        ...base,
        by: fact.by ?? by,
        ...(fact.reason === undefined ? {} : { reason: words(fact.reason) }),
        state:
          macStep !== undefined && opened.has(macStep) ? "waiting" : fact.state,
      },
    ];
  });
}

const cachedFacts = makeDisplayProbeCache<SetupStepFacts>();

/** Every setup step on this computer, now. */
export async function readSetupSteps(now = clock()): Promise<SetupStep[]> {
  const current = settings();
  const facts = await cachedFacts(JSON.stringify(current), () =>
    readFacts(current, now)
  );
  return setupStepsOf(facts, {
    opened: readOpenedMacSteps(now.getTime()),
    skipped: current.setupSkipped ?? [],
    words: hostPlatform.words,
  });
}
