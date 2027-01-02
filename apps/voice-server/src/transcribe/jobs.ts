// The transcription jobs: one worker that sends them to the local speech service (with MAI for
// identified nonlocal turns in `hybrid` mode), or whole to MAI only on explicit `mai` mode (after
// the cutter made them). A job's audio is in the audio store (audio-store.ts) before the job
// exists, and every send reads it from there, so a retry never needs the phone. MAI runs
// synchronously through OpenRouter on Azure with zero data retention requested. What comes back
// (the send's answer, reconcile) is job-results.ts's; per-job dispatch is job-dispatch.ts's.

import { clock } from "@life/server/src/core/clock";
import { WAKE_TOLERANCE_MS } from "@life/server/src/core/quiet";
import type { Db } from "@voice/db";
import type { ParsedTranscript } from "@voice/db/schema";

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
  coversWake,
  HEY_LIFE_LONGEST_LISTENING_MS,
  logChange,
  record,
  recordJobWake,
  releaseCreditWaits,
  reportError,
  settlePendingPresses,
  switches,
  withdrawJob,
} from "../store/index";
import type { TranscriptionConfig } from "./config";
import { maiDisallowed } from "./config";
import type { HeldWake, Worker } from "./job-dispatch";
import {
  claim,
  paidSendOf,
  send,
  transcriberNow,
  wakeOf,
} from "./job-dispatch";
import { reconcile } from "./job-results";
import { priceAdmission } from "./mai-pricing";
import { maiSlots } from "./mai-slots";
import { isSpeechServiceTranscribing } from "./speech-service";
import { wakeClipOf } from "./transcript";

// The most wakes held at once, the newest kept: as many as the phone keeps asks (`SpokenAsks.kept`).
const WAKES_KEPT = 8;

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
