// Everything the routes and the background loops share, built once: index.ts serves it, the
// tests override parts of it, scripts/openapi.ts only reads the routes it gives.

import type { Pusher } from "@life/push-relay/apns-request";
import type { Db } from "@voice/db";
import { keptAudioChoices, keptVoicesChoices } from "@voice/db/schema";
import { z } from "zod";

import type { AudioTiering, HealthWatch, Restic } from "./backup/index";
import { audioTiering, healthWatch, resticFor } from "./backup/index";
import type { Rolling } from "./intelligence/index";
import { rollingVoices } from "./intelligence/index";
import type { HeldVoices } from "./keeping/index";
import { heldVoices, letGoOfHeardAudio } from "./keeping/index";
import type { MacModel, ModelCalls, RunModelCall } from "./mac/index";
import { macProvider, modelCalls } from "./mac/index";
import type { ExcerptSampler, QueueCache } from "./naming/index";
import { excerptSampler, queueCache } from "./naming/index";
import type {
  Notice,
  Nudge,
  HeyLifeActivities,
  PairedClientCheck,
} from "./push/index";
import {
  APP_TOPIC,
  heyLifeActivities,
  lifePairedClientCheck,
  phoneNotice,
  phoneNudger,
  pusherFor,
  protectedActivitySender,
  recordActivityDeletion,
} from "./push/index";
import type { ConversationStates } from "./reads/index";
import { conversationStates } from "./reads/index";
import type { Search } from "./search/index";
import { Hex64 } from "./shared/index";
import type { VoiceUpkeep } from "./speakers/index";
import { voiceUpkeep } from "./speakers/index";
import type { AudioStore } from "./store/index";
import {
  memoryAudioStore,
  reportError,
  settlePendingPresses,
  switches,
} from "./store/index";
import type { PageProcessor, VadWorker } from "./thin-phone/index";
import { pageProcessor, vadWorker } from "./thin-phone/index";
import type { JobWorker, MaiTransport } from "./transcribe/index";
import { jobWorker } from "./transcribe/index";
import { createWakeDriftCache, createWakeFlywheel } from "./wake/index";
import {
  ARCHIVE_COPY_WORKER_URL,
  ARCHIVE_HEALTH_WORKER_URL,
  VAD_WORKER_URL,
  VOICE_MAP_WORKER_URL,
} from "./worker-urls";

