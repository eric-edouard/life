import { clock } from "@life/server/src/core/clock";
import { runThreadAheadOfOtherWork } from "@life/server/src/core/cpu-priority";
import { drainReporting } from "@life/server/src/core/developer-reporting";
import { tendHeap } from "@life/server/src/core/tend-heap";
import {
  clearVoiceModelCalls,
  runVoiceModelCall,
  stopVoiceModelCalls,
} from "@life/server/src/models/voice-model-call";
import {
  connect,
  holdArchive,
  migrateDb,
  readArchiveComputerCallState,
} from "@voice/db";

import { createApp, LISTENER } from "./app";
import { runCommand, snapshotArchive } from "./backup/index";
import { regroupDirty } from "./cut/index";
import { queueCache } from "./naming/index";
import { askForUploads, TICK_MS } from "./reads/index";
import { searchFor } from "./search/index";
import { loadConfig, services } from "./services";
import {
  audioStore,
  clearAudioParts,
  chooseRecording,
  loadRecordingChoices,
  loadSwitches,
  logged,
  record,
  recoverHolding,
  refreshOwnerTimeZone,
  removeComputerCallAudio,
  reportError,
  resumeInterruptedRuns,
  setServerBuild,
  settleInterruptedSends,
  withHeldAudio,
} from "./store/index";
import { ARCHIVE_COPY_WORKER_URL, VOICE_MAP_WORKER_URL } from "./worker-urls";

// Strip BUN_BE_BUN immediately so child processes spawned by the voice server (restic, ffmpeg, etc.)
// never inherit Bun CLI mode from the shared packaged `life` runtime.
delete process.env.BUN_BE_BUN;

// `voice-server export|import <folder>`: the archive as a folder (export.ts), and no server.
// `voice-server archive-seq`: read-only JSON status of `computer:*` rows and max `change_log.seq` before upgrade.
const [command] = process.argv.slice(2);
if (command === "archive-seq") {
  const dbPath = process.env.DATABASE_PATH;
  if (dbPath === undefined || dbPath === "") {
    process.stdout.write(
      `${JSON.stringify({ error: "Set DATABASE_PATH", ok: false })}\n`
    );
    process.exit(1);
  }
  try {
    process.stdout.write(
      `${JSON.stringify({ ok: true, ...readArchiveComputerCallState(dbPath) })}\n`
    );
    process.exit(0);
  } catch (error) {
    process.stdout.write(
      `${JSON.stringify({
        error: error instanceof Error ? error.message : String(error),
        ok: false,
      })}\n`
    );
    process.exit(1);
  }
}
if (command === "export" || command === "import") {
  process.exit(
    await runCommand(
      process.argv.slice(2),
      process.env,
      ARCHIVE_COPY_WORKER_URL
    )
  );
}

runThreadAheadOfOtherWork(process.platform);
tendHeap("voice-server");
const config = loadConfig(process.env);
setServerBuild(config.BUILD_SHA);
// Kept referenced until exit: the lock lasts as long as its connection.
const archiveLock = holdArchive(config.DATABASE_PATH);
process.on("exit", () => archiveLock.close());
const db = connect(config.DATABASE_PATH);
// A crash, thrown or a promise nobody awaited, is reported like any background failure; Host
// restarts the server.
const crashed = async (error: unknown): Promise<never> => {
  reportError(db, "crash", error);
  await drainReporting();
  process.exit(1);
};
process.on("uncaughtException", (error: unknown) => {
  void crashed(error);
});
process.on("unhandledRejection", (error: unknown) => {
  void crashed(error);
});
// launchd stops the server: the model calls it runs would go on without it. Their runs resume at the next start.
process.on("SIGTERM", () => {
  stopVoiceModelCalls();
  process.exit(0);
});
migrateDb(db, (step) => {
  if (step.state === "skipped") {
    reportError(db, "compress old transcripts", step.error);
  } else {
    record(db, "archive.compress_transcripts", step);
  }
});
refreshOwnerTimeZone(db);
loadSwitches(db);
loadRecordingChoices(db);
if (config.LIFE_RECORDING_CHOICE) {
  chooseRecording(db, config.LIFE_RECORDING_CHOICE);
}
// Nothing runs before this process: a run a restart (a deploy) cut off waits, and the next
// drain resumes it where it stopped (intelligence_calls). Interrupted paid transcription sends are
// failed as possibly charged without replay; unbilled local speech claims requeue.
resumeInterruptedRuns(db);
settleInterruptedSends(db);
// Before anything is received: a part file found later could be an upload being written.
if (config.AUDIO_DIR !== undefined && config.AUDIO_DIR !== "") {
  await removeComputerCallAudio(config.DATABASE_PATH, config.AUDIO_DIR).catch(
    (error: unknown) => reportError(db, "remove computer call audio", error)
  );
  await clearAudioParts(config.AUDIO_DIR);
}
// Before anything is received too: what a crash left between the holding store and its ledger.
await recoverHolding(db);
await clearVoiceModelCalls().catch((error: unknown) =>
  reportError(db, "model call folders", error)
);
const queue = queueCache(db, VOICE_MAP_WORKER_URL);
process.on("exit", () => queue.close());
// Pre-warm the naming queue off-thread at boot so the first GET /naming-queue hits warm cache instead of cold-scanning.
queue.warm();
const s = services(config, db, {
  audio: withHeldAudio(db, audioStore(config)),
  // On Windows only OpenRouter runs voice AI (CLI subscription runners are macOS-only).
  runModelCall:
    process.platform === "win32"
      ? (call) =>
          call.engine === "openrouter"
            ? runVoiceModelCall(call)
            : Promise.resolve({
                canRetryLater: false,
                unrun: "Only OpenRouter runs voice AI on Windows.",
              })
      : runVoiceModelCall,
  queue,
  search: searchFor(db),
});
const { excerpts, health, nudge, rolling, search, speakerUpkeep, worker } = s;
const app = createApp(s);

