import { existsSync } from "node:fs";
import { join } from "node:path";

import { readAgentChoices } from "../../agent-service-reads/agent-choices";
import { clock, HOUR } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { OUTPUTS } from "../../core/outputs";
import { LIFE_STATE_DIR, TEST } from "../../core/paths";
import { automationPermissionStep } from "../../core/platform";
import { exec } from "../../core/proc";
import { refuseOutwardInCopy } from "../../core/replay";
import { readOpenRouterKey } from "../../core/secret";
import type { Settings } from "../../core/settings";
import { settings } from "../../core/settings";
import type { AccessStatuses } from "../../memory/asks/access";
import { readAccessStatuses } from "../../memory/asks/access";
import { readOwnerEntry } from "../../memory/identity/read-truth";
import { OBSERVATIONS } from "../../memory/store/memory-paths";
import { enabledSources, SOURCES } from "../../memory/units/sources";
import { matrixService } from "../../sources/matrix/matrix-service";
import type { Descriptor } from "../../sources/shared/contract";
import { NETWORKS } from "../../sources/shared/networks";
import type {
  MacStep,
  MacStepStatus,
} from "../../wire/settings/mac-step-catalog";
import {
  FIXED_MAC_STEPS,
  macStepNotificationOf,
  networkStepOf,
} from "../../wire/settings/mac-step-catalog";
import { hasPairedPhone } from "../connector/oauth-store";
import type { IntegrationState } from "../integrations/integration-health";
import { isWorkingOrConnecting } from "../integrations/integration-health";
import { integrationsNow } from "../integrations/integrations";
import { effectiveVoiceTranscriberOf } from "../platform/computer";
import { hostPlatform, hostPlatformFor } from "../platform/host-platform";
import {
  openAccessPaneOnMac,
  readAccessNow,
  readFullDiskAccess,
} from "../platform/mac-access";
import { notifyArgs } from "../platform/notify";
import { clearDisplayProbes } from "../settings/display-probes";
import type { SetupStepFact } from "./shared-setup-facts";
import { readBackupStep, readReachStep } from "./shared-setup-facts";

// The Mac steps on this computer (`wire/settings/mac-step-catalog.ts`): each one's status, read live, and `openMacSetupStep`, the one way
// his phone, Ask Life and the terminal open one: setup's page in Life.app (its `life-setup://<page>` link) or Windows'
// setup page, or a permission's pane through the permissions helper, as an access card's `lookAtMac` does. Messaging only needs this computer for installation or missing app keys.

/** Life.app's link to a page of its setup window (`AppDelegate`, `scripts/packaging/app.ts`'s `CFBundleURLTypes`). */

/** Steps opened on his Mac and their status then: `waiting` until it changes, for an hour at most. */
const OPENED = join(LIFE_STATE_DIR, "mac-steps-opened.json");
const WAIT_AT_MOST = HOUR;

type Opened = Record<string, { at: number; was: MacStepStatus }>;

/** The Mac steps opened on his computer in the last hour, by id. */
export const readOpenedMacSteps = (now: number): ReadonlySet<string> =>
  new Set(
    Object.entries(readJson<Opened>(OPENED) ?? {}).flatMap(([id, { at }]) =>
      now - at < WAIT_AT_MOST ? [id] : []
    )
  );

/** Every Mac step on this computer, in the screen's order; agent accounts only while agents are on (nothing to set up before). */
export const macStepsOf = (): MacStep[] =>
  [
    ...FIXED_MAC_STEPS,
    ...NETWORKS.map((n) => networkStepOf(n.name, n.label)),
  ].filter(
    (s): boolean =>
      hostPlatform.setupPage(s.page ?? "") &&
      (s.id !== "agents" || OUTPUTS.agentService.on())
  );