export function services(
  config: Config,
  db: Db,
  {
    // The app's own key when this install holds it, else the push relay; a test passes its own.
    apns = pusherFor(config),
    // Every job's audio: the audio store, which index.ts passes; in memory for tests.
    audio = memoryAudioStore(),
    // The one sender of jobs to the local speech service or MAI, from the audio store; it first
    // closes the phone's speech fragments into blocks (cutter.ts).
    worker = jobWorker(db, config, audio),
    // What runs a model call, which index.ts passes; none for tests, so none runs a program.
    runModelCall = null,
    // The model calls, on the owner's subscription; never on a paid API.
    calls = modelCalls(db, runModelCall),
    intelligence = macProvider(calls, () => !switches().ai),
    // Tells the phone a transcript or summary is ready (a silent push to the same app).
    nudge = phoneNudger(db, apns),
    // The voices to name.
    queue = queueCache(db, VOICE_MAP_WORKER_URL),
    // A push another app of the owner's asks for (Life: each voice ask it heard, its cards).
    notice = phoneNotice(db, apns),
    // Verifies whether a paired phone's OAuth client id is still active against Life's loopback endpoint.
    isClientPaired = lifePairedClientCheck({
      token: config.LIFE_PAIRED_CHECK_TOKEN,
      url: config.LIFE_PAIRED_CHECK_URL,
    }),
    // The Hey Life Live Activity's pushes: its start at the wake mark, then each change of state; each send verifies
    // live phone pairing against Life and fails closed when unreachable.
    heyLife = heyLifeActivities(db, protectedActivitySender(apns, config), {
      isClientPaired,
      recordDeletion: recordActivityDeletion(config),
    }),
    // The voices read, window by window as conversations go on, on the Mac.
    rolling = rollingVoices(db, { mac: intelligence, nudge }),
    // At voice's embedder, which index.ts passes; none for tests, so none calls it.
    search = null,
    speakerUpkeep = voiceUpkeep(db),
    // Cuts a job's clean turns from its audio store audio and embeds them (docs/processing.md, "Speakers"). Summaries
    // name speakers when read, so recognition starts nothing.
    excerpts = excerptSampler(
      db,
      config.IDENTITY_RECOGNITION === "off" ? {} : config,
      audio
    ),
    // The archive's invariants, hourly, with an email to the owner when one breaks.
    health = healthWatch(db, config, ARCHIVE_HEALTH_WORKER_URL),
    // The daily restic snapshot, when RESTIC_* is set.
    restic = resticFor(db, config, ARCHIVE_COPY_WORKER_URL),
    // Nightly tiered audio storage: transcode blocks >=30d/90d and prune cold restic-verified packs.
    tiering = audioTiering(db, config, audio, restic),
    // Silero's worker, one per process: a thin phone's pages are labeled there one call at a time.
    vad = vadWorker(VAD_WORKER_URL),
    // A thin phone's raw pages, labeled and cut into speech fragments here.
    pages = pageProcessor(db, audio, worker, {
      vad,
    }),
    // The recordings that wait until Life knows whose voices they are.
    held = heldVoices(db, config, {
      audio,
      onReleased: () => worker.poke(),
      onSettled: () => pages.poke(),
      wakes: () => worker.wakesToCut(),
    }),
  }: {
    apns?: Pusher;
    audio?: AudioStore;
    calls?: ModelCalls;
    excerpts?: ExcerptSampler;
    health?: HealthWatch;
    held?: HeldVoices;
    heyLife?: HeyLifeActivities;
    intelligence?: MacModel | null;
    isClientPaired?: PairedClientCheck;
    vad?: VadWorker;
    notice?: Notice;
    nudge?: Nudge;
    pages?: PageProcessor;
    queue?: QueueCache;
    restic?: Restic | null;
    rolling?: Rolling;
    runModelCall?: RunModelCall | null;
    search?: Search | null;
    speakerUpkeep?: VoiceUpkeep;
    tiering?: AudioTiering;
    worker?: JobWorker;
  } = {}
) {
  // Where each conversation stands and why it waits, from its jobs, words and summary, the
  // switches and the Mac.
  const states: ConversationStates = conversationStates(db, {
    creditsOut: () => false,
    macAble: () => calls.able(),
  });
  const log = (what: string) => (error: unknown) =>
    reportError(db, what, error);
  // A transcript stored, by whichever path (job-results.ts `complete`, after its turns and grouping): its
  // conversation's voices are read, its clean turns are cut and recognized, the phone hears of it,
  // and its state moves. The 5-minute sweeps catch what a crash cut off.
  worker.onCompleted(async (job, isWake) => {
    settlePendingPresses(db);
    rolling.drain().catch(log("rolling"));
    excerpts.job(job.id, isWake).catch(log("excerpts"));
    await nudge("transcript", { job: job.id });
    states.refresh();
  });
  // Voices start beside MAI for wakes (interactive) and hybrid jobs with routed turns (ordinary).
  worker.onWakeHeard((job, predicted, isWake) => {
    excerpts.ahead(job.id, predicted, isWake).catch(log("excerpts"));
  });
  worker.onPoked(held.poke);
  worker.onWakeSending((mark) => {
    heyLife.transcribing(mark.start).catch(log("heyLife"));
  });
  // A raw-page source regrouped: as after the iPhone's timeline.
  pages.onRegrouped(() => {
    rolling.drain().catch(log("rolling"));
    states.refresh();
  });
  const wakeDrift = createWakeDriftCache(db, config);
  const wakeFlywheel = createWakeFlywheel({ audio, config, db });
  return {
    audio,
    calls,
    config,
    db,
    excerpts,
    health,
    held,
    heyLife,
    intelligence,
    isClientPaired,
    // The audio of what only the words are kept of goes once it was heard.
    letGoOfHeardAudio: () => letGoOfHeardAudio(db, audio, excerpts.isOn()),
    notice,
    nudge,
    pages,
    queue,
    restic,
    rolling,
    search,
    speakerUpkeep,
    states,
    tiering,
    wakeDrift,
    wakeFlywheel,
    worker,
  };
}

export type Services = ReturnType<typeof services>;

