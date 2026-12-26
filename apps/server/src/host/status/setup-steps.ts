import { readAgentChoices } from "../../agent-service-reads/agent-choices";
import { cached } from "../../core/cached";
import { clock } from "../../core/clock";
import { wasLastAccountsReadFailed } from "../../core/gog";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { OUTPUTS } from "../../core/outputs";
import type { Settings } from "../../core/settings";
import { settings } from "../../core/settings";
import { readMemoryHoldings } from "../../memory/reads/memory-holdings";
import { dayNow } from "../../memory/time/zone-store";
import { readOwnerVoiceState } from "../../voice-server/teach-owner-voice";
import type {
  SetupStepId,
  SetupStepState,
} from "../../wire/settings/setup-step-catalog";
import { SETUP_STEPS } from "../../wire/settings/setup-step-catalog";
import { GOOGLE_UNCHECKED_WHY } from "../integrations/integration-health";
import type { Integration } from "../integrations/integrations";
import {
  integrationsNow,
  readIntegrationReads,
} from "../integrations/integrations";
import { hostPlatform } from "../platform/host-platform";
import { makeDisplayProbeCache } from "../settings/display-probes";
import {
  readAccess,
  readOpenedMacSteps,
  transcriptionStepStatus,
} from "../setup/mac-steps";
import type { SetupStepFact } from "../setup/shared-setup-facts";
import {
  done,
  needed,
  readBackupStep,
  readReachStep,
} from "../setup/shared-setup-facts";

// The setup steps' states (`wire/settings/setup-step-catalog.ts`), for every phone alike: each worked out from facts Life
// already reads, never from what a screen remembers. It starts, opens and stores nothing. A fact that couldn't be read is
// `unknown`, never "not set up"; `broken` needs a fact that it worked before.

/** A step not in the facts doesn't exist here and isn't listed. */
export type SetupStepFacts = Partial<Record<SetupStepId, SetupStepFact>>;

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
  if (ai?.requirements.some((r) => !r.done && r.isUnread !== true) !== true) {
    return unknown;
  }
  // Broken with something missing: the key he had is refused. Offline, nothing is missing.
  return ai.state === "broken"
    ? { reason: ai.why, state: "broken" }
    : ai.state === "waiting_on_user"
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

/**
 * How far back: done once he picked a day, or when Life's memory already holds units from before today.
 * A first day of today alone never answers it; an unread index stays unknown rather than asking on a read failure. Pure.
 */
export const howFarBackStepOf = (
  picked: string | undefined,
  earliestMemoryDay: string | null | undefined,
  today: string
): SetupStepFact => {
  if (picked !== undefined) {
    return done(false);
  }
  if (earliestMemoryDay === undefined) {
    return unknown;
  }
  return earliestMemoryDay !== null && earliestMemoryDay < today
    ? done(true)
    : needed();
};

const readEarliestMemoryDay = (): string | null => {
  const holdings = readMemoryHoldings();
  if (!holdings) {
    return null;
  }
  let earliest: string | null = null;
  for (const h of holdings.values()) {
    if (
      h.earliest !== null &&
      h.earliest !== "" &&
      (earliest === null || h.earliest < earliest)
    ) {
      earliest = h.earliest;
    }
  }
  return earliest;
};

/** The pendant, and the two voice steps, which a person without one has too (their iPhone or computer hears them). Pure. */
export const pendantStepsOf = ({
  hasBeenHeard,
  hasPendant,
  isNoPendant,
  isTranscriptionSet,
  listensToCalls = false,
  ownerVoice,
}: {
  hasBeenHeard: boolean;
  /** Undefined: the voice server gave no answer. */
  hasPendant: boolean | undefined;
  isNoPendant: boolean;
  isTranscriptionSet: boolean;
  listensToCalls?: boolean;
  ownerVoice: Awaited<ReturnType<typeof readOwnerVoiceState>>["state"];
}): SetupStepFacts => {
  // Before speech is set up, a computer with none of its own runs no voice server: that comes first, and nothing can
  // tell of a pendant or his voice until then.
  const hasNoServer =
    hasPendant === undefined && ownerVoice === "down" && !isTranscriptionSet;
  const pendant: SetupStepFact = isNoPendant
    ? { state: "skipped", undo: { key: "phone.noPendant", value: false } }
    : hasPendant === undefined
      ? unknown
      : hasPendant
        ? done(hasBeenHeard)
        : needed();
  const needsOwnerVoice = !isNoPendant || listensToCalls;
  return {
    // A computer that tells no voices apart (cloud speech, or Speaker recognition off) has nothing to be taught.
    ...(needsOwnerVoice &&
      ownerVoice !== "unavailable" &&
      !hasNoServer && {
        owner_voice:
          ownerVoice === "ready"
            ? done(true)
            : ownerVoice === "needed"
              ? needed()
              : unknown,
      }),
    ...((isNoPendant || !hasNoServer) && { pendant }),
    transcription: isTranscriptionSet ? done(false) : needed(),
  };
};