/** An integration's state as a step's: connecting counts as done (nothing read yet is no fault). */
export const macStepStatusOf = (
  integration: { state: IntegrationState; isUnread?: true } | undefined
): MacStepStatus => {
  if (integration?.isUnread === true) return "unknown";
  const state = integration?.state;
  if (state && isWorkingOrConnecting(state)) {
    return "done";
  }
  return state === "broken" ? "broken" : "needed";
};

const hasOwnerLanguages = (): boolean =>
  (readOwnerEntry()?.languages?.length ?? 0) > 0;

/**
 * Transcription step readiness: requires `"voice"` in `sources` plus a satisfied transcriber.
 * Capable Macs seed local voice automatically without writing `languages` to `truth/people.yaml`, so local mode on a
 * capable Mac is `done` even with empty `languages`; cloud modes and incapable/Windows hosts require explicit
 * `languages` in `truth/` and (for cloud) an OpenRouter key.
 */
export const transcriptionStepStatus = (
  current: Settings,
  capable = hostPlatform.isCapableHere(),
  {
    hasLanguages = hasOwnerLanguages(),
    windows = hostPlatform.windows,
  }: { hasLanguages?: boolean; windows?: boolean } = {}
): MacStepStatus => {
  if (
    !SOURCES.some((d) => d.kind === "voice" && current.sources.includes(d.name))
  ) {
    return "needed";
  }
  const mode = effectiveVoiceTranscriberOf(current.voice?.transcriber, capable);
  if (mode === "local") {
    if (!capable) {
      return "needed";
    }
    return hostPlatformFor(windows).localSpeechNeedsLanguages && !hasLanguages
      ? "needed"
      : "done";
  }
  return readOpenRouterKey() !== undefined && hasLanguages ? "done" : "needed";
};

/** Whether any enabled source in `current` reads a local Full Disk Access-protected store. */
export const needsLocalFullDiskAccess = (
  current: Settings,
  isAbsent: (source: Descriptor) => boolean
): boolean =>
  current.todoList?.backend === "reminders" ||
  enabledSources(undefined, current.sources).some((d) => {
    const needsAccess =
      d.photos !== undefined
        ? current.photos?.source !== "satellite"
        : d.integration?.requirements.some((r) => r.kind === "permission");
    return needsAccess === true && !isAbsent(d);
  });

/** The Mac's access statuses: read now through the permissions helper, else as last read (Life.app not running it). */
const readAccess = async (): Promise<AccessStatuses> => {
  try {
    return await readAccessNow();
  } catch {
    const cached = readAccessStatuses();
    // The disk probe is independent of the permissions helper.
    cached.statuses.full_disk_access = readFullDiskAccess();
    return cached;
  }
};

/** A shared fact as a Mac step says it: what he turned off leaves nothing to do there. */
const statusOf = ({ state }: SetupStepFact): MacStepStatus =>
  state === "broken" || state === "needed" ? state : "done";

/**
 * Each step's status now, by id: from the integrations (the AI, Google, each network), the voice server's key, the
 * backup, a paired phone, the connector's public address and the access statuses; `unknown` when the AI's or Google's
 * check could not answer; `waiting` while a step opened on his
 * Mac still stands as it was then (an hour at most).
 */
