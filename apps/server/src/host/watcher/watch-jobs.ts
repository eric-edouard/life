import { HOUR, isMeasuredCopy, MIN, SECOND } from "../../core/clock";
import { checkHostTakeover } from "../../core/host-lease";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { TEST } from "../../core/paths";
import { isOwnLife } from "../../core/platform";
import { setSettings, settings } from "../../core/settings";
import { sweepSendFiles } from "../../memory/owner-requests/requests-for-owner";
import { writePersonPictures } from "../../memory/people/mentions-writer";
import {
  embedNew,
  embedderNow,
  readSearchedTexts,
} from "../../memory/search/index-writer";
import { readySources, SOURCES } from "../../memory/units/sources";
import { matrixService } from "../../sources/matrix/matrix-service";
import { voiceServerMissing } from "../../voice-server/voice-server-call";
import {
  afterLinked,
  applyPortalJoins,
  bringBackBridges,
  stopBridges,
} from "../bridges/bridges";
import { hasPairedPhone } from "../connector/oauth-store";
import type { JobName } from "../health/job-status";
import { supervisedJob } from "../health/job-status";
import { recordSignIns, wantsSignIn } from "../health/networks-to-sign-in";
import { offerPausedImportReports } from "../integrations/paused-import-requests";
import {
  deliverExactAlertPush,
  pollExactAlerts,
} from "../matters/exact-alerts";
import { lookForMatterWaits } from "../matters/matter-waits";
import { chatFoldReader } from "../messaging/chat-fold";
import { syncAppointments } from "../outputs/appointments-calendar";
import {
  lookForAccessDone,
  lookForPaymentsDone,
} from "../owner-requests/done-seen";
import { sweepDraftFiles } from "../owner-requests/draft-files";
import { checkEncryptionOffer } from "../owner-requests/encryption-ask";
import { withdrawOpenUnlockAsksIfUnlocked } from "../owner-requests/unlock-host-ask";
import { hostPlatform } from "../platform/host-platform";
import { reconcileNeverSleep } from "../platform/never-sleep";
import {
  ensureEmbedderModel,
  isEmbedderModelDisabled,
  readEmbedderModelStatus,
  verifyCachedEmbedderModel,
} from "../processes/embedder-model";
import { rotateProcessLogs } from "../processes/process-logs";
import { hasVoiceJobs, voiceStart } from "../processes/voice";
import { isSetUp } from "../setup/init";
import { announceHostUpdate } from "../updates/host-update-push";
import {
  reportHostUpdate,
  reportUnreadableUpdate,
} from "../updates/host-update-report";
import { clearParkedUpdate } from "../updates/parked-update";
import { chatFilterDepsNow, chatFilterReader } from "./chat-filter-reader";
import { describePhotos } from "./describe-photos";
import {
  messageTranslator,
  messageTranslatorDepsNow,
} from "./message-translator";
import { sampleResources } from "./resource-sample";
import { STYLE_REFRESH_EVERY, styleRefresher } from "./style-refresh";
import { readTodoListEachMinute } from "./todo-list-read";

// The watcher's timed jobs (`watch`, watch.ts): each runs at its start and then on its own timer, never awaited by the
// loop. A new one is one import and one row of `WATCH_JOBS`.

const { signBackIn } = matrixService;

const backgroundSyncSource = () =>
  SOURCES.find((s) => Boolean(s.backgroundSync));