// Environment is parsed once at wiring; stages declare the inputs they consume.
const Env = z.object({
  // Archive alerts (alert.ts), through Resend: from ALERT_EMAIL_FROM (`Name <alerts@your.domain>`, a
  // domain verified there) to ALERT_EMAIL_TO. No alert email without both and RESEND_API_KEY.
  ALERT_EMAIL_FROM: z.string().min(1).optional(),
  ALERT_EMAIL_TO: z.email().optional(),
  // Pushes to the phone (apns.ts), with a token-based .p8 key: an install holding the app's own key (the
  // developer's) signs and sends its pushes itself, to APNS_ENVIRONMENT and with APNS_TOPIC; every other
  // install sends them through the push relay (`pushRelayUrl`), which holds that key. A token APNS_ENVIRONMENT
  // calls bad is tried on the other host (an Xcode build's token is sandbox, an Ad Hoc OTA build's production).
  APNS_ENVIRONMENT: z.enum(["sandbox", "production"]).default("sandbox"),
  APNS_KEY_ID: z.string().min(1).optional(),
  // The .p8 file's contents.
  APNS_PRIVATE_KEY: z.string().min(1).optional(),
  APNS_TEAM_ID: z.string().min(1).optional(),
  // The app's bundle id (`APP_TOPIC`, read from apps/ios/project.yml); set it for a development build under
  // another one.
  APNS_TOPIC: z.string().min(1).default(APP_TOPIC),
  // The local durable audio store (store/audio-store.ts), required when the server starts.
  AUDIO_DIR: z.string().min(1).optional(),
  // The build's git commit, which Life.app's voice job passes; names the build in
  // server error reports.
  BUILD_SHA: z.string().optional(),
  // A reader's tokens (docs/voice-source.md), minted by `bun run mint-token read|corrections`:
  // `read` opens the contract's reads, `corrections` those and the owner's corrections.
  CORRECTIONS_TOKEN_HASH: Hex64.optional(),
  // The archive's SQLite file (@voice/db), created and migrated at boot.
  DATABASE_PATH: z.string().min(1),
  // SHA-256 of the host-only proxy token for DEVICE routes.
  DEVICE_TOKEN_HASH: Hex64,
  // Optional path to ffmpeg for nightly tiered audio transcoding (falls back to PATH / Homebrew).
  FFMPEG_BINARY: z.string().min(1).optional(),
  // The local speech helper stays available for transcription when recognition is off.
  IDENTITY_RECOGNITION: z.enum(["on", "off"]).optional(),
  IDENTITY_SECRET: z.string().min(16).optional(),
  // Off when the speech helper only recognizes voices: local transcription then waits for one that hears words.
  IDENTITY_TRANSCRIPTION: z.enum(["on", "off"]).optional(),
  IDENTITY_URL: z.url().optional(),
  // Explicit cloud speech grant passed by the host beside OPENROUTER_API_KEY; acts as a hard ceiling
  // that must match the DB transcriber switch (`hybrid` or `mai`). Absent or mismatched: no cloud sends.
  LIFE_CLOUD_SPEECH_SCOPE: z.enum(["hybrid", "mai"]).optional(),
  // Loopback-only phone checks and activity delivery receipts. Never send their bearer to a remote host.
  LIFE_PAIRED_CHECK_TOKEN: z.string().min(16).optional(),
  LIFE_PAIRED_CHECK_URL: z
    .url()
    .refine((value) => /^http:\/\/127\.0\.0\.1:\d+\/?$/.test(value))
    .optional(),
  // Life's own token (minted by `host/voice.ts`, or `bun run mint-token life`): opens only the
  // reads and writes Life needs (`LIFE` in app.ts), never phone upload/backup/heartbeat routes.
  LIFE_TOKEN_HASH: Hex64.optional(),
  // The address the server listens on; every interface without it. The Mac host sets 127.0.0.1,
  // so only Life's origin (`/voice/…`) reaches it.
  LISTEN_HOST: z.string().min(1).optional(),
  // The voice map, its clips and naming answers only.
  MAP_TOKEN_HASH: Hex64.optional(),
  // Optional when local speech handles all languages; required for explicit `hybrid` or `mai` cloud transcription.
  OPENROUTER_API_KEY: z.string().min(1).optional(),
  PORT: z.coerce.number().int().default(3000),
  PUBLIC_BASE_URL: z.url(),
  // His choice of what is kept of recordings as Life last had it: taken before any upload, unless the archive's is newer.
  LIFE_RECORDING_CHOICE: z
    .string()
    .transform((text): unknown => JSON.parse(text))
    .pipe(
      z.object({
        at: z.iso.datetime().transform((at) => new Date(at)),
        audio: z.enum(keptAudioChoices),
        revision: z.number().int().positive(),
        voices: z.enum(keptVoicesChoices),
      })
    )
    .optional(),
  // Where an install without the app's own APNs key posts its pushes (apns.ts pushRelayPusher): the relay holds
  // that key and always sends to APNs production, so a development build's pushes need the key on this install.
  READ_TOKEN_HASH: Hex64.optional(),
  RESEND_API_KEY: z.string().min(1).optional(),
  // The daily restic backup (restic.ts), all three or none: the restic executable, the repository
  // (a path or URL) and its password. The Mac host sets them.
  RESTIC_BINARY: z.string().min(1).optional(),
  RESTIC_PASSWORD: z.string().min(1).optional(),
  RESTIC_REPOSITORY: z.string().min(1).optional(),
  // Optional path and threshold for the owner's private wake-word ONNX model served to the phone.
  WAKE_MODEL_PATH: z.string().min(1).optional(),
  WAKE_MODEL_THRESHOLD: z.coerce.number().min(0).max(1).optional(),
});

const WAKE_CLIP_GRANT_ENV = "LIFE_WAKE_CLIP_GRANTED";

export type Config = z.infer<typeof Env> & {
  mai: MaiTransport;
  pushRelayUrl: string;
  wakeClipGranted?: boolean;
};

export const loadConfig = (env: Record<string, string | undefined>): Config => {
  const wakeClipGrant = env[WAKE_CLIP_GRANT_ENV];
  if (wakeClipGrant !== undefined && wakeClipGrant !== "1") {
    throw new Error(`${WAKE_CLIP_GRANT_ENV} must be "1" when set`);
  }
  return {
    ...Env.parse(env),
    mai: { baseUrl: "https://openrouter.ai/api/v1", slots: 10 },
    pushRelayUrl: "https://life-push.fly.dev/push",
    wakeClipGranted: wakeClipGrant === "1",
  };
};
