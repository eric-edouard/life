import { clock } from "@life/server/src/core/clock";
import { connect, holdArchive, migrateDb } from "@voice/db";
import { intelligenceRuns } from "@voice/db/schema";
import { eq } from "drizzle-orm";
import { createApp } from "./app";
import { snapshotArchive } from "./backup/backup";
import { runCommand } from "./backup/export";
import { regroupDirty } from "./cut/grouping";
import { queueCache } from "./naming/naming-cache";
import { askForUploads, TICK_MS } from "./reads/latency";
import { searchFor } from "./search/search";
import { services } from "./services";
import { loadConfig } from "./shared/config";
import { setServerBuild } from "./shared/process-state";
import { audioStore } from "./store/audio-store";
import { logged, reportError } from "./store/error-reporting";
import { refreshOwnerTimeZone } from "./store/heartbeats";
import { loadSwitches } from "./store/switches";
import { ARCHIVE_COPY_WORKER_URL, VOICE_MAP_WORKER_URL } from "./worker-urls";

// `voice-server export|import <folder>`: the archive as a folder (export.ts), and no server.
const [command] = process.argv.slice(2);
if (command === "export" || command === "import") {
  process.exit(
    await runCommand(
      process.argv.slice(2),
      process.env,
      ARCHIVE_COPY_WORKER_URL
    )
  );
}

const config = loadConfig(process.env);
setServerBuild(config.BUILD_SHA);
// Kept referenced until exit: the lock lasts as long as its connection.
const archiveLock = holdArchive(config.DATABASE_PATH);
process.on("exit", () => archiveLock.close());
const db = connect(config.DATABASE_PATH);
// A crash, thrown or a promise nobody awaited, is reported like any background failure; Host
// restarts the server.
const crashed = (error: unknown) => {
  reportError(db, "crash", error);
  process.exit(1);
};
process.on("uncaughtException", crashed);
process.on("unhandledRejection", crashed);
migrateDb(db);
refreshOwnerTimeZone(db);
loadSwitches(db);
// Nothing runs before this process: a run a restart (a deploy) cut off waits, and the next
// drain resumes it where it stopped (intelligence_calls).
db.update(intelligenceRuns)
  .set({ error: "cut off by a restart", state: "waiting" })
  .where(eq(intelligenceRuns.state, "running"))
  .run();
const queue = queueCache(db, VOICE_MAP_WORKER_URL);
process.on("exit", () => queue.close());
const s = services(config, db, {
  audio: audioStore(config),
  queue,
  search: searchFor(db),
});
const { excerpts, health, mac, nudge, rolling, search, speakerUpkeep, worker } =
  s;
const app = createApp(s);

const CHECK_IN_MS = 15 * 60_000;

// ponytail: in-process timer, assumes one replica; move to a cron service if scaled out.
// The search sweep also indexes what reconcile completed, and the backlog at startup. The
// credits are read at startup too, so a deploy knows at once whether uploads may go.
search?.index();
// The credits, what reconcile settles, then what can go.
worker
  .tick()
  .catch((error: unknown) => reportError(db, "reconcile loop", error));
// What is due to summarize, for `GET /status`, before the first tick (it rolls if the Mac is there).
rolling.drain();
let snapshotAfter = 0;
let checkInAfter = 0;
setInterval(() => {
  worker
    .tick()
    .catch((error: unknown) => reportError(db, "reconcile loop", error))
    .finally(() => search?.index());
  // The Pendant records and the phone's heard-through lags: it sends what is ready.
  askForUploads(db, nudge).catch((error: unknown) =>
    reportError(db, "upload push", error)
  );
  // Every 15 minutes: the Mac's check-in, which wakes the phone to answer with a heartbeat.
  if (clock().getTime() >= checkInAfter) {
    checkInAfter = clock().getTime() + CHECK_IN_MS;
    nudge("check_in");
  }
  // A thin phone's pages not labeled or cut yet (a pass after each stored batch does most).
  s.pages.poke();
  // Sources a regroup failed to cover, then the summaries due, if the Mac is there (they also
  // start the moment the Mac wakes).
  logged(db, "regroup", () => regroupDirty(db));
  rolling.drain();
  // Once a night: match old conversations again, rebuild unnamed groups, expire voice data.
  speakerUpkeep.nightly();
  // Jobs whose turns were not cut yet: the speech service was away, or a restart cut it off.
  excerpts
    .pending()
    .catch((error: unknown) => reportError(db, "excerpts", error));
  // Once a day: the restic snapshot when it is set up (restic.ts), else the archive copied to the
  // bucket (or AUDIO_DIR) beside the phone's snapshots; tried at most hourly, so a failing
  // bucket costs one copy an hour, never two at once.
  if (clock().getTime() >= snapshotAfter) {
    snapshotAfter = clock().getTime() + 3_600_000;
    (s.restic
      ? s.restic.daily()
      : snapshotArchive(db, s.audio, ARCHIVE_COPY_WORKER_URL)
    ).catch((error: unknown) => reportError(db, "archive snapshot", error));
  }
  // Once an hour: the archive's invariants, and an email to the owner when one breaks.
  health
    .hourly()
    .catch((error: unknown) => reportError(db, "archive health", error));
  // Where each conversation stands and why it waits (the Mac, credits, a switch), in the feed.
  logged(db, "conversation states", () => s.states.refresh());
}, TICK_MS);

export default {
  fetch: app.fetch,
  hostname: config.LISTEN_HOST,
  // The feed holds a request up to 60 s (`wait`), and an upload from a slow phone takes a
  // while; Bun's 10 s default would cut both off.
  idleTimeout: 255,
  port: config.PORT,
  websocket: mac.websocket,
};