let syncingMeasurements = false;
/** One copy sync at a time; a failed page waits for the next minute. Auto-enables the background-sync source once when the phone uploads its first measurements and no local copy exists yet (so turning it off later is respected). */
export async function syncMeasurements(
  deps: {
    hasCopy?: () => boolean;
    hasUploaded?: () => Promise<boolean>;
    isEnabled?: () => boolean;
    sync?: () => Promise<void>;
    voiceMissing?: () => boolean;
  } = {}
) {
  if (syncingMeasurements) {
    return;
  }
  const source = backgroundSyncSource();
  const bg = source?.backgroundSync;
  const hasPhysical =
    deps.isEnabled?.() ?? readySources().some((s) => s.kind === "physical");
  const hasCopy = deps.hasCopy ?? (() => bg?.hasLocalCopy() ?? false);
  const voiceMissing = deps.voiceMissing ?? voiceServerMissing;
  const hasUploaded =
    deps.hasUploaded ?? (async () => (await bg?.hasRemoteData()) ?? false);
  const sync = deps.sync ?? (async () => await bg?.sync());
  if (!hasPhysical) {
    if (hasCopy() || Boolean(voiceMissing())) {
      return;
    }
    syncingMeasurements = true;
    try {
      let uploaded = false;
      try {
        uploaded = await hasUploaded();
      } catch {
        // Voice server may not be running yet while Apple Health is still off; stay quiet until reachable.
        return;
      }
      if (!uploaded) {
        return;
      }
      const before = settings();
      if (source && !before.sources.includes(source.name)) {
        setSettings({ sources: [...before.sources, source.name] });
      }
      await sync();
    } finally {
      syncingMeasurements = false;
    }
    return;
  }
  syncingMeasurements = true;
  try {
    await sync();
  } finally {
    syncingMeasurements = false;
  }
}
let embedding = false;
let isEmbedOwed = false;
/** The fallback: how often the texts search ranks by meaning are embedded besides after each reindex that wrote any. */
const EMBED_EVERY = 10 * MIN;
/**
 * The texts search ranks by meaning with no vector yet (`embedNew`), right after a reindex wrote any (`reindexFor`:
 * only the units it wrote, `units`, when it wrote no more) and on its own timer (all of them, and the vectors no
 * longer searched pruned), one at a time beside the loop: one asked during a run runs once after it, whole.
 */
async function embedSearched(units?: readonly string[]) {
  const embedder = embedderNow();
  if (!embedder) {
    return;
  }
  if (embedding) {
    isEmbedOwed = true;
    return;
  }
  embedding = true;
  try {
    await embedNew(embedder, (db) => readSearchedTexts(db, units));
  } finally {
    embedding = false;
    if (isEmbedOwed) {
      isEmbedOwed = false;
      embedEvery();
    }
  }
}

/** How often photos with no description are looked for: a pass takes about 8 minutes, so a new photo waits about this long. */
const DESCRIBE_EVERY = 10 * MIN;
/** On its own timer, one pass at a time, beside the loop and apart from the memory lock: the model runs for minutes (`describePhotos`). */
async function describeNew() {
  const from = settings().describePhotos?.from;
  if (
    from === undefined ||
    from === "" ||
    settings().photos?.source === "satellite" ||
    !readySources().some((s) => s.kind === "photos")
  ) {
    return;
  }
  await describePhotos(from);
}

/** How often the appointments are brought in line. */
const APPOINTMENTS_EVERY = 30 * MIN;
const appointments = supervisedJob({
  every: APPOINTMENTS_EVERY,
  name: "watch.appointments",
  run: syncAppointments,
});
export const appointmentsEvery = appointments.run;

export function embedEvery(units?: readonly string[]) {
  embedSearched(units).catch((e: unknown) =>
    log("run.error", { ...errorOf(e), step: "watch.embed" })
  );
}

/** Watcher entry point for local exact alerts: evaluates rules and delivers ID-only pushes to his phone. */
export const runExactAlertsJob = (
  opts?: Parameters<typeof pollExactAlerts>[0]
) => pollExactAlerts({ push: deliverExactAlertPush, ...opts });

const refreshStyles = styleRefresher();
/** The watcher's one chat fold: every chat of every source, kept once for its jobs. */
const watchedChats = chatFoldReader();
const readChatFilters = chatFilterReader(chatFilterDepsNow(watchedChats));
export const receivedMessages = messageTranslator(
  messageTranslatorDepsNow(watchedChats)
);

let embedderSyncInFlight: Promise<void> | undefined;

