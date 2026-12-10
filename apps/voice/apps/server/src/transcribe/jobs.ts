// The transcription jobs: one worker that sends them to ElevenLabs, or to the speech service with
// Scribe for the turns it routes (after the cutter made them). A job's audio is in the bucket
// (audio-store.ts) before the job exists, and every send reads it from there, so a retry never
// needs the phone. ElevenLabs keeps its own copy under its retention policy. What comes back (the
// send's answer, a webhook, reconcile) is job-results.ts's.

import { clock } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";
import { transcriptionJobs as jobs, UNTIL_CREDITS } from "@voice/db/schema";
import { and, eq, inArray, isNull, lte, or, sql } from "drizzle-orm";
import type { SQLiteUpdateSetSource } from "drizzle-orm/sqlite-core";
import { logChange } from "../change-log";
import type { Config } from "../config";
import type { AudioStore } from "../cut/audio-store";
import { cut, heldBack, touchesQuiet, withdrawJob } from "../cut/cutter";
import { record } from "../events";
import { type MacSocket, macSocket } from "../mac/mac-socket";
import { ownerZoneAt, reportError } from "../phone/diagnostics";
import { singleFlight } from "../single-flight";
import { switches } from "../switches";
import { submit } from "./elevenlabs";
import { hearRouted } from "./hear-routed";
import {
  answered,
  applyWebhook,
  complete,
  type Job,
  type OnCompleted,
  reconcile,
  SPEECH_CUT_OFF_MS,
} from "./job-results";
import { back, fail, onSend, onSpeechError } from "./job-sends";
import { barOf, type Route, routeIn } from "./route-turns";
import { creditsWatch } from "./scribe-credits";
import { atScribe, type Priority, scribeSlots } from "./scribe-slots";
import {
  effectiveTranscriber,
  isLocalOnly,
  scribeDisallowed,
  speechServiceSet,
  transcribeBlock,
} from "./speech-service";

// A block heard at the speech service stops waiting for a Scribe slot this long before its cut-off, so reconcile
// never takes a live wait for a send cut off.
const SLOT_WAIT_MARGIN_MS = 60 * 1000;

// Who transcribes the next blocks: the speech service when effective mode is `speech` or `local` (and set up), else Scribe.
const transcriberNow = (config: Config) =>
  ["speech", "local"].includes(effectiveTranscriber(config)) &&
  speechServiceSet(config)
    ? ("speech" as const)
    : ("scribe" as const);

type Credits = ReturnType<typeof creditsWatch>;
type Slots = ReturnType<typeof scribeSlots>;

// Every paid send (the server's and dictation's): `slots.send` once the credits were first read, the switch
// and the credits checked again once it holds its slot, before the caller's own claim (`claimSend`).
const paidSendOf =
  (config: Config, plan: Credits, slots: Slots) =>
  async <T>(
    key: string,
    until: { priority: Priority; signal?: AbortSignal; waitMs: number },
    claimSend: () => string | null,
    post: () => Promise<T>
  ) =>
    await plan
      .firstRead()
      .then(() =>
        slots.send(
          key,
          until,
          () =>
            scribeDisallowed(config) ??
            (plan.level() === "out"
              ? "ElevenLabs credits are used up"
              : claimSend()),
          post
        )
      );

// What each step of the worker works with.
interface Worker {
  audio: AudioStore;
  completed: OnCompleted;
  config: Config;
  db: Db;
  paidSend: ReturnType<typeof paidSendOf>;
  plan: Credits;
  slots: Slots;
  // Its vouched mark: the live socket's view first, else the stored row.
  vouched: () => Date;
}

// Scribe takes sends while its credits last.
const mayScribe = (w: Worker) => w.plan.level() !== "out";

// How long a job may wait for its slot: a block heard at the speech service, what is left of its
// time since its claim (reconcile never takes a live wait for a send cut off); a queued job picked
// for Scribe, none (it was picked for a free slot, and is picked again once one frees).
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

