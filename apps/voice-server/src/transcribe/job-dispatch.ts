// Per-job transcription dispatch: claiming due jobs, reading audio, sending whole to MAI
// (only on explicit `mai` mode), or hearing through the local speech service with routed MAI
// turns in `hybrid` mode.

import { clock } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";
import type {
  ParsedTranscript,
  transcriptionJobs as jobs,
} from "@voice/db/schema";
import type { SQLiteUpdateSetSource } from "drizzle-orm/sqlite-core";

import type { AudioStore, Job, WakeMark } from "../store/index";
import {
  claimDueJobs,
  claimForSpeech,
  coversWake,
  heldBack,
  inTransaction,
  isInHolding,
  logChange,
  onSend,
  record,
  touchesQuiet,
  withdrawJob,
} from "../store/index";
import type { MaiUse, TranscriptionConfig } from "./config";
import {
  effectiveTranscriber,
  maiDisallowed,
  wakeClipDisallowed,
} from "./config";
import { hearRouted, WAKE_CLIP_TIMEOUT_MS } from "./hear-routed";
import type { OnCompleted } from "./job-results";
import { answered, complete, SPEECH_CUT_OFF_MS } from "./job-results";
import {
  back,
  fail,
  onSpeechError,
  retryMsOf,
  WAKE_RETRY_MS,
} from "./job-sends";
import { submit } from "./mai";
import type { Priority, maiSlots } from "./mai-slots";
import { parseTranscript } from "./provider-transcript";
import type { Route } from "./route-turns";
import { routeIn, transcriptOf } from "./route-turns";
import { transcribeBlock } from "./speech-service";
import { wakeClipOf } from "./transcript";

// A block heard at the speech service stops waiting for a MAI slot this long before its cut-off, so reconcile
// never takes a live wait for a send cut off.
const SLOT_WAIT_MARGIN_MS = 60 * 1000;

const RETRY_POKE_MARGIN_MS = 50;

// A wake the phone marked, held in memory until its ask listens no more and its job is done.
export interface HeldWake extends WakeMark {
  // The phone's ask it opened or joined, and when that ask's first wake began: the ask listens from there.
  ask?: string;
  askStart: number;
  // Its job, once completed. Kept for his speech going on after it: his continuation's block closes at his next speech end.
  jobId?: string;
}

// Who transcribes the next blocks: MAI whole ONLY on explicit `mai` mode; otherwise the local
// speech service (which never falls back to whole cloud when missing or failing).
export const transcriberNow = (config: TranscriptionConfig) =>
  effectiveTranscriber(config) === "mai"
    ? ("mai" as const)
    : ("speech" as const);

export type Slots = ReturnType<typeof maiSlots>;

// Every paid send (the server's, voice notes' and dictation's): `slots.send` checks authorization
// again once it holds its slot, immediately before the caller's own claim (`claimSend`) and POST.
export const paidSendOf =
  (config: TranscriptionConfig, slots: Slots) =>
  async <T>(
    key: string,
    until: {
      priority: Priority;
      required?: MaiUse | MaiUse[];
      signal?: AbortSignal;
      waitMs: number;
    },
    claimSend: () => string | null,
    post: () => Promise<T>
  ) =>
    await slots.send(
      key,
      until,
      () => maiDisallowed(config, until.required) ?? claimSend(),
      post
    );

// What each step of the worker works with.
export interface Worker {
  audio: AudioStore;
  completed: OnCompleted;
  config: TranscriptionConfig;
  // A block heard locally, before its MAI send (a wake's, or any hybrid block with routed turns): the transcript
  // its local words alone draw, so speaker embedding overlaps the MAI network wait.
  wakeHeard: (job: Job, predicted: ParsedTranscript, isWake: boolean) => void;
  db: Db;
  // The marked wakes whose job has not completed, oldest first.
  marks: () => HeldWake[];
  // A job goes to transcription: when it holds the marked wake, the phone's ask moves on to transcribing.
  sending: (job: Job) => void;
  paidSend: ReturnType<typeof paidSendOf>;
  // Runs the worker again in `ms`, for a requeue due before the next poke would come.
  pokeIn: (ms: number) => void;
  slots: Slots;
}

// The marked wake a job holds: the first, when he said it again in one request.
export const wakeOf = (w: Worker, job: Job) =>
  w.marks().find((mark) => coversWake(job, mark));

// How long a job may wait for its slot: a block heard at the speech service, what is left of its
// time since its claim (reconcile never takes a live wait for a send cut off); a queued job picked
// for MAI, none (it was picked for a free slot, and is picked again once one frees).
const slotWaitOf = (job: Job) =>
  job.requestSentAt
    ? Math.max(
        0,
        job.requestSentAt.getTime() +
          SPEECH_CUT_OFF_MS -
          SLOT_WAIT_MARGIN_MS -
          clock().getTime()
      )
    : 0;