/** `read`, or undefined when it fails: one failed read leaves its own steps unknown, never the whole list unread. */
const tried = async <T>(read: () => Promise<T> | T): Promise<T | undefined> => {
  try {
    return await read();
  } catch (error) {
    log("run.error", { ...errorOf(error), step: "setup-steps.read" });
    return undefined;
  }
};

/** The computer's screen step across all three uses (screen memory, calls, phone view), macOS Screen Recording, and Windows OCR. Pure. */
export function computerScreenStepOf({
  asksFullDiskAccess,
  host,
  ocrStatus,
  screen,
  screenRecording,
  voice,
}: {
  asksFullDiskAccess: boolean;
  host?: { screenOnPhone?: boolean };
  ocrStatus?: { language?: string; ok: boolean };
  screen?: { remembersWords?: boolean; source?: "local" | "satellite" };
  screenRecording?: "done" | "missing" | "refused" | "restricted";
  voice?: { listensToCalls?: boolean };
}): SetupStepFact {
  const readsScreenLocally =
    screen?.remembersWords === true && screen.source !== "satellite";
  const anyOn = [
    host?.screenOnPhone,
    readsScreenLocally,
    voice?.listensToCalls,
  ].includes(true);
  if (!anyOn) {
    return needed();
  }
  if (asksFullDiskAccess) {
    if (screenRecording === undefined) {
      return unknown;
    }
    return screenRecording === "done"
      ? done(true)
      : needed("Your Mac hasn’t allowed it yet.");
  }
  if (readsScreenLocally) {
    if (ocrStatus === undefined) {
      return unknown;
    }
    return ocrStatus.ok
      ? done(true)
      : needed("Windows needs the OCR language pack to remember your screen.");
  }
  return done(true);
}

const needsLocalFullDiskAccess = (current: Settings): boolean => {
  const localFdaSources = new Set([
    "imessage",
    "mail",
    "notes",
    "phone",
    "screen",
  ]);
  return current.sources.some(
    (s) =>
      localFdaSources.has(s) ||
      (s === "photos" && current.photos?.source !== "satellite")
  );
};

const readFacts = async (
  current: Settings,
  now: Date
): Promise<SetupStepFacts> => {
  const { asksFullDiskAccess } = hostPlatform;
  const isPhoneWithoutPendant = current.phone?.noPendant === true;
  const needsWindowsOcrCheck =
    !asksFullDiskAccess &&
    current.screen?.remembersWords === true &&
    current.screen.source !== "satellite" &&
    hostPlatform.screenAccess.ocrStatus !== undefined;
  const [
    integrations,
    reads,
    access,
    power,
    backup,
    ownerVoice,
    earliestMemoryDay,
    ocrStatus,
  ] = await Promise.all([
    tried(() => integrationsNow(now)),
    tried(() => readIntegrationReads(now)),
    asksFullDiskAccess ? tried(readAccess) : undefined,
    tried(() => hostPlatform.power.read()),
    tried(() => readBackupStep(current, now)),
    cached("owner voice state", 30_000, readOwnerVoiceState),
    tried(readEarliestMemoryDay),
    needsWindowsOcrCheck
      ? tried(() => hostPlatform.screenAccess.ocrStatus?.())
      : undefined,
  ]);
  const integration = (id: string) => integrations?.find((i) => i.id === id);
  const permissionOf = (id: "full_disk_access" | "screen_recording") =>
    access?.statuses[id];
  const accountChoices = readAgentChoices();
  const { host } = current;
  return {
    ...(asksFullDiskAccess && {
      full_disk_access: !needsLocalFullDiskAccess(current)
        ? done(true)
        : permissionOf("full_disk_access") === undefined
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
    // No `unlock`: it is set up on the phone, which keeps the password, so nothing here is left undone or broken.
    reach: readReachStep(),
    backup: backup ?? unknown,
    how_far_back: howFarBackStepOf(
      current.backfillFrom,
      earliestMemoryDay,
      dayNow(now)
    ),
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
      listensToCalls: current.voice?.listensToCalls === true,
      ownerVoice: ownerVoice.state,
    }),
    messaging: messagingStepOf(
      integrations?.filter((i) => i.bridgeLinked !== undefined)
    ),
    computer_screen: computerScreenStepOf({
      asksFullDiskAccess,
      host,
      ocrStatus: needsWindowsOcrCheck ? ocrStatus : { ok: true },
      screen: current.screen,
      screenRecording: permissionOf("screen_recording"),
      voice: current.voice,
    }),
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

/** The list, in the catalog's order: done first, then what broke, then skipped, then waiting at the computer, then what the facts say. Pure. */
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
    // What worked and stopped is said, whatever he skipped before.
    if (fact.state !== "broken" && isSkippable && skipped.includes(id)) {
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