// A job's send to Scribe leaves now, holding its slot: still the job that was read and nothing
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
    requestSentAt: clock(),
    state: "submitted" as const,
  };
  return onSend(w.db, job, {
    ...set,
    requestSentAt: sent.requestSentAt,
    state: "submitted",
  })
    ? sent
    : "it moved on";
}

// Queued jobs due to go, as many as there is room for, oldest first. The speech service takes one block at a time
// and no Scribe slot: it is claimed here, `requestSentAt` its claim, so a send cut off by a restart is known
// (reconcile). One for Scribe stays queued until its audio is read and it holds its slot (`toScribe`). Each is still
// queued, ends where the Mac vouches and has no quiet range touching it: the cutter checks the same before a job
// exists, on purpose: there a late range withdraws one fragment; here it withdraws the whole job, which a range
// coming after its block closed (the phone's playback) still needs.
function claim(w: Worker) {
  const at = clock();
  const transcriber = transcriberNow(w.config);
  const room = transcriber === "speech" ? 1 : w.slots.room();
  if (room <= 0) {
    return { picked: [], quiet: [], transcriber };
  }
  return w.db.transaction((tx) => {
    const due = tx
      .select()
      .from(jobs)
      .where(
        and(
          eq(jobs.state, "queued"),
          // Jobs from before the bucket have no audio to send.
          sql`${jobs.objectKey} is not null`,
          or(isNull(jobs.captureEnd), lte(jobs.captureEnd, w.vouched())),
          or(isNull(jobs.nextAttemptAt), lte(jobs.nextAttemptAt, at))
        )
      )
      .orderBy(jobs.createdAt)
      .limit(room)
      .all();
    const quiet = due
      .filter((job) => job.map && touchesQuiet(tx, job.map))
      .map((job) => job.id);
    const go = due.filter((j) => !quiet.includes(j.id));
    if (transcriber === "scribe" || go.length === 0) {
      return { picked: go, quiet, transcriber };
    }
    const claimed = tx
      .update(jobs)
      .set({ requestSentAt: at, state: "submitted", transcriber })
      .where(
        and(
          inArray(
            jobs.id,
            go.map((j) => j.id)
          ),
          eq(jobs.state, "queued")
        )
      )
      .returning()
      .all();
    logChange(
      tx,
      "job",
      claimed.map((j) => j.id)
    );
    return { picked: claimed, quiet, transcriber };
  });
}

async function send(w: Worker, job: Job, transcriber: Job["transcriber"]) {
  let bytes: Uint8Array | null;
  try {
    bytes = job.objectKey ? await w.audio.get(job.objectKey) : null;
  } catch (error) {
    back(w.db, job, `the bucket is unreachable: ${String(error)}`);
    return;
  }
  if (!bytes) {
    fail(w.db, job, "its audio is not in the bucket");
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
    if (job.state === "submitted") {
      back(w.db, job, why);
    }
    return;
  }
  if (transcriber === "speech") {
    await hear(w, job, bytes);
    return;
  }
  await toScribe(w, job, bytes);
}

// A block to Scribe whole, through the one paid path, as a Scribe job; its attempts go on from the
// speech service's, so a block never gets more than MAX_ATTEMPTS sends. Not sent, a block heard
// there is queued again (not an attempt); a queued one is left as it is.
async function toScribe(w: Worker, job: Job, bytes: Uint8Array) {
  let sent = job;
  const outcome = await w.paidSend(
    job.id,
    { priority: "ordinary", waitMs: slotWaitOf(job) },
    () => {
      const left = dispatch(w, job, { transcriber: "scribe" });
      if (typeof left === "string") {
        return left;
      }
      sent = { ...left, transcriber: "scribe" };
      return null;
    },
    () => submitWhole(w, sent, bytes)
  );
  if ("unsent" in outcome && job.state === "submitted") {
    back(w.db, job, `not sent to Scribe: ${outcome.unsent}`);
  }
}