// A job's send to MAI leaves now, holding its slot: still the job that was read and nothing
// holding it back (`heldBack`, read again after the wait), its row records the POST (`requestSentAt`, which reconcile's clocks run from), with
// `set`. The send to use from here, or why not.
function dispatch(
  w: Worker,
  job: Job,
  set: SQLiteUpdateSetSource<typeof jobs>
) {
  const held = heldBack(w.db, job);
  if (held) {
    return held;
  }
  const sent = {
    ...job,
    lastAttemptAt: clock(),
    requestSentAt: clock(),
    state: "submitted" as const,
  };
  return onSend(w.db, job, {
    ...set,
    lastAttemptAt: sent.lastAttemptAt,
    requestSentAt: sent.requestSentAt,
    state: "submitted",
  })
    ? sent
    : "it moved on";
}

// Queued jobs due to go, as many as there is room for, oldest first. The speech service takes one block at a time
// and no MAI slot: it is claimed here, `requestSentAt` its claim, so a send cut off by a restart is known
// (reconcile). One for whole MAI stays queued until its audio is read and it holds its slot (`toMai`). Each is still
// queued and has no quiet range touching it: the cutter checks the same before a job
// exists, on purpose: there a late range withdraws one fragment; here it withdraws the whole job, which a range
// coming after its block closed (the phone's playback) still needs. `wakeOnly`: the wake's own slot takes nothing else.
export function claim(
  w: Worker,
  inFlightIds: ReadonlySet<string>,
  room: number,
  wakeOnly = false
) {
  const at = clock();
  const transcriber = transcriberNow(w.config);
  if (room <= 0) {
    return { picked: [], quiet: [], transcriber };
  }
  return inTransaction(w.db, (tx) => {
    const due = claimDueJobs(tx, at, room + inFlightIds.size, w.marks())
      .filter(
        (job) =>
          !inFlightIds.has(job.id) &&
          (!wakeOnly || wakeOf(w, job) !== undefined)
      )
      .slice(0, room);
    const quiet = due
      .filter((job) => !!job.map && touchesQuiet(tx, job.map, job.sourceId))
      .map((job) => job.id);
    const go = due.filter((j) => !quiet.includes(j.id));
    if (transcriber === "mai" || go.length === 0) {
      return { picked: go, quiet, transcriber };
    }
    const claimed = claimForSpeech(tx, at, go, transcriber);
    logChange(
      tx,
      "job",
      claimed.map((j) => j.id)
    );
    return { picked: claimed, quiet, transcriber };
  });
}

export async function send(
  w: Worker,
  job: Job,
  transcriber: "mai" | "speech",
  onAudioRead?: () => void,
  isWake = false,
  onSpeechDone?: () => void
) {
  let bytes: Uint8Array | null;
  try {
    bytes = job.objectKey === null ? null : await w.audio.get(job.objectKey);
  } catch (error) {
    onAudioRead?.();
    back(w.db, job, `the audio store is unreachable: ${String(error)}`);
    return;
  }
  if (!bytes) {
    onAudioRead?.();
    // Audio of the holding store is in no backup: after a restore whoever still has the pages sends them again.
    if (isInHolding(job.objectKey)) {
      back(w.db, job, "its audio is not in the holding store");
      await withdrawJob(w.db, w.audio, job.id);
      return;
    }
    fail(w.db, job, "its audio is not in the audio store");
    return;
  }
  // Checked again once read: a quiet range that came meanwhile keeps it from the speech service
  // too, and a switched transcriber sends it the new way (a queued job is left for the next claim).
  const why =
    heldBack(w.db, job) ??
    (transcriberNow(w.config) === transcriber
      ? null
      : "the transcriber changed");
  if (why) {
    onAudioRead?.();
    if (job.state === "submitted") {
      back(w.db, job, why);
    }
    return;
  }
  if (transcriber === "speech") {
    onAudioRead?.();
    await hear(w, job, bytes, isWake, onSpeechDone);
    return;
  }
  await toMai(w, job, bytes, onAudioRead);
}

// A block to MAI whole, through the one paid path, only when `mai` mode is explicitly authorized.
async function toMai(
  w: Worker,
  job: Job,
  bytes: Uint8Array,
  onEntered?: () => void
) {
  let sent = job;
  const sending = w.paidSend(
    job.id,
    {
      priority: "ordinary",
      required: "mai",
      waitMs: slotWaitOf(job),
    },
    () => {
      const left = dispatch(w, job, {
        maybeBilled: true,
        transcriber: "mai",
      });
      if (typeof left === "string") {
        return left;
      }
      sent = { ...left, maybeBilled: true, transcriber: "mai" };
      return null;
    },
    () => submitWhole(w, sent, bytes)
  );
  // Once `paidSend` started synchronously, its slot or waiter is registered in `maiSlots`.
  onEntered?.();
  const outcome = await sending;
  if ("unsent" in outcome && job.state === "submitted") {
    const error = `not sent to MAI: ${outcome.unsent}`;
    back(w.db, job, error, error, wakeRetryOf(w, job));
  }
}

async function submitWhole(w: Worker, job: Job, bytes: Uint8Array) {
  const started = performance.now();
  const outcome = await submit(w.config, job, new Blob([bytes.slice()]), () =>
    heldBack(w.db, job)
  );
  record(w.db, `mai.${outcome.kind}`, {
    job: job.id,
    ms: Math.round(performance.now() - started),
    ...("error" in outcome ? { ok: false } : {}),
  });
  answered(w.db, job, outcome, w.completed);
  return outcome;
}

