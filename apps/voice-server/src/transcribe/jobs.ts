// The transcription jobs: one worker that sends them to the local speech service (with MAI for
// identified nonlocal turns in `hybrid` mode), or whole to MAI only on explicit `mai` mode (after
// the cutter made them). A job's audio is in the audio store (audio-store.ts) before the job
// exists, and every send reads it from there, so a retry never needs the phone. MAI runs
// synchronously through OpenRouter on Azure with zero data retention requested. What comes back
// (the send's answer, reconcile) is job-results.ts's.

import { clock } from "@life/server/src/core/clock";
import { WAKE_TOLERANCE_MS } from "@life/server/src/core/quiet";
import type { Db } from "@voice/db";
import type {
  ParsedTranscript,
  transcriptionJobs as jobs,
} from "@voice/db/schema";
import type { SQLiteUpdateSetSource } from "drizzle-orm/sqlite-core";

import { cut } from "../cut/index";
import { singleFlight } from "../shared/index";
import type {
  AudioStore,
  Job,
  SubmittedPosition,
  WakeMark,
} from "../store/index";
import {
  atMai,
  claimDueJobs,
  claimForSpeech,
  coversWake,
  HEY_LIFE_LONGEST_LISTENING_MS,
  heldBack,
  inTransaction,
  logChange,
  onSend,
  record,
  recordJobWake,
  releaseCreditWaits,
  reportError,
  settlePendingPresses,
  switches,
  touchesQuiet,
  isInHolding,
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
import {
  answered,
  complete,
  reconcile,
  SPEECH_CUT_OFF_MS,
} from "./job-results";
import {
  back,
  fail,
  onSpeechError,
  retryMsOf,
  WAKE_RETRY_MS,
} from "./job-sends";
import { submit } from "./mai";
import { priceAdmission } from "./mai-pricing";
import type { Priority } from "./mai-slots";
import { maiSlots } from "./mai-slots";
import { parseTranscript } from "./provider-transcript";
import type { Route } from "./route-turns";
import { routeIn, transcriptOf } from "./route-turns";
import { isSpeechServiceTranscribing, transcribeBlock } from "./speech-service";
import { wakeClipOf } from "./transcript";

// A block heard at the speech service stops waiting for a MAI slot this long before its cut-off, so reconcile
// never takes a live wait for a send cut off.
const SLOT_WAIT_MARGIN_MS = 60 * 1000;

// The most wakes held at once, the newest kept: as many as the phone keeps asks (`HeyLifeAsks.kept`).
const WAKES_KEPT = 8;

// A wake the phone marked, held in memory until its ask listens no more and its job is done.
interface HeldWake extends WakeMark {
  // The phone's ask it opened or joined, and when that ask's first wake began: the ask listens from there.
  ask?: string;
  askStart: number;
  // Its job, once completed. Kept for his speech going on after it: his continuation's block closes at his next speech end.
  jobId?: string;
}

// Who transcribes the next blocks: MAI whole ONLY on explicit `mai` mode; otherwise the local
// speech service (which never falls back to whole cloud when missing or failing).
const transcriberNow = (config: TranscriptionConfig) =>
  effectiveTranscriber(config) === "mai"
    ? ("mai" as const)
    : ("speech" as const);

type Slots = ReturnType<typeof maiSlots>;

// Every paid send (the server's, voice notes' and dictation's): `slots.send` checks authorization
// again once it holds its slot, immediately before the caller's own claim (`claimSend`) and POST.
const paidSendOf =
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
interface Worker {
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
const wakeOf = (w: Worker, job: Job) =>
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
function claim(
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

async function send(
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
const RETRY_POKE_MARGIN_MS = 50;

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

// Drains eligible jobs without waiting for a slower sibling to finish before reusing a freed slot.
// A wake's cut (`cutRequested`) wakes it too, so a marked block never waits behind a long send.
async function drainPool(
  w: Worker,
  sendable: () => boolean,
  pendingCut: () => Promise<void> | undefined,
  cutRequested: () => Promise<void>
) {
  const inFlight = new Set<Promise<void>>();
  const inFlightIds = new Set<string>();
  const pendingMaiAudio = new Set<string>();
  let speechInFlight = 0;
  // The speech service takes one block at a time, plus one more for the block covering a greeting (`hear`'s
  // interactive priority): the same loaded models, so no second copy of them. Released as soon as local speech
  // answers so a hybrid job waiting on MAI doesn't block the next local transcription.
  let wakeInFlight = false;
  let slotReleased = false;
  let onSlotReleased = () => undefined as void;
  const slotFreed = () =>
    slotReleased
      ? Promise.resolve()
      : new Promise<void>((resolve) => {
          onSlotReleased = resolve;
        });

  const track = (task: Promise<void>) => {
    const tracked = task.finally(() => {
      inFlight.delete(tracked);
    });
    inFlight.add(tracked);
  };
  const roomFor = (transcriber: "mai" | "speech") => {
    if (transcriber === "speech") {
      if (speechInFlight === 0) {
        return { room: 1, wakeOnly: false };
      }
      const wakeRoom =
        speechInFlight === 1 && !wakeInFlight && w.marks().length > 0;
      return { room: wakeRoom ? 1 : 0, wakeOnly: true };
    }
    return {
      room: Math.max(0, w.slots.room() - pendingMaiAudio.size),
      wakeOnly: false,
    };
  };
  const launchWithdraw = (id: string) => {
    inFlightIds.add(id);
    track(
      withdrawJob(w.db, w.audio, id)
        .then(() => undefined)
        .finally(() => {
          inFlightIds.delete(id);
        })
    );
  };
  const launchJob = (job: Job, transcriber: "mai" | "speech") => {
    inFlightIds.add(job.id);
    w.sending(job);
    const isWake = transcriber === "speech" && wakeOf(w, job) !== undefined;
    let releasedSpeech = false;
    const releaseSpeech = () => {
      if (releasedSpeech || transcriber !== "speech") {
        return;
      }
      releasedSpeech = true;
      speechInFlight -= 1;
      if (isWake) {
        wakeInFlight = false;
      }
      slotReleased = true;
      onSlotReleased();
    };
    if (transcriber === "speech") {
      speechInFlight += 1;
      wakeInFlight ||= isWake;
    } else {
      pendingMaiAudio.add(job.id);
    }
    track(
      send(
        w,
        job,
        transcriber,
        () => {
          pendingMaiAudio.delete(job.id);
        },
        isWake,
        releaseSpeech
      )
        .catch((error: unknown) => reportError(w.db, "send", error))
        .finally(() => {
          inFlightIds.delete(job.id);
          pendingMaiAudio.delete(job.id);
          releaseSpeech();
        })
    );
  };
  while (sendable() || inFlight.size > 0) {
    slotReleased = false;
    // A greeting or its proof may have arrived while the last slot was occupied.
    const pending = pendingCut();
    if (pending) {
      await pending;
    }
    if (sendable()) {
      const transcriber = transcriberNow(w.config);
      const { room, wakeOnly } = roomFor(transcriber);
      const { picked, quiet } = claim(w, inFlightIds, room, wakeOnly);
      for (const id of quiet) {
        launchWithdraw(id);
      }
      for (const job of picked) {
        launchJob(job, transcriber);
      }
    }
    if (inFlight.size === 0) {
      break;
    }
    await Promise.race([...inFlight, cutRequested(), slotFreed()]);
  }
}

// The one sender. `work()` first closes the due blocks (cutter.ts `cut`), releases any legacy
// unsent credit-wait rows only under authorized cloud operation, then sends queued jobs whose next
// attempt is due, oldest first, each read from the audio store: to MAI while it has a slot
// (mai-slots.ts, shared with every other MAI send), or to the speech service one at a time (and the
// block covering a greeting beside it, `drainPool`). A
// stored fragment, the phone's timeline, a freed MAI slot, the switch
// turned back on, the 5-minute tick and the time the next block may close start it (`poke`); a call
// while it runs makes it go round once more. Nothing is sent while transcription is switched off.
// ponytail: one in-process worker per db (a test stops the last, `stop`): a claim is one synchronous transaction.
export function jobWorker(
  db: Db,
  config: TranscriptionConfig,
  audio: AudioStore,
  now = () => clock().getTime()
) {
  const reconcileCursor: {
    after: SubmittedPosition | null;
  } = { after: null };
  let wake: ReturnType<typeof setTimeout> | undefined;
  // A wake job's quick retries (`pokeIn`), cleared at `stop`.
  const retries = new Set<ReturnType<typeof setTimeout>>();
  // Oldest first. Losing these hints on restart leaves the normal transcript path.
  let held: HeldWake[] = [];
  // Set once by services.ts, like `onCompleted`: the Hey Life Live Activity's transcribing push.
  let onWakeSending: (mark: WakeMark) => void = () => undefined;
  // Set once by services.ts: a job's local words, before MAI hears it (its voices start now).
  let onWakeHeard: (
    job: Job,
    predicted: ParsedTranscript,
    isWake: boolean
  ) => void = () => undefined;
  // Set once by services.ts; nothing follows in tests that build a worker alone.
  let onCompleted: (job: Job, isWake: boolean) => Promise<void> = () =>
    Promise.resolve();
  // Set once by services.ts: what else a stored fragment or the phone's timeline may let go on.
  let onPoked: () => void = () => undefined;
  // A slot that frees (a send's end, a settled job, dictation done) sends what is queued.
  const slots = maiSlots(
    config.mai.slots,
    () => atMai(db),
    () => poke()
  );
  const w: Worker = {
    audio,
    completed: (job) => {
      const wake = wakeOf(w, job);
      if (wake) {
        held = held.map((m) =>
          coversWake(job, m) ? { ...m, jobId: job.id } : m
        );
        // One block may hold two wakes of his ask: a request closed after either is closed.
        const { closed, speechEnd } =
          held.find((m) => m.jobId === job.id && m.closed === true) ?? wake;
        const { end, start } = wake;
        recordJobWake(db, job.id, { closed, end, speechEnd, start });
        // A future MAI send of the wake clip routes exactly this range (route-turns.ts `maiRanges`),
        // nothing else of the block. `start` is also the block's seconds left out before the greeting.
        const clip = wakeClipOf(job, wake);
        if (clip) {
          record(db, "wake.clip", { job: job.id, ...clip });
        }
      }
      return onCompleted(job, wake !== undefined);
    },
    config,
    db,
    wakeHeard: (job, predicted, isWake) => onWakeHeard(job, predicted, isWake),
    marks: () =>
      switches().heyLife ? held.filter((m) => m.jobId === undefined) : [],
    paidSend: paidSendOf(config, slots),
    sending: (job) => {
      for (const mark of w.marks().filter((m) => coversWake(job, m))) {
        onWakeSending(mark);
      }
    },
    pokeIn: (ms) => {
      const at = setTimeout(() => {
        retries.delete(at);
        poke();
      }, ms);
      at.unref();
      retries.add(at);
    },
    slots,
  };

  let stopped = false;
  const sendable = () => {
    if (stopped || !switches().transcription) {
      return false;
    }
    return transcriberNow(config) === "mai"
      ? maiDisallowed(config, "mai") === null
      : isSpeechServiceTranscribing(config);
  };

  // Release legacy unsent credit-wait jobs only when cloud operation is explicitly authorized.
  function releaseAuthorizedCreditWaits() {
    if (stopped || maiDisallowed(config) !== null) {
      return;
    }
    const released = releaseCreditWaits(db);
    if (released.length > 0) {
      logChange(
        db,
        "job",
        released.map((j) => j.id)
      );
    }
  }

  // The blocks that are due close first, and the worker wakes when the next may; a failure there
  // (the audio store down) is logged and never holds back a send.
  let needsCut = false;
  // Resolves the drain's wait when a wake asks for a cut; already resolved if one is asked.
  let onCutRequest = () => undefined as void;
  const cutRequested = () =>
    needsCut
      ? Promise.resolve()
      : new Promise<void>((resolve) => {
          onCutRequest = resolve;
        });
  /** The wakes a block closes at. */
  const wakesToCut = () => (switches().heyLife ? held : []);
  async function closeDue() {
    needsCut = false;
    try {
      const at = stopped
        ? null
        : await cut(db, audio, now(), priceAdmission, wakesToCut());
      clearTimeout(wake);
      if (at !== null) {
        wake = setTimeout(poke, at - now());
        wake.unref();
      }
    } catch (error) {
      reportError(db, "cutter", error);
    }
  }

  const work = singleFlight(async () => {
    await closeDue();
    releaseAuthorizedCreditWaits();
    await drainPool(
      w,
      sendable,
      () => (needsCut ? closeDue() : undefined),
      cutRequested
    );
    settlePendingPresses(db, new Date(now()));
  });
  // `work` for a caller that doesn't wait; a failure is logged.
  const poke = () => {
    onPoked();
    if (held.length > 0) {
      needsCut = true;
      onCutRequest();
    }
    work().catch((error: unknown) => reportError(db, "job worker", error));
  };

  return {
    wakesToCut,
    // A wake of ask `ask` (the phone's, when it names one). Posted again, it replaces itself.
    markWake({ ask, ...next }: WakeMark & { ask?: string }) {
      if (!switches().heyLife || stopped) {
        return false;
      }
      const askStart =
        held.find((m) => ask !== undefined && m.ask === ask)?.askStart ??
        next.start;
      held = [
        ...held.filter(
          (m) =>
            !(
              m.sourceId === next.sourceId &&
              Math.abs(m.start - next.start) <= WAKE_TOLERANCE_MS
            ) &&
            !(
              m.jobId !== undefined &&
              now() - m.askStart > HEY_LIFE_LONGEST_LISTENING_MS
            )
        ),
        { ...next, ask, askStart },
      ].slice(-WAKES_KEPT);
      return true;
    },
    // His speech after a held wake (the nearest to `start`, within the wake's own tolerance), its job done or not (he
    // spoke on: a continuation), ended at `at`, within the longest its ask listens: the cut closes there. `closed` ends
    // his request for good: no later end reopens it. A done job's wake says so too, for the feed.
    markSpeechEnd(
      sourceId: string,
      start: number,
      at: number,
      { closed = false }: { closed?: boolean } = {}
    ) {
      if (!switches().heyLife || stopped) {
        return false;
      }
      const [wake] = held
        .filter(
          (m) =>
            m.sourceId === sourceId &&
            Math.abs(m.start - start) <= WAKE_TOLERANCE_MS &&
            at >= m.start &&
            at - m.askStart <= HEY_LIFE_LONGEST_LISTENING_MS
        )
        .toSorted(
          (a, b) => Math.abs(a.start - start) - Math.abs(b.start - start)
        );
      if (!wake || (wake.closed === true && !closed)) {
        return false;
      }
      const ended = { ...wake, closed, speechEnd: at };
      held = held.map((m) => (m === wake ? ended : m));
      if (wake.jobId !== undefined) {
        recordJobWake(db, wake.jobId, { closed, speechEnd: at });
      }
      return true;
    },
    // What follows a job holding the marked wake going to transcription (services.ts).
    onWakeSending(then: typeof onWakeSending) {
      onWakeSending = then;
    },
    // What follows the wake job's local words, before its MAI send (services.ts).
    onWakeHeard(then: typeof onWakeHeard) {
      onWakeHeard = then;
    },
    // What goes on beside the jobs when they do (services.ts).
    onPoked(then: typeof onPoked) {
      onPoked = then;
    },
    // What follows every stored transcript (services.ts).
    onCompleted(then: typeof onCompleted) {
      onCompleted = then;
    },
    // A paid send outside the jobs (a chat voice note's, routes/voice-notes.ts; dictation's).
    paidSend: w.paidSend,
    poke,
    stop() {
      stopped = true;
      return work.idle().then(() => {
        clearTimeout(wake);
        for (const at of retries) {
          clearTimeout(at);
        }
      });
    },
    // Every 5 minutes: what reconcile settles, then whatever can go.
    tick: async () => {
      const result = reconcile(db, slots.wake, reconcileCursor);
      await work();
      return result;
    },
    work,
  };
}

export type JobWorker = ReturnType<typeof jobWorker>;