// Before the sweeps below, whose first rounds read the most: a phone or Life asking now is answered between two of them.
Bun.serve({
  ...LISTENER,
  fetch: app.fetch,
  hostname: config.LISTEN_HOST,
  port: config.PORT,
});

const CHECK_IN_MS = 15 * 60_000;

// ponytail: in-process timer, assumes one replica; move to a cron service if scaled out.
// The search sweep also indexes what reconcile settled, and the backlog at startup.
void search?.index();
// What reconcile settles, then what can go.
worker
  .tick()
  .catch((error: unknown) => reportError(db, "reconcile loop", error));
// What is due to summarize, for `GET /status`, before the first tick.
void rolling.drain();
let snapshotAfter = 0;
let checkInAfter = 0;
let backupChain: Promise<unknown> = Promise.resolve();
// Serialize nightly audio tiering and daily archive snapshots so tiering never deletes `.ogg`
// files while `exportArchive` is copying them.
const enqueueBackup = (label: string, run: () => Promise<unknown> | null) => {
  backupChain = backupChain
    .then(() => run())
    .catch((error: unknown) => reportError(db, label, error));
};
const stagger = (delayMs: number, run: () => void) => {
  setTimeout(run, delayMs).unref();
};
const runReconcileTick = async () => {
  try {
    await worker.tick();
  } catch (error: unknown) {
    reportError(db, "reconcile loop", error);
  } finally {
    void search?.index();
  }
};
setInterval(() => {
  void runReconcileTick();
  // Stagger secondary background work across the 5-minute window so live HTTP/dictation/search requests never hit a synchronized spike.
  stagger(15_000, () => {
    // The Pendant records and the phone's heard-through lags: it sends what is ready.
    askForUploads(db, nudge).catch((error: unknown) =>
      reportError(db, "upload push", error)
    );
    // Every 15 minutes: the Mac's check-in, which wakes the phone to answer with a heartbeat.
    if (clock().getTime() >= checkInAfter) {
      checkInAfter = clock().getTime() + CHECK_IN_MS;
      void nudge("check_in");
    }
  });
  stagger(30_000, () => {
    // A thin phone's pages not labeled or cut yet (a pass after each stored batch does most).
    s.pages.poke();
    // Recordings that wait until Life knows whose voices they are: what is due to be heard, or to go.
    s.held.poke();
    // Sources a regroup failed to cover, then the voices still to read.
    logged(db, "regroup", () => {
      regroupDirty(db);
    });
    void rolling.drain();
    // Jobs whose turns were not cut yet: the speech service was away, or a restart cut it off.
    excerpts
      .pending()
      .catch((error: unknown) => reportError(db, "excerpts", error));
    // What only the words are kept of, once they are.
    s.letGoOfHeardAudio().catch((error: unknown) =>
      reportError(db, "words only audio", error)
    );
  });
  stagger(45_000, () => {
    // Where each conversation stands and why it waits (the Mac, credits, a switch), in the feed.
    logged(db, "conversation states", () => {
      s.states.refresh();
    });
    logged(db, "wake drift", () => {
      s.wakeDrift.refresh();
    });
    s.wakeFlywheel
      .tick()
      .catch((error: unknown) => reportError(db, "wake flywheel", error));
  });
  stagger(60_000, () => {
    // Once a night: match old conversations again, rebuild unnamed groups, expire voice data.
    void speakerUpkeep.nightly();
    // Once a night (after 04:00): transcode aged blocks and prune restic-archived cold raw packs.
    enqueueBackup("audio tiering", () => s.tiering.nightly());
    // Once a day: the restic snapshot when it is set up (restic.ts), else the archive copied to the
    // audio store (or AUDIO_DIR) beside the phone's snapshots; tried at most hourly, so a failing
    // audio store costs one copy an hour, never two at once.
    if (clock().getTime() >= snapshotAfter) {
      snapshotAfter = clock().getTime() + 3_600_000;
      enqueueBackup("archive snapshot", () =>
        s.restic
          ? s.restic.daily()
          : snapshotArchive(db, s.audio, ARCHIVE_COPY_WORKER_URL)
      );
    }
    // Once an hour: the archive's invariants, and an email to the owner when one breaks.
    health
      .hourly()
      .catch((error: unknown) => reportError(db, "archive health", error));
  });
}, TICK_MS);