/**
 * Post-pair on-demand semantic search model upkeep (macOS only): triggered immediately once a phone pairs
 * (`isSetUp() && hasPairedPhone()`) and kept healthy by the watcher; never runs before pairing, on Windows, or in
 * tests/measured copies. Deduplicates concurrent triggers in-process and respects cross-process download locks.
 * Reconciles launchd automatically when the model finishes downloading (activating semantic indexing live without app
 * restart) or when a cached model disappears/fails integrity checks.
 */
export function syncEmbedderModel(
  deps: {
    ensure?: typeof ensureEmbedderModel;
    hasJobs?: () => boolean;
    isDisabled?: () => boolean;
    isDownloading?: () => boolean;
    isEligible?: () => boolean;
    isEmbedderLoaded?: () => Promise<boolean>;
    onReady?: () => Promise<void> | void;
    reconcile?: () => Promise<unknown>;
    verify?: () => Promise<string | undefined>;
  } = {}
): Promise<void> {
  if (embedderSyncInFlight !== undefined) {
    return embedderSyncInFlight;
  }
  const run = syncEmbedderModelOnce(deps).finally(() => {
    if (embedderSyncInFlight === run) {
      embedderSyncInFlight = undefined;
    }
  });
  embedderSyncInFlight = run;
  return run;
}

async function syncEmbedderModelOnce(deps: {
  ensure?: typeof ensureEmbedderModel;
  hasJobs?: () => boolean;
  isDisabled?: () => boolean;
  isDownloading?: () => boolean;
  isEligible?: () => boolean;
  isEmbedderLoaded?: () => Promise<boolean>;
  onReady?: () => Promise<void> | void;
  reconcile?: () => Promise<unknown>;
  verify?: () => Promise<string | undefined>;
}): Promise<void> {
  const isEligible =
    deps.isEligible ??
    (() =>
      hostPlatform.runsEmbedder &&
      !TEST &&
      !isMeasuredCopy() &&
      isSetUp() &&
      hasPairedPhone());
  if (!isEligible()) {
    return;
  }
  const hasJobs = deps.hasJobs ?? hasVoiceJobs;
  const reconcile = deps.reconcile ?? (() => voiceStart());
  const isDisabled = deps.isDisabled ?? (() => isEmbedderModelDisabled());
  const isDownloading =
    deps.isDownloading ??
    (() => readEmbedderModelStatus().state === "downloading");
  const isEmbedderLoaded =
    deps.isEmbedderLoaded ??
    (() =>
      hostPlatform.keepsVoice === "supervisor"
        ? Promise.resolve(true)
        : hostPlatform.launchd.isLoaded("voice-embedder"));
  const verify =
    deps.verify ??
    (() =>
      verifyCachedEmbedderModel(undefined, undefined, { fastStamp: false }));
  if (isDisabled()) {
    if (hasJobs()) {
      await reconcile();
    }
    return;
  }
  const verified = await verify();
  if (verified !== undefined) {
    // Recover automatically if a prior reconciliation failed or launchd unloaded `voice-embedder`.
    if (!(await isEmbedderLoaded())) {
      await reconcile();
      if (deps.onReady !== undefined) {
        await deps.onReady();
      } else {
        embedEvery();
      }
    }
    return;
  }
  if (isDownloading()) {
    return;
  }
  if (hasJobs()) {
    // Stop any stale voice-embedder launchd job before downloading if the file disappeared or failed integrity.
    await reconcile();
  }
  const ensure = deps.ensure ?? ensureEmbedderModel;
  await ensure({
    onReady: async () => {
      await reconcile();
      if (deps.onReady !== undefined) {
        await deps.onReady();
      } else {
        embedEvery();
      }
    },
  });
}