async function submitWhole(w: Worker, job: Job, bytes: Uint8Array) {
  const started = performance.now();
  const outcome = await submit(w.config, job, new Blob([bytes.slice()]));
  record(w.db, `elevenlabs.${outcome.kind}`, {
    job: job.id,
    ms: Math.round(performance.now() - started),
    // A refusal's words are the provider's (its HTTP body): its kind says what happened.
    ...("error" in outcome ? { ok: false } : {}),
    ...(outcome.kind === "accepted" ? { requestId: outcome.requestId } : {}),
  });
  answered(w.db, job, outcome, w.completed);
  return outcome;
}

// A block through the speech service: its words, and Scribe's for the turns it routes, cut from
// the block's own audio and sent once, without a webhook; a block mostly Thai goes to Scribe
// whole, as a Scribe job. Routed by the zone the owner was in when it was recorded. The service busy: queued again. Down or failing: an attempt, and a block
// it fails the last time goes to Scribe whole too, so a failure that repeats never loops.
async function hear(w: Worker, job: Job, bytes: Uint8Array) {
  const { config, db } = w;
  const started = performance.now();
  const said = await transcribeBlock(config, bytes);
  if (putBack(w, job, said)) {
    return;
  }
  const zone = ownerZoneAt(db, job.captureStart ?? undefined);
  const route: Route =
    "heard" in said
      ? routeIn(effectiveTranscriber(config), said.heard, zone)
      : { kind: "whole" };
  record(db, "speech.heard", {
    bar: barOf(zone),
    job: job.id,
    ms: Math.round(performance.now() - started),
    route: route.kind,
    routed: route.kind === "turns" ? route.routed.length : null,
    zone,
  });
  if (waitForCredits(w, job, route)) {
    return;
  }
  if (route.kind === "whole" || !("heard" in said)) {
    await toScribe(w, job, bytes);
    return;
  }
  let sent = job;
  const routed = await hearRouted(
    { config, db },
    bytes,
    said.heard,
    route.routed,
    {
      keyterms: job.settings.keyterms,
      ref: { job: job.id },
      // A send that may be billed leaves, only while it is still this send: from here it is never
      // sent again (`settle`).
      send: (post) =>
        w.paidSend(
          job.id,
          { priority: "ordinary", waitMs: slotWaitOf(job) },
          () => {
            const left = dispatch(w, job, { maybeBilled: true });
            if (typeof left === "string") {
              return left;
            }
            sent = { ...left, maybeBilled: true };
            return null;
          },
          post
        ),
      settle: (outcome) => {
        if (outcome.kind === "later") {
          onSend(db, sent, { maybeBilled: false });
          back(db, sent, outcome.error);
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
    back(db, job, `not sent to Scribe: ${routed.error}`);
  }
}

// Credits used up, a block that needs Scribe waits for them. True when it went back.
function waitForCredits(w: Worker, job: Job, route: Route) {
  if (mayScribe(w) || (route.kind === "turns" && route.routed.length === 0)) {
    return false;
  }
  onSend(w.db, job, {
    error: "waits for ElevenLabs credits",
    nextAttemptAt: UNTIL_CREDITS,
    requestSentAt: null,
    state: "queued",
  });
  return true;
}

// Speech-service failure handling: `local` mode never falls back to Scribe.
function putBack(
  w: Worker,
  job: Job,
  said: Awaited<ReturnType<typeof transcribeBlock>>
) {
  if (!("error" in said)) {
    return false;
  }
  const outcome = onSpeechError(w.db, job, said, isLocalOnly(w.config));
  if (outcome === "failed") {
    record(w.db, "speech.local_failed", { error: said.error, job: job.id });
  }
  return outcome !== "fallback";
}

// The one sender. `work()` first closes the due blocks (cutter.ts `cut`), then sends queued jobs whose next attempt is
// due, oldest first, each read from the bucket: to Scribe while it has a slot (scribe-slots.ts, shared with every other
// Scribe send), to the speech service one at a time. A stored fragment, the phone's timeline, a webhook, a freed Scribe
// slot, each state the Mac sends, the switch turned back on, the 5-minute tick and the time the next block may close
// start it (`poke`); a call while it runs makes it go round once more. Nothing is sent while transcription is switched
// off. Credits used up, nothing goes to ElevenLabs (it would answer 202 and never transcribe): Scribe's jobs wait
// queued, and the speech service's blocks still go, those needing Scribe then wait for credits.
// ponytail: one in-process worker per db (a test stops the last, `stop`): a claim is one synchronous transaction.
export function jobWorker(
  db: Db,
  config: Config,
  audio: AudioStore,
  // Its vouched mark: the live socket's view first, else the stored row.
  mac: Pick<MacSocket, "vouchedThrough"> = macSocket(db),
  now = () => clock().getTime()
) {
  let wake: ReturnType<typeof setTimeout> | undefined;
  const plan = creditsWatch(db, config, now);
  // Set once by services.ts; nothing follows in tests that build a worker alone.
  let onCompleted: OnCompleted = () => Promise.resolve();
  // A slot that frees (a send's end, a settled job, dictation done) sends what is queued.
  const slots = scribeSlots(
    config.ELEVENLABS_SLOTS,
    () => atScribe(db),
    () => poke()
  );
  const w: Worker = {
    audio,
    completed: (job) => onCompleted(job),
    config,
    db,
    paidSend: paidSendOf(config, plan, slots),
    plan,
    slots,
    vouched: () => mac.vouchedThrough(),
  };

  // Credits used up, sends stop only while Scribe transcribes; the speech service still hears every block. What waits
  // for the credits, for the feed's reason: every block then, else the blocks waiting for them. Stopped, nothing goes.
  const scribeTranscribes = () => transcriberNow(config) === "scribe";
  let stopped = false;
  const sendable = () =>
    !stopped &&
    switches().transcription &&
    !(
      scribeTranscribes() &&
      (!config.ELEVENLABS_API_KEY || plan.level() === "out")
    );

  // The blocks that are due close first, and the worker wakes when the next may; a failure there
  // (the bucket down) is logged and never holds back a send.
  async function closeDue() {
    try {
      const at = stopped ? null : await cut(db, audio, w.vouched, now());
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
    while (sendable()) {
      const { picked, quiet, transcriber } = claim(w);
      if (picked.length + quiet.length === 0) {
        break;
      }
      // biome-ignore lint/performance/noAwaitInLoops: each round fills the room the last one left
      await Promise.all([
        ...quiet.map((id) => withdrawJob(db, audio, id)),
        ...picked.map((job) =>
          send(w, job, transcriber).catch((error: unknown) =>
            reportError(db, "send", error)
          )
        ),
      ]);
    }
  });
  // `work` for a caller that doesn't wait; a failure is logged.
  const poke = () => {
    work().catch((error: unknown) => reportError(db, "job worker", error));
  };

  return {
    checkCredits: plan.check,
    // The plan's credits as last read; null until read.
    credits: plan.read,
    // Credits used up while Scribe transcribes: every block waits (the feed's reason). With the
    // speech service, a conversation says so only for its blocks waiting for credits.
    creditsOut: () => plan.level() === "out" && scribeTranscribes(),
    // What follows every stored transcript (services.ts).
    onCompleted(then: OnCompleted) {
      onCompleted = then;
    },
    // A paid send outside the jobs (a chat voice note's, routes/voice-notes.ts; dictation's).
    paidSend: w.paidSend,
    poke,
    stop() {
      stopped = true;
      return work.idle().then(() => clearTimeout(wake));
    },
    // Every 5 minutes: the credits, what reconcile settles, then whatever can go.
    tick: async () => {
      await plan.check();
      const result = await reconcile(db, config, w.completed, slots.wake);
      await work();
      return result;
    },
    // A verified ElevenLabs webhook; it ended a transcription there, or queued a job again, so
    // whatever can go goes.
    webhook(body: string) {
      const applied = applyWebhook(db, body, w.completed);
      slots.wake();
      poke();
      return applied;
    },
    work,
  };
}

export type JobWorker = ReturnType<typeof jobWorker>;

// The bucket key of a job's audio, if it has one.
export const readJobObjectKey = (db: Db, jobId: string) =>
  db.query.transcriptionJobs
    .findFirst({
      columns: { objectKey: true },
      where: (j, { eq: is }) => is(j.id, jobId),
    })
    .sync()?.objectKey;
