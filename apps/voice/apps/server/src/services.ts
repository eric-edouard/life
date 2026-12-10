// Everything the routes and the background loops share, built once: index.ts serves it, the
// tests override parts of it, scripts/openapi.ts only reads the routes it gives.

import type { Pusher } from "@life/push-relay/apns-request";
import type { Db } from "@voice/db";
import { type HealthWatch, healthWatch } from "./backup/archive-health";
import { type Restic, resticFor } from "./backup/restic";
import { type Rolling, rollingVoices } from "./intelligence/rolling";
import { type MacSocket, macSocket } from "./mac/mac-socket";
import { macProvider, type Provider } from "./mac/providers";
import { type ExcerptSampler, excerptSampler } from "./naming/excerpts";
import { type QueueCache, queueCache } from "./naming/naming-cache";
import {
  type Notice,
  type Nudge,
  phoneNotice,
  phoneNudger,
  pusherFor,
} from "./push/apns";
import {
  type ConversationStates,
  conversationStates,
} from "./reads/conversation-state";
import type { Search } from "./search/search";
import type { Config } from "./shared/config";
import { type VoiceUpkeep, voiceUpkeep } from "./speakers/upkeep";
import { type AudioStore, memoryAudioStore } from "./store/audio-store";
import { reportError } from "./store/error-reporting";
import { switches } from "./store/switches";
import { type VadWorker, vadWorker } from "./thin-phone/page-audio";
import {
  type PageProcessor,
  pageProcessor,
} from "./thin-phone/page-processing";
import { type JobWorker, jobWorker } from "./transcribe/jobs";
import {
  ARCHIVE_COPY_WORKER_URL,
  VAD_WORKER_URL,
  VOICE_MAP_WORKER_URL,
} from "./worker-urls";

export function services(
  config: Config,
  db: Db,
  {
    // The app's own key when this install holds it, else the push relay; a test passes its own.
    apns = pusherFor(config),
    // Every job's audio: the bucket, which index.ts passes; in memory for tests.
    audio = memoryAudioStore(),
    mac = macSocket(db),
    // The one sender of jobs to ElevenLabs, from the bucket; it first closes the phone's speech
    // fragments into blocks (cutter.ts).
    worker = jobWorker(db, config, audio, mac),
    // Summaries run only on the Mac, on the owner's Max plan; never on a paid API.
    intelligence = macProvider(mac, () => !switches().ai),
    // Tells the phone a transcript or summary is ready (a silent push to the same app).
    nudge = phoneNudger(db, apns),
    // The voices to name.
    queue = queueCache(db, VOICE_MAP_WORKER_URL),
    // A push another app of the owner's asks for (Life: each voice ask it heard, its cards).
    notice = phoneNotice(db, apns),
    // The voices read, window by window as conversations go on, on the Mac.
    rolling = rollingVoices(db, { mac: intelligence, nudge }),
    // At voice's embedder, which index.ts passes; none for tests, so none calls it.
    search = null,
    speakerUpkeep = voiceUpkeep(db),
    // Cuts a job's clean turns from its bucket audio and embeds them (docs/processing.md, "Speakers"). Summaries
    // name speakers when read, so recognition starts nothing.
    excerpts = excerptSampler(db, config, audio, () => mac.vouchedThrough()),
    // The archive's invariants, hourly, with an email to the owner when one breaks.
    health = healthWatch(db, config),
    // The daily restic snapshot, when RESTIC_* is set.
    restic = resticFor(db, config, ARCHIVE_COPY_WORKER_URL),
    // Silero's worker, one per process: a thin phone's pages are labeled there one call at a time.
    vad = vadWorker(VAD_WORKER_URL),
    // A thin phone's raw pages, labeled and cut into speech fragments here.
    pages = pageProcessor(db, audio, worker, {
      vad,
      vouched: () => mac.vouchedThrough().getTime(),
    }),
  }: {
    apns?: Pusher;
    audio?: AudioStore;
    excerpts?: ExcerptSampler;
    health?: HealthWatch;
    intelligence?: Provider | null;
    mac?: MacSocket;
    vad?: VadWorker;
    notice?: Notice;
    nudge?: Nudge;
    pages?: PageProcessor;
    queue?: QueueCache;
    restic?: Restic | null;
    rolling?: Rolling;
    search?: Search | null;
    speakerUpkeep?: VoiceUpkeep;
    worker?: JobWorker;
  } = {}
) {
  // Where each conversation stands and why it waits, from its jobs, words and summary, the
  // switches, the credits and the Mac.
  const states: ConversationStates = conversationStates(db, {
    creditsOut: worker.creditsOut,
    macAble: () => mac.able(),
    macStuckSince: () => mac.stuckSince(),
  });
  // A transcript stored, by whichever path (job-results.ts `complete`, after its turns and grouping): its
  // conversation's voices are read, its clean turns are cut and recognized, the phone hears of it,
  // and its state moves. The 5-minute sweeps catch what a crash cut off.
  worker.onCompleted(async (job) => {
    const log = (what: string) => (error: unknown) =>
      reportError(db, what, error);
    rolling.drain().catch(log("rolling"));
    excerpts.job(job.id).catch(log("excerpts"));
    await nudge("transcript", { job: job.id });
    states.refresh();
  });
  // The Mac woke up or came back: what waits for it runs now.
  mac.onAble(() => {
    rolling.drain();
  });
  // A raw-page source regrouped: as after the iPhone's timeline.
  pages.onRegrouped(() => {
    rolling.drain();
    states.refresh();
  });
  // The Mac's word can move its watermark: blocks and jobs held for it go now (cutter.ts, jobs.ts
  // `claim`).
  mac.onState(() => {
    worker.poke();
    // A thin phone's audio waits to be labeled until the Mac vouches for it (page-labels.ts).
    pages.poke();
  });
  return {
    audio,
    config,
    db,
    excerpts,
    health,
    intelligence,
    mac,
    notice,
    nudge,
    pages,
    queue,
    restic,
    rolling,
    search,
    speakerUpkeep,
    states,
    worker,
  };
}

export type Services = ReturnType<typeof services>;
