// The transcription jobs: one worker that sends them to the local speech service (with MAI for
// identified nonlocal turns in `hybrid` mode), or whole to MAI only on explicit `mai` mode (after
// the cutter made them). A job's audio is in the audio store (audio-store.ts) before the job
// exists, and every send reads it from there, so a retry never needs the phone. MAI runs
// synchronously through OpenRouter on Azure with zero data retention requested. What comes back
// (the send's answer, reconcile) is job-results.ts's.

import { clock } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";
import type {
  ParsedTranscript,
  transcriptionJobs as jobs,
} from "@voice/db/schema";
import type { SQLiteUpdateSetSource } from "drizzle-orm/sqlite-core";

import { cut } from "../cut/index";
import type { MacSocket } from "../mac/index";
import { macSocket } from "../mac/index";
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
  withdrawJob,
} from "../store/index";
import type { TranscriptionConfig } from "./config";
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
import { parseTranscript, submit } from "./mai";
import { priceAdmission } from "./mai-pricing";
import type { Priority } from "./mai-slots";
import { maiSlots } from "./mai-slots";
import type { Route } from "./route-turns";
import { routeIn, transcriptOf } from "./route-turns";
import type { MaiUse } from "./speech-service";
import {
  effectiveTranscriber,
  maiDisallowed,
  remoteDictationDisallowed,
  speechServiceSet,
  transcribeBlock,
  wakeClipDisallowed,
} from "./speech-service";
import { wakeClipOf } from "./transcript";

// A block heard at the speech service stops waiting for a MAI slot this long before its cut-off, so reconcile
// never takes a live wait for a send cut off.
const SLOT_WAIT_MARGIN_MS = 60 * 1000;

// How far a speech end's wake `start` may sit from the held mark's: the phone posts the same instant, to the millisecond.
const WAKE_MATCH_MS = 500;
// The longest one ask listens past its wake's end (the phone's `HeyLifeState.longestListening`): no speech end after.
const ASK_LISTENS_MS = 120_000;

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

const paidComposerSendOf =
  (config: TranscriptionConfig, slots: Slots) =>
  async <T>(
    key: string,
    until: {
      signal?: AbortSignal;
      waitMs: number;
    },
    post: () => Promise<T>
  ): Promise<T | { unsent: string }> =>
    await slots.send(
      key,
      { ...until, priority: "interactive" },
      () => remoteDictationDisallowed(config),
      post
    );

