import { clock, HOUR, MIN } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { isOwnLife } from "../../core/platform";
import { setSettings, settings } from "../../core/settings";
import { recordSignIns } from "../../memory/decisions/fix-decisions";
import { writePersonPictures } from "../../memory/people/person-pictures";
import { readSearchedTexts } from "../../memory/search/index-writer";
import { embedderNow, embedNew } from "../../memory/search/vectors";
import { processingSince } from "../../memory/store/memory-lock";
import { readySources, SOURCES } from "../../memory/units/sources";
import { isOnline } from "../../models/llm";
import { matrixService } from "../../sources/matrix/matrix-service";
import { voiceServerMissing } from "../../sources/voice-server/voice-server-call";
import { lookForAccessDone, lookForPaymentsDone } from "../cards/done-seen";
import { sweepDraftFiles } from "../cards/draft-files";
import { lookForMatterWaits } from "../matters/matter-waits";
import { afterLinked } from "../messaging/bridges";
import { syncAppointments } from "../outputs/appointments-calendar";
import { lockReport, sendReport } from "../outputs/report";
import { rotateProcessLogs } from "../processes/process-logs";
import { runReleaseSteps } from "../release-steps/release-steps";
import { describePhotos } from "./describe-photos";
import { supervisedJob } from "./job-status";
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
  const sync = deps.sync ?? (async () => bg?.sync());
  if (!hasPhysical) {
    if (hasCopy() || voiceMissing()) {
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
  if (!(from && readySources().some((s) => s.kind === "photos"))) {
    return;
  }
  await describePhotos(from);
}

const STUCK_MS = 3 * HOUR;
/** A run going over 3 hours (a night, its unlocked sweep included: `processingSince`), mailed from here: a hung night blocks every tick that could tell. Online only. */
export async function mailStuckLock() {
  const held = processingSince();
  if (
    held &&
    clock().getTime() - held.getTime() > STUCK_MS &&
    (await isOnline())
  ) {
    await sendReport(
      `lock/${held.toISOString()}`,
      lockReport(held.toISOString())
    );
  }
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
  embedSearched(units).catch((e: Error) =>
    log("run.error", { ...errorOf(e), step: "watch.embed" })
  );
}

const refreshStyles = styleRefresher();

/** Named jobs retain their original startup order and individual cadence. */
const WATCH_JOB_DEFINITIONS: {
  every: number;
  name: string;
  run: () => unknown;
  timeout?: number;
}[] = [
  {
    every: MIN,
    name: "watch.release-steps",
    run: () => runReleaseSteps("after-start"),
  },
  {
    every: MIN,
    name: "watch.apple-health",
    run: () => syncMeasurements(),
  },
  { every: MIN, name: "watch.todo-list", run: readTodoListEachMinute },
  { every: MIN, name: "watch.lock", run: mailStuckLock },
  { every: MIN, name: "watch.done-seen", run: lookForPaymentsDone },
  { every: MIN, name: "watch.access-seen", run: lookForAccessDone },
  { every: MIN, name: "watch.matter-waits", run: lookForMatterWaits },
  {
    every: MIN,
    name: "watch.sign-back-in",
    run: () => signBackIn(afterLinked),
  },
  { every: MIN, name: "watch.sign-ins", run: recordSignIns },
  {
    every: MIN,
    name: "watch.process-logs",
    run: () => {
      if (isOwnLife()) {
        rotateProcessLogs();
      }
    },
  },
  {
    every: MIN,
    name: "watch.resources",
    run: () => (isOwnLife() ? sampleResources() : undefined),
  },
  {
    every: EMBED_EVERY,
    name: "watch.embed",
    run: () => embedSearched(),
  },
  { every: DESCRIBE_EVERY, name: "watch.describe", run: describeNew },
  { every: HOUR, name: "watch.pictures", run: writePersonPictures },
  appointments,
  { every: HOUR, name: "watch.draft-files", run: sweepDraftFiles },
  {
    every: STYLE_REFRESH_EVERY,
    name: "watch.style-refresh",
    run: refreshStyles,
  },
];
export const WATCH_JOBS = WATCH_JOB_DEFINITIONS.map((job) =>
  job === appointments ? appointments : supervisedJob(job)
);