// When a job holding the wake goes again (`retryMsOf`; `hear` passes its launch's `isWake`). Its quick
// retry wakes the worker then, just after it is due, never left to the next poke (up to the 5-minute tick).
const wakeRetryOf = (
  w: Worker,
  job: Job,
  isWake = wakeOf(w, job) !== undefined
) => {
  const retryMs = retryMsOf(job, isWake);
  if (retryMs === WAKE_RETRY_MS) {
    w.pokeIn(retryMs + RETRY_POKE_MARGIN_MS);
  }
  return retryMs;
};

// A block through the speech service: its words, and MAI's only for identified nonlocal turns >= 1 s
// in `hybrid` mode, cut from the block's own audio and sent once synchronously. Never promotes to
// whole cloud and never falls back to cloud when the speech service fails.
async function hear(
  w: Worker,
  job: Job,
  bytes: Uint8Array,
  isWake: boolean,
  onSpeechDone?: () => void
) {
  const { config, db } = w;
  const started = performance.now();
  const mode = effectiveTranscriber(config);
  // The block covering his greeting (`isWake`, fixed at launch) is his ask: it goes at the service's interactive
  // priority, ahead of background blocks (which yield between steps) and behind dictation (which it yields to).
  // In local mode VoxLingua107 isn't needed for routing, so skip it to save CPU and RAM.
  const said = await transcribeBlock(
    config,
    bytes,
    undefined,
    isWake ? "interactive" : "ordinary",
    { languages: mode !== "local" }
  );
  // Local speech is done: release the speech slot before waiting on MAI so the next queued block can start locally.
  onSpeechDone?.();
  if ("error" in said) {
    const outcome = onSpeechError(db, job, said, wakeRetryOf(w, job, isWake));
    if (outcome === "failed") {
      record(db, "speech.local_failed", { error: said.error, job: job.id });
    }
    return;
  }
  const route: Route = routeIn(effectiveTranscriber(config), said.heard);
  record(db, "speech.heard", {
    job: job.id,
    ms: Math.round(performance.now() - started),
    route: route.kind,
    routed: route.kind === "turns" ? route.routed.length : null,
  });
  if (route.kind === "whole") {
    // Transcriber switched to `mai` while local speech ran: requeue so a fresh claim handles it.
    back(db, job, "the transcriber changed");
    return;
  }
  // Voices need only turns, which the local words already draw: start embedding beside MAI (for wakes and any
  // hybrid block sending turns to MAI) instead of waiting for the cloud round-trip to finish.
  if (isWake || route.routed.length > 0) {
    w.wakeHeard(
      job,
      parseTranscript(transcriptOf(said.heard, [], null)).transcript,
      isWake
    );
  }
  // The marked job's wake clip goes with them only on his Hey Life choice `mai`, granted (`wakeClipDisallowed`).
  const held = wakeOf(w, job);
  const range =
    held && wakeClipDisallowed(config) === null ? wakeClipOf(job, held) : null;
  const clip = range
    ? { ...range, language: null, scores: null, speaker: "wake" }
    : undefined;
  const required: MaiUse[] = [
    ...(route.routed.length > 0 ? (["hybrid"] as const) : []),
    ...(clip ? (["wake"] as const) : []),
  ];
  let sent = job;
  const routed = await hearRouted(
    { config, db },
    bytes,
    said.heard,
    route.routed,
    {
      clip,
      heldBack: () => heldBack(db, job),
      keyterms: job.settings.keyterms,
      ref: { job: job.id },
      // A send that may be billed leaves, only while it is still this send: from here it is never
      // sent again (`settle`).
      send: (post) =>
        w.paidSend(
          job.id,
          // A wake clip is his ask: it waits ahead like dictation, and alone no longer than its own send.
          {
            priority: clip ? "interactive" : "ordinary",
            required,
            waitMs:
              clip && route.routed.length === 0
                ? Math.min(slotWaitOf(job), WAKE_CLIP_TIMEOUT_MS)
                : slotWaitOf(job),
          },
          () => {
            const left = dispatch(w, job, {
              maybeBilled: true,
              transcriber: "speech-mai",
            });
            if (typeof left === "string") {
              return left;
            }
            sent = { ...left, maybeBilled: true, transcriber: "speech-mai" };
            return null;
          },
          post
        ),
      settle: (outcome) => {
        if (outcome.kind === "later") {
          onSend(db, sent, { maybeBilled: false, transcriber: "speech" });
          back(
            db,
            sent,
            outcome.error,
            outcome.error,
            wakeRetryOf(w, sent, isWake)
          );
          return;
        }
        complete(db, { jobId: job.id }, outcome.transcript, w.completed, {
          billableSeconds: outcome.billableSeconds,
          error: outcome.error,
          maybeBilled: outcome.maybeBilled,
        });
      },
    }
  );
  if (routed.kind === "unsent") {
    const error = `not sent to MAI: ${routed.error}`;
    back(db, job, error, error, wakeRetryOf(w, job, isWake));
  }
}