export async function readMacStepStatuses(
  steps = macStepsOf(),
  now = clock().getTime(),
  currentSettings: Settings = settings(),
  readIntegrations: () => Promise<
    readonly {
      id: string;
      isUnread?: true;
      state: IntegrationState;
      canReconnectFromPhone?: boolean;
      needsSignIn?: boolean;
    }[]
  > = integrationsNow,
  isAdded = matrixService.isBridgeAdded,
  hasLearned = () => existsSync(OBSERVATIONS),
  readTextReading = hostPlatform.screenAccess.ocrStatus
) {
  // Each read only when a step asks for it: the integrations are the slow one.
  const needs = (is: (s: MacStep) => boolean) => steps.some(is);
  const readsScreenHere =
    currentSettings.screen?.remembersWords === true &&
    currentSettings.screen.source !== "satellite";
  const [integrations, access, backup, textReading] = await Promise.all([
    needs(
      (s): boolean => ["ai", "google"].includes(s.id) || s.page === "messaging"
    )
      ? readIntegrations()
      : [],
    needs(
      (s): boolean =>
        s.permission !== undefined ||
        ((s.id === "computer_screen" || s.id === "unlock") &&
          hostPlatform.asksFullDiskAccess)
    )
      ? readAccess()
      : undefined,
    needs((s): boolean => s.id === "backup")
      ? readBackupStep(currentSettings, new Date(now)).then(statusOf)
      : ("needed" as const),
    readsScreenHere && needs((s): boolean => s.id === "computer_screen")
      ? readTextReading?.()
      : undefined,
  ]);
  const stateOf = (id: string) =>
    macStepStatusOf(integrations.find((i) => i.id === id));
  const opened = readJson<Opened>(OPENED) ?? {};
  const isPermissionRequired = (
    permission: NonNullable<MacStep["permission"]>
  ): boolean => {
    const { host, screen, sources, todoList } = currentSettings;
    switch (permission) {
      case "photos":
      case "contacts":
        // Life reads Photos.sqlite and AddressBook SQLite directly via Full Disk Access, never PHPhotoLibrary/CNContactStore.
        return false;
      case "screen_recording":
        return (
          host?.screenOnPhone === true ||
          (screen?.remembersWords === true && screen.source !== "satellite")
        );
      case "accessibility":
        return (
          host?.screenOnPhone === true ||
          host?.unlockFromPhone === true ||
          enabledSources(undefined, sources).some(
            (d) => d.proveAutomation !== undefined
          )
        );
      case "calendars":
        return (
          sources.includes("calendar") ||
          (currentSettings.pastCalendar !== undefined &&
            currentSettings.pastCalendar.account === undefined)
        );
      case "reminders":
        return todoList?.backend === "reminders";
      case "full_disk_access":
        return needsLocalFullDiskAccess(
          currentSettings,
          (source) => !source.bridge && source.storeAbsent?.() === true
        );
      default:
        return true;
    }
  };
  const readNow = (s: MacStep): MacStepStatus => {
    if (s.permission) {
      const status = access?.statuses[s.permission];
      if (status === "done" || !isPermissionRequired(s.permission)) {
        return "done";
      }
      return s.permission === "full_disk_access" && status === undefined
        ? "unknown"
        : "needed";
    }
    switch (s.id) {
      case "ai": {
        // Life already learned something with it: it stopped, rather than was never set up.
        const status = stateOf(s.id);
        return status === "needed" && hasLearned() ? "broken" : status;
      }
      case "google": {
        return stateOf(s.id);
      }
      case "transcription": {
        return transcriptionStepStatus(currentSettings);
      }
      case "backup": {
        return backup;
      }
      case "pair": {
        return hasPairedPhone() ? "done" : "needed";
      }
      case "power": {
        // The extra laptop grant is optional. Every sleep choice works without it.
        return "done";
      }
      case "computer_screen": {
        // Off is his choice, and a hand he refused leaves only its own part off: never asked for again. Either
        // of the two he turned on, without the screen's permission (never given, or lapsed), does nothing at all.
        // Windows asks for none, but reads no words without its text reading for his language.
        if (textReading?.ok === false) {
          return "needed";
        }
        return [currentSettings.host?.screenOnPhone, readsScreenHere].includes(
          true
        ) &&
          access !== undefined &&
          access.statuses.screen_recording !== "done"
          ? "needed"
          : "done";
      }
      case "unlock": {
        // Off is his choice; when on, Accessibility on the Mac must be granted for unlock to type at the lock screen.
        return currentSettings.host?.unlockFromPhone === true &&
          access !== undefined &&
          access.statuses.accessibility !== "done"
          ? "needed"
          : "done";
      }
      case "reach": {
        return statusOf(readReachStep());
      }
      case "agents": {
        // Done once T3 offers his agents an account to run on (`AgentChoices`, written from T3's catalog).
        return (readAgentChoices()?.instances.length ?? 0) > 0
          ? "done"
          : "needed";
      }
      default: {
        return stateOf(s.id);
      }
    }
  };
  return new Map(
    steps
      .filter((step) => {
        if (step.page !== "messaging") {
          return true;
        }
        const network = integrations.find((i) => i.id === step.id);
        // An installed bridge that cannot answer is not an installation request.
        if (network?.canReconnectFromPhone === true) {
          return false;
        }
        return (
          network?.needsSignIn === true ||
          !isAdded(step.id.slice("network:".length))
        );
      })
      .map((s) => {
        const status = s.page === "messaging" ? "needed" : readNow(s);
        const o = opened[s.id];
        const isWaiting =
          o !== undefined &&
          status !== "done" &&
          // A check that could not answer shows no change.
          (o.was === status || (o.was !== "done" && status === "unknown")) &&
          now - o.at < WAIT_AT_MOST;
        return [s.id, isWaiting ? "waiting" : status] as const;
      })
  );
}

