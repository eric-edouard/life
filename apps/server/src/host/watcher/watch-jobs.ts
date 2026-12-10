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
import { lookForMatterWaitsLogged } from "../matters/matter-waits";
import { afterLinked } from "../messaging/bridges";
import { syncAppointments } from "../outputs/appointments-calendar";
import { lockReport, sendReport } from "../outputs/report";
import { rotateProcessLogs } from "../processes/process-logs";
import { describePhotos } from "./describe-photos";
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

let describing = false;
/** How often photos with no description are looked for: a pass takes about 8 minutes, so a new photo waits about this long. */
const DESCRIBE_EVERY = 10 * MIN;
/** On its own timer, one pass at a time, beside the loop and apart from the memory lock: the model runs for minutes (`describePhotos`). */
async function describeNew() {
  const from = settings().describePhotos?.from;
  if (describing || !from || !readySources().some((s) => s.kind === "photos")) {
    return;
  }
  describing = true;
  try {
    await describePhotos(from);
  } finally {
    describing = false;
  }
}

function minute() {
  syncMeasurements().catch((e: Error) =>
    log("run.error", { ...errorOf(e), step: "watch.apple-health" })
  );
  readTodoListEachMinute();
  mailStuckLock().catch((e: Error) =>
    log("run.error", { ...errorOf(e), step: "watch.lock" })
  );
  lookForPaymentsDone().catch((e: Error) =>
    log("run.error", { ...errorOf(e), step: "watch.done-seen" })
  );
  lookForAccessDone().catch((e: Error) =>
    log("run.error", { ...errorOf(e), step: "watch.access-seen" })
  );
  lookForMatterWaitsLogged();
  // The one process that signs a network back in with its remembered form (LINE): its PIN goes on the fix ask.
  signBackIn(afterLinked).catch((e: Error) =>
    log("run.error", { ...errorOf(e), step: "watch.sign-back-in" })
  );
  // The one process that reads who must sign in to a bridge: every process's fix asks read what it stores.
  recordSignIns().catch((e: Error) =>
    log("run.error", { ...errorOf(e), step: "watch.sign-ins" })
  );
  if (isOwnLife()) {
    rotateProcessLogs();
    sampleResources().catch((e: Error) =>
      log("run.error", { ...errorOf(e), step: "watch.resources" })
    );
  }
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

let keepingPictures = false;
/** Each hour, one at a time, off the night's path: the person pictures (`memory/people/person-pictures.ts`). */
function picturesEvery() {
  if (keepingPictures) {
    return;
  }
  keepingPictures = true;
  writePersonPictures()
    .catch((e: Error) =>
      log("run.error", { ...errorOf(e), step: "watch.pictures" })
    )
    .finally(() => {
      keepingPictures = false;
    });
}

/** How often his calendar is brought in line with the appointments (the only sync of them, `appointments-calendar.ts`). */
const APPOINTMENTS_EVERY = 30 * MIN;
export function appointmentsEvery() {
  syncAppointments().catch((e: Error) =>
    log("run.error", { error: e.message, step: "watch.appointments" })
  );
}

export function embedEvery(units?: readonly string[]) {
  embedSearched(units).catch((e: Error) =>
    log("run.error", { ...errorOf(e), step: "watch.embed" })
  );
}

function describeEvery() {
  describeNew().catch((e: Error) =>
    log("run.error", { ...errorOf(e), step: "watch.describe" })
  );
}

/** The draft files no card holds, swept each hour (`sweepDraftFiles`). */
function sweepDraftFilesEvery() {
  try {
    sweepDraftFiles();
  } catch (e) {
    log("run.error", { ...errorOf(e as Error), step: "watch.draft-files" });
  }
}

const refreshStyles = styleRefresher();
/** The wanted communication styles made, and styles refreshed on events (`style-refresh.ts`). */
function refreshStylesEvery() {
  refreshStyles().catch((e: Error) =>
    log("run.error", { ...errorOf(e), step: "watch.style-refresh" })
  );
}

/** Each timed job and how often it runs, in the order the watcher starts them. */
export const WATCH_JOBS = [
  { every: MIN, run: minute },
  { every: EMBED_EVERY, run: () => embedEvery() },
  { every: DESCRIBE_EVERY, run: describeEvery },
  { every: HOUR, run: picturesEvery },
  { every: APPOINTMENTS_EVERY, run: appointmentsEvery },
  { every: HOUR, run: sweepDraftFilesEvery },
  { every: STYLE_REFRESH_EVERY, run: refreshStylesEvery },
];