/** Named jobs retain their original startup order and individual cadence. */
const WATCH_JOB_DEFINITIONS: {
  every: number;
  isOn?: () => boolean;
  isQuietWhileFailing?: boolean;
  name: JobName;
  run: () => unknown;
  timeout?: number;
}[] = [
  {
    every: MIN,
    name: "watch.apple-health",
    run: () => syncMeasurements(),
  },
  { every: MIN, name: "watch.todo-list", run: readTodoListEachMinute },
  { every: MIN, name: "watch.done-seen", run: lookForPaymentsDone },
  { every: MIN, name: "watch.access-seen", run: lookForAccessDone },
  {
    every: 5 * SECOND,
    isOn: () => hostPlatform.unlocksFromPhone,
    name: "watch.unlock-asks",
    run: () => withdrawOpenUnlockAsksIfUnlocked(),
  },
  { every: MIN, name: "watch.exact-alerts", run: () => runExactAlertsJob() },
  { every: MIN, name: "watch.matter-waits", run: lookForMatterWaits },
  { every: MIN, name: "watch.chat-filters", run: readChatFilters },
  {
    every: MIN,
    name: "watch.sign-back-in",
    run: () =>
      signBackIn((n) => {
        afterLinked(n);
      }, wantsSignIn),
  },
  { every: MIN, name: "watch.sign-ins", run: recordSignIns },
  {
    // Often, for his sends fail while they are away. Windows' supervisor starts its own again.
    every: 10 * SECOND,
    isOn: () =>
      hostPlatform.keepsVoice === "launchd" &&
      hostPlatform.launchd.mayChangeJobs(),
    isQuietWhileFailing: true,
    name: "watch.bridges",
    run: async () => {
      await bringBackBridges();
      await applyPortalJoins();
    },
  },
  {
    every: MIN,
    name: "watch.process-logs",
    run: async () => {
      if (checkHostTakeover().stopped) {
        await stopBridges().catch((e: unknown) => {
          log("run.error", { ...errorOf(e), step: "watch.takeover" });
        });
        return;
      }
      if (isOwnLife()) {
        rotateProcessLogs();
      }
    },
  },
  {
    every: MIN,
    name: "watch.never-sleep",
    run: () => (isOwnLife() && !TEST ? reconcileNeverSleep() : undefined),
  },
  {
    every: MIN,
    name: "watch.resources",
    run: () => (isOwnLife() ? sampleResources() : undefined),
  },
  {
    every: EMBED_EVERY,
    name: "watch.embedder-model",
    run: () => syncEmbedderModel(),
  },
  {
    every: EMBED_EVERY,
    name: "watch.embed",
    run: () => embedSearched(),
  },
  { every: DESCRIBE_EVERY, name: "watch.describe", run: describeNew },
  { every: HOUR, name: "watch.pictures", run: writePersonPictures },
  {
    every: MIN,
    name: "watch.host-update",
    run: async () => {
      if (isOwnLife() && !TEST) {
        reportHostUpdate();
        reportUnreadableUpdate("transaction.json.unreadable");
        if (hostPlatform.watcherClearsParkedUpdate) {
          clearParkedUpdate(process.env.LIFE_VERSION ?? "");
        }
        await announceHostUpdate();
      }
    },
  },
  appointments,
  { every: 5 * MIN, name: "watch.encryption", run: checkEncryptionOffer },
  { every: HOUR, name: "watch.draft-files", run: sweepDraftFiles },
  { every: HOUR, name: "watch.send-files", run: sweepSendFiles },
  {
    every: HOUR,
    name: "watch.paused-imports",
    run: () => offerPausedImportReports(),
  },
  {
    every: STYLE_REFRESH_EVERY,
    name: "watch.style-refresh",
    run: refreshStyles,
  },
  {
    every: 5 * MIN,
    name: "watch.plugin-sources",
    run: async () => {
      let firstError: Error | undefined;
      for (const s of readySources()) {
        if (!s.sync) {
          continue;
        }
        try {
          await s.sync();
        } catch (error) {
          firstError ??=
            error instanceof Error ? error : new Error(String(error));
        }
      }
      if (firstError !== undefined) {
        throw firstError;
      }
    },
  },
];
export const WATCH_JOBS = WATCH_JOB_DEFINITIONS.map((job) =>
  job === appointments ? appointments : supervisedJob(job)
);