/** Opens `step`'s pane on this computer (a permission's through the helper, else setup's page), and says so in a notification. */
async function openPane(step: MacStep, access?: AccessStatuses) {
  refuseOutwardInCopy("opening a Mac step");
  const { body, title } = macStepNotificationOf(step);
  if (!TEST) {
    exec(notifyArgs(title, body)).then(
      (r) =>
        r.code === 0 ||
        log("run.error", {
          ...errorOf(new Error(r.stderr.trim() || `exit ${r.code}`)),
          step: "mac-step.notify",
        })
    );
  }
  await hostPlatform.openSetup(step, access);
}

/**
 * His ask to open a Mac step (his phone's button, Ask Life, `bun life settings mac-step`): its pane opens on his Mac (or
 * Windows' setup page), a notification says so in case the Mac is locked, and the step reads `waiting` until its
 * status changes. Changes nothing itself: the key or sign-in is taken there. Refused for a step not on the list.
 */
export async function openMacSetupStep(
  id: string,
  now = clock().getTime(),
  open = openPane,
  openAccessPane = openAccessPaneOnMac
) {
  // Send recovery opens the pane alone. The helper's Automation status covers Messages, never Mail.
  if (
    automationPermissionStep !== undefined &&
    id === automationPermissionStep
  ) {
    refuseOutwardInCopy("opening a Mac step");
    await openAccessPane("automation");
    return { id, status: "unknown" };
  }
  const steps = macStepsOf();
  const step = steps.find((s): boolean => s.id === id);
  if (!step) {
    throw new Error(
      `Not done: no Mac step \`${id}\`. Mac steps: ${steps.map((s) => s.id).join(", ")}.`
    );
  }
  const access = step.permission ? await readAccess() : undefined;
  // A permission is opened for what macOS says of it: the list also calls it `done` while no feature that is on needs it.
  const was =
    step.permission === undefined
      ? (await readMacStepStatuses([step], now)).get(id)
      : access?.statuses[step.permission] === "done"
        ? "done"
        : "needed";
  if (was === undefined) {
    throw new Error(
      "Not done: no computer setup is needed for this network. Check Settings → Phone → Text and messaging → Messaging networks in Life."
    );
  }
  await open(step, access);
  const opened = readJson<Opened>(OPENED) ?? {};
  writeJson(OPENED, {
    ...opened,
    [id]: {
      at: now,
      was: was === "waiting" ? (opened[id]?.was ?? "needed") : was,
    },
  });
  // Settings keeps the statuses a few seconds: the next read must already say it waits.
  clearDisplayProbes();
  return { id, status: was === "done" ? "done" : "waiting" };
}