// What each step of the worker works with.
interface Worker {
  audio: AudioStore;
  completed: OnCompleted;
  config: TranscriptionConfig;
  // The block covering the wake heard locally, before its MAI send: the transcript its local words alone draw.
  wakeHeard: (job: Job, predicted: ParsedTranscript) => void;
  db: Db;
  mark: () => WakeMark | undefined;
  // A job goes to transcription: when it holds the marked wake, the phone's ask moves on to transcribing.
  sending: (job: Job) => void;
  paidComposerSend: ReturnType<typeof paidComposerSendOf>;
  paidSend: ReturnType<typeof paidSendOf>;
  // Runs the worker again in `ms`, for a requeue due before the next poke would come.
  pokeIn: (ms: number) => void;
  slots: Slots;
  // Its vouched mark: the live socket's view first, else the stored row.
  vouched: () => Date;
}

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
  const held = heldBack(w.db, job, w.vouched);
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
// queued, ends where the Mac vouches and has no quiet range touching it: the cutter checks the same before a job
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
    const due = claimDueJobs(
      tx,
      at,
      w.vouched(),
      room + inFlightIds.size,
      w.mark()
    )
      .filter(
        (job) =>
          !inFlightIds.has(job.id) && (!wakeOnly || coversWake(job, w.mark()))
      )
      .slice(0, room);
    const quiet = due
      .filter((job) => !!job.map && touchesQuiet(tx, job.map))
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
  isWake = false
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
    fail(w.db, job, "its audio is not in the audio store");
    return;
  }
  // Checked again once read: a quiet range that came meanwhile keeps it from the speech service
  // too, and a switched transcriber sends it the new way (a queued job is left for the next claim).
  const why =
    heldBack(w.db, job, w.vouched) ??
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
    await hear(w, job, bytes, isWake);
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
    heldBack(w.db, job, w.vouched)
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
  isWake = coversWake(job, w.mark())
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
async function hear(w: Worker, job: Job, bytes: Uint8Array, isWake: boolean) {
  const { config, db } = w;
  const started = performance.now();
  // The block covering his greeting (`isWake`, fixed at launch) is his ask: it goes at the service's interactive
  // priority, ahead of background blocks (which yield between steps) and behind dictation (which it yields to).
  const said = await transcribeBlock(
    config,
    bytes,
    undefined,
    isWake ? "interactive" : "ordinary"
  );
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
  // His ask's voices need only turns, which the local words already draw: they are heard beside MAI, not after it.
  if (isWake) {
    w.wakeHeard(
      job,
      parseTranscript(transcriptOf(said.heard, [], null)).transcript
    );
  }
  // The marked job's wake clip goes with them only on his Hey Life choice `mai`, granted (`wakeClipDisallowed`).
  const held = w.mark();
  const range =
    held && coversWake(job, held) && wakeClipDisallowed(config) === null
      ? wakeClipOf(job, held)
      : null;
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
      heldBack: () => heldBack(db, job, w.vouched),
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
  // interactive priority): the same loaded models, so no second copy of them.
  let wakeInFlight = false;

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
      const wakeRoom = speechInFlight === 1 && !wakeInFlight && !!w.mark();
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
    const isWake = transcriber === "speech" && coversWake(job, w.mark());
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
        isWake
      )
        .catch((error: unknown) => reportError(w.db, "send", error))
        .finally(() => {
          inFlightIds.delete(job.id);
          pendingMaiAudio.delete(job.id);
          if (transcriber === "speech") {
            speechInFlight -= 1;
          }
          if (isWake) {
            wakeInFlight = false;
          }
        })
    );
  };
  while (sendable() || inFlight.size > 0) {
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
    await Promise.race([...inFlight, cutRequested()]);
  }
}

// The one sender. `work()` first closes the due blocks (cutter.ts `cut`), releases any legacy
// unsent credit-wait rows only under authorized cloud operation, then sends queued jobs whose next
// attempt is due, oldest first, each read from the audio store: to MAI while it has a slot
// (mai-slots.ts, shared with every other MAI send), or to the speech service one at a time (and the
// block covering a greeting beside it, `drainPool`). A
// stored fragment, the phone's timeline, a freed MAI slot, each state the Mac sends, the switch
// turned back on, the 5-minute tick and the time the next block may close start it (`poke`); a call
// while it runs makes it go round once more. Nothing is sent while transcription is switched off.
// ponytail: one in-process worker per db (a test stops the last, `stop`): a claim is one synchronous transaction.
export function jobWorker(
  db: Db,
  config: TranscriptionConfig,
  audio: AudioStore,
  // Its vouched mark: the live socket's view first, else the stored row.
  mac: Pick<MacSocket, "vouchedThrough"> = macSocket(db),
  now = () => clock().getTime()
) {
  const reconcileCursor: {
    after: SubmittedPosition | null;
  } = { after: null };
  let wake: ReturnType<typeof setTimeout> | undefined;
  // A wake job's quick retries (`pokeIn`), cleared at `stop`.
  const retries = new Set<ReturnType<typeof setTimeout>>();
  // One live Pendant. Losing this hint on restart or to a later wake leaves the normal transcript path.
  let mark: WakeMark | undefined;
  // The marked wake whose job completed, kept for his speech going on after it (`markSpeechEnd`): its continuation's
  // block closes at his next speech end too. Replaced by the next wake's.
  let heard: WakeMark | undefined;
  // Set once by services.ts, like `onCompleted`: the Hey Life Live Activity's transcribing push.
  let onWakeSending: (mark: WakeMark) => void = () => undefined;
  // Set once by services.ts: the wake job's local words, before MAI hears it (its voices start now).
  let onWakeHeard: (job: Job, predicted: ParsedTranscript) => void = () =>
    undefined;
  // Set once by services.ts; nothing follows in tests that build a worker alone.
  let onCompleted: (job: Job, isWake: boolean) => Promise<void> = () =>
    Promise.resolve();
  // A slot that frees (a send's end, a settled job, dictation done) sends what is queued.
  const slots = maiSlots(
    config.mai.slots,
    () => atMai(db),
    () => poke()
  );
  const w: Worker = {
    audio,
    completed: (job) => {
      const held = w.mark();
      const isWake = coversWake(job, held);
      if (held && isWake) {
        mark = undefined;
        heard = held;
        recordJobWake(db, job.id, { end: held.end, start: held.start });
        // A future MAI send of the wake clip routes exactly this range (route-turns.ts `maiRanges`),
        // nothing else of the block. `start` is also the block's seconds left out before the greeting.
        const clip = wakeClipOf(job, held);
        if (clip) {
          record(db, "wake.clip", { job: job.id, ...clip });
        }
      }
      return onCompleted(job, isWake);
    },
    config,
    db,
    wakeHeard: (job, predicted) => onWakeHeard(job, predicted),
    mark: () => (switches().heyLife ? mark : undefined),
    paidComposerSend: paidComposerSendOf(config, slots),
    paidSend: paidSendOf(config, slots),
    sending: (job) => {
      const held = w.mark();
      if (held && coversWake(job, held)) {
        onWakeSending(held);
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
    vouched: () => mac.vouchedThrough(),
  };

  let stopped = false;
  const sendable = () => {
    if (stopped || !switches().transcription) {
      return false;
    }
    return transcriberNow(config) === "mai"
      ? maiDisallowed(config, "mai") === null
      : speechServiceSet(config);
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
  async function closeDue() {
    needsCut = false;
    try {
      const at = stopped
        ? null
        : await cut(
            db,
            audio,
            w.vouched,
            now(),
            priceAdmission,
            w.mark() ?? (switches().heyLife ? heard : undefined)
          );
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
    settlePendingPresses(db, w.vouched(), new Date(now()));
  });
  // `work` for a caller that doesn't wait; a failure is logged.
  const poke = () => {
    if (w.mark()) {
      needsCut = true;
      onCutRequest();
    }
    work().catch((error: unknown) => reportError(db, "job worker", error));
  };

  return {
    markWake(next: WakeMark) {
      if (!switches().heyLife || stopped) {
        return false;
      }
      mark = next;
      heard = undefined;
      return true;
    },
    // His speech after the held wake (`start`, within the wake's own tolerance) ended at `at`: the cut closes there.
    // His speech after the wake held (`start`, within the wake's own tolerance), or after the one whose job completed
    // (he spoke on: a continuation), ended at `at`, within the longest an ask listens: the cut closes there.
    markSpeechEnd(sourceId: string, start: number, at: number) {
      const isIt = (m: WakeMark | undefined): m is WakeMark =>
        m?.sourceId === sourceId &&
        Math.abs(m.start - start) <= WAKE_MATCH_MS &&
        at >= m.start &&
        at - m.end <= ASK_LISTENS_MS;
      if (!switches().heyLife || stopped) {
        return false;
      }
      if (isIt(mark)) {
        mark = { ...mark, speechEnd: at };
      } else if (isIt(heard)) {
        heard = { ...heard, speechEnd: at };
      } else {
        return false;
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
    // What follows every stored transcript (services.ts).
    onCompleted(then: typeof onCompleted) {
      onCompleted = then;
    },
    // A paid send outside the jobs (a chat voice note's, routes/voice-notes.ts; dictation's).
    paidComposerSend: w.paidComposerSend,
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
