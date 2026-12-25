// The server cuts its own voice excerpts (docs/processing.md, "Speakers").
//
// When a block's job is stored, its clean turns (speakers/sample-quality.ts `sampleRange`, the one rule) are cut
// from the block's own Ogg Opus, whose timeline is the one the turns' seconds are in. The audio goes
// to the speech service (apps/identity) once with the turns' ranges; the embeddings are stored as voice samples of
// source "server", and recognition runs. Nothing here transcribes, buys or stores audio. A turn the
// phone sampled before the rebuild keeps its sample. The speech service gets the whole Ogg, so a block whose
// map touches a quiet range (dictation, playback) is never sent, and neither is an old job's audio
// (sent again by the phone in the Dec 2026 backfill): it may hold dictation from before the Mac kept
// quiet ranges.

import { setImmediate } from "node:timers/promises";

import { clock } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";
import type { JobMap, ParsedTranscript } from "@voice/db/schema";

import { captureRange, startsOf } from "../shared/index";
import { RECOGNITION, recognize, sampleRange } from "../speakers/index";
import type { AudioStore } from "../store/index";
import {
  heldBack,
  holdingConversations,
  isBlockKey,
  isRejected,
  keepServerSamples,
  loadTranscript,
  markExcerptAttempted,
  readJobAssignments,
  readJobExcerptAudio,
  readPendingJobExcerpts,
  readWakeStartsInRange,
  record,
  sampledTurnIndexes,
  speakerOf,
  switches,
  touchesQuiet,
} from "../store/index";
import type { Embedding, IdentityConfig } from "../transcribe/index";
import { embedRanges, speechServiceSet } from "../transcribe/index";
import type {
  CutOutcome,
  ExcerptPriority,
  ExcerptSamplerOptions,
} from "./excerpt-queue";
import { excerptQueue } from "./excerpt-queue";

type Embedded = Embedding | null;

const EXCERPTS = {
  jobsPerPass: 4,
  // Longest clean turns first, at most this many per job (a block holds 5 minutes of speech), each
  // cut to its first `maxSeconds`.
  maxPerJob: 200,
  maxSeconds: 30,
} as const;

// A short solo wake turn (e.g. "life can you hear me", 1.28 s) may clip below the general 1.5 s floor;
// allow 1 s strictly for the turn whose capture span overlaps a recorded `hey_life_wake`.
const WAKE_EXCERPT = { minTurnSeconds: 1, overlapLeadMs: 1500 } as const;

const captureMsOf = (map: JobMap, offsetSec: number): number | null => {
  const offsetMs = offsetSec * 1000;
  const starts = startsOf(map);
  for (let i = 0; i < map.segments.length; i += 1) {
    const seg = map.segments[i];
    const segStart = starts[i];
    if (!seg || segStart === undefined) continue;
    const dur = seg[1] - seg[0];
    if (offsetMs >= segStart && offsetMs <= segStart + dur) {
      return seg[0] + (offsetMs - segStart);
    }
  }
  return null;
};

/**
 * Turn indexes in `parsed` that directly own a recorded `hey_life_wake` for `sourceId`: at most one turn per wake
 * (preferring direct `[startMs, endMs]` containment, else the single earliest turn starting within `wakeOverlapLeadMs`
 * after a clipped wake onset), so a subsequent adjacent turn never qualifies for the shorter floor.
 */
export function wakeTurnIndexes(
  db: Db,
  sourceId: string | null,
  map: JobMap | null,
  parsed: ParsedTranscript
): Set<number> {
  const matched = new Set<number>();
  if (sourceId === null || map === null) return matched;
  const range = captureRange(map);
  if (!range) return matched;
  const wakes = readWakeStartsInRange(
    db,
    sourceId,
    range.start - WAKE_EXCERPT.overlapLeadMs,
    range.end
  );
  if (wakes.length === 0) return matched;
  const bounds = parsed.turns.map((turn, index) => ({
    endMs: captureMsOf(map, turn.end),
    index,
    startMs: captureMsOf(map, turn.start),
  }));
  for (const wakeMs of wakes) {
    const direct = bounds.find(
      (b) =>
        b.startMs !== null &&
        b.endMs !== null &&
        wakeMs >= b.startMs &&
        wakeMs <= b.endMs
    );
    if (direct) {
      matched.add(direct.index);
      continue;
    }
    const clippedOnset = bounds.find(
      (b) =>
        b.startMs !== null &&
        b.endMs !== null &&
        b.startMs > wakeMs &&
        b.startMs - wakeMs <= WAKE_EXCERPT.overlapLeadMs
    );
    if (clippedOnset) {
      matched.add(clippedOnset.index);
    }
  }
  return matched;
}

// The clean turns of a job without a sample yet, longest first up to the cap, in order, each with the stretch
// sampled (`sampleRange`).
function wantedTurns(
  db: Db,
  jobId: string,
  parsed: ParsedTranscript,
  wakeTurns = new Set<number>()
) {
  const sampled = sampledTurnIndexes(db, jobId);
  const assignments = readJobAssignments(db, [jobId]);
  return parsed.turns
    .flatMap((turn, index) => {
      const assignment = speakerOf(assignments, turn.speakerId, index);
      const minSeconds = wakeTurns.has(index)
        ? WAKE_EXCERPT.minTurnSeconds
        : RECOGNITION.minTurnSeconds;
      const range = sampleRange(parsed, index, minSeconds);
      return turn.speakerId !== null &&
        turn.speakerId !== "" &&
        range !== null &&
        !isRejected(assignment) &&
        !sampled.has(index)
        ? [{ index, range, speaker: turn.speakerId }]
        : [];
    })
    .sort((a, b) => b.range[1] - b.range[0] - (a.range[1] - a.range[0]))
    .slice(0, EXCERPTS.maxPerJob)
    .sort((a, b) => a.index - b.index);
}
type Wanted = Awaited<ReturnType<typeof wantedTurns>>;

// The seconds of a sampled stretch that are embedded: its first `maxSeconds`.
export const excerptRange = ([start, end]: [number, number]): [
  number,
  number,
] => [start, Math.min(end, start + EXCERPTS.maxSeconds)];

// Whether the speech service may hear a job's audio: a block's that no quiet range touches.
export const mayHear = (
  db: Db,
  job: {
    map: Parameters<typeof touchesQuiet>[1] | null;
    objectKey: string | null;
    sourceId: string | null;
  }
) =>
  job.objectKey !== null &&
  job.objectKey !== "" &&
  isBlockKey(job.objectKey) &&
  job.map !== null &&
  !touchesQuiet(db, job.map, job.sourceId);

// The job whose audio the speech service may hear (`mayHear`). "never" for any other (an old job's, or one
// with dictation or playback in it); null when there is nothing to cut (no audio, or cut already).
function audioToCut(db: Db, jobId: string) {
  const row = readJobExcerptAudio(db, jobId);
  if (
    row === undefined ||
    row.objectKey === null ||
    row.objectKey === "" ||
    row.cutAt !== null
  ) {
    return null;
  }
  return mayHear(db, row) ? { ...row, objectKey: row.objectKey } : "never";
}

export type { ExcerptSamplerOptions } from "./excerpt-queue";

// ponytail: in-process, one replica, like the other loops; `excerptQueue` keeps a webhook and the tick
// from cutting one job twice and drains busy skips on release or bounded retry.
export function excerptSampler(
  db: Db,
  config: IdentityConfig,
  audio: AudioStore,
  options: ExcerptSamplerOptions = {}
) {
  let draining = false;
  // How the speech service last answered, for `GET /status/live`: no probe per poll.
  let lastOkAt: string | null = null;
  let lastError: string | null = null;

  // Embeddings asked for while MAI still hears a job (`ahead`), by range: reused only where the stored transcript
  // wants exactly that range (the service embeds each range alone, so the same range gives the same vector), the rest
  // embedded as usual. Bounded so abandoned jobs never grow memory.
  const EARLY_MAX = 8;
  const early = new Map<string, Promise<Map<string, Embedded> | null>>();

  // Nothing more to cut from this job: marked, so the tick leaves it.
  const done = (jobId: string): CutOutcome => {
    early.delete(jobId);
    keepServerSamples(db, jobId, []);
    return { kind: "done", stored: 0 };
  };

  const rangeKey = ([start, end]: [number, number]) => `${start}:${end}`;

  // The ranges' embeddings: those `ahead` already has, the rest from the speech service.
  async function embedWanted(
    jobId: string,
    ranges: [number, number][],
    ogg: Uint8Array,
    isHeld: () => boolean,
    priority: ExcerptPriority
  ): Promise<Awaited<ReturnType<typeof embedRanges>>> {
    const ready = await early.get(jobId);
    early.delete(jobId);
    const missing = ranges.filter(
      (r) => ready === undefined || ready === null || !ready.has(rangeKey(r))
    );
    if (ready !== undefined && ready !== null && isHeld()) {
      return null;
    }
    const result =
      missing.length > 0
        ? await embedRanges(
            config,
            ogg,
            missing,
            isHeld,
            priority === "ordinary" ? "ordinary" : "interactive"
          )
        : { embeddings: [] };
    if (!result || !("embeddings" in result) || !ready) {
      return result;
    }
    record(db, "excerpts.ahead", {
      embedded: missing.length,
      job: jobId,
      reused: ranges.length - missing.length,
    });
    const fresh = new Map(
      missing.map((r, i) => [rangeKey(r), result.embeddings[i] ?? null])
    );
    return {
      embeddings: ranges.map(
        (r) => ready.get(rangeKey(r)) ?? fresh.get(rangeKey(r)) ?? null
      ),
    };
  }

  // The audio and the turns' ranges go to the speech service once; the embeddings are stored and
  // the job recognized. As `cut`.
  async function embedAndKeep(
    jobId: string,
    conversationId: string,
    wanted: Wanted,
    ogg: Uint8Array,
    isHeld: () => boolean,
    priority: ExcerptPriority
  ): Promise<CutOutcome> {
    const result = await embedWanted(
      jobId,
      wanted.map(({ range }) => excerptRange(range)),
      ogg,
      isHeld,
      priority
    );
    // Held back as it left: the next try finds whether it may ever go.
    if (result === null) {
      return { kind: "retry_later" };
    }
    if (!("embeddings" in result)) {
      if (result.error === "identity_busy") {
        return { kind: "identity_busy", priority };
      }
      if (result.error === "identity_unavailable") {
        lastError = result.message;
      }
      record(db, "excerpts.failed", {
        error: result.error,
        job: jobId,
      });
      // The same bytes fail every time: the job is left as it is.
      return result.error === "invalid_audio"
        ? done(jobId)
        : { kind: "retry_later" };
    }
    lastOkAt = clock().toISOString();
    lastError = null;
    const samples = wanted.flatMap(({ index, range, speaker }, i) => {
      const e = result.embeddings[i];
      return e
        ? [
            {
              conversationId,
              durationSeconds: Math.min(e.durationSeconds, range[1] - range[0]),
              embedding: e.embedding,
              jobId,
              modelId: e.modelId,
              modelRevision: e.modelRevision,
              speakerLabel: speaker,
              turnIndex: index,
            },
          ]
        : [];
    });
    keepServerSamples(db, jobId, samples);
    recognize(db, jobId);
    if (samples.length > 0) {
      queue.reRecognizeNearby(jobId, conversationId);
    }
    record(db, "excerpts.cut", {
      job: jobId,
      stored: samples.length,
      turns: wanted.length,
    });
    return { kind: "done", stored: samples.length };
  }

  // Cuts one job's clean turns. Returns done, identity_busy, or retry_later (outage, held, ungrouped).
  async function cut(
    jobId: string,
    priority: ExcerptPriority
  ): Promise<CutOutcome> {
    markExcerptAttempted(db, jobId);
    const cuttable = audioToCut(db, jobId);
    if (cuttable === null) {
      early.delete(jobId);
      return { kind: "done", stored: 0 };
    }
    if (cuttable === "never") {
      return done(jobId);
    }
    const transcript = loadTranscript(db, jobId);
    const [conversationId] = holdingConversations(db, jobId);
    if (
      transcript === null ||
      conversationId === undefined ||
      conversationId === ""
    ) {
      return { kind: "retry_later" };
    }
    const wakeTurns = wakeTurnIndexes(
      db,
      cuttable.sourceId,
      cuttable.map,
      transcript.parsed
    );
    const wanted = wantedTurns(db, jobId, transcript.parsed, wakeTurns);
    if (wanted.length === 0) {
      return done(jobId);
    }
    let ogg: Uint8Array | null;
    try {
      ogg = await audio.get(cuttable.objectKey);
    } catch (error: unknown) {
      record(db, "excerpts.audio_unreachable", {
        error: String(error),
        job: jobId,
      });
      return { kind: "retry_later" };
    }
    if (ogg === null) {
      record(db, "excerpts.skipped", { job: jobId, reason: "no_audio" });
      return done(jobId);
    }
    // Read again before each call to the speech service: a range that came since.
    return await embedAndKeep(
      jobId,
      conversationId,
      wanted,
      ogg,
      () => heldBack(db, cuttable) !== null,
      priority
    );
  }

  // A job's clean turns as its local words alone draw them, embedded while MAI hears the job (at interactive
  // priority for wakes, ordinary for hybrid jobs so wakes and dictation stay ahead), so its voices are known as its
  // transcript is stored (`embedWanted`). Same checks as `cut`.
  async function ahead(
    jobId: string,
    predicted: ParsedTranscript,
    isWake: boolean
  ) {
    const cuttable = audioToCut(db, jobId);
    if (
      !(speechServiceSet(config) && switches().transcription) ||
      cuttable === null ||
      cuttable === "never"
    ) {
      return null;
    }
    const wakeTurns = wakeTurnIndexes(
      db,
      cuttable.sourceId,
      cuttable.map,
      predicted
    );
    const ranges = wantedTurns(db, jobId, predicted, wakeTurns).map(
      ({ range }) => excerptRange(range)
    );
    let ogg: Uint8Array | null = null;
    if (ranges.length > 0) {
      try {
        ogg = await audio.get(cuttable.objectKey);
      } catch (error: unknown) {
        record(db, "excerpts.audio_unreachable", {
          error: String(error),
          job: jobId,
        });
        return null;
      }
    }
    if (ogg === null || ogg.length === 0) {
      return null;
    }
    const result = await embedRanges(
      config,
      ogg,
      ranges,
      () => heldBack(db, cuttable) !== null,
      isWake ? "interactive" : "ordinary"
    );
    return result && "embeddings" in result
      ? new Map(
          ranges.map((r, i) => [rangeKey(r), result.embeddings[i] ?? null])
        )
      : null;
  }

  const queue = excerptQueue(
    db,
    {
      isEnabled: () => speechServiceSet(config) && switches().transcription,
      runCut: cut,
    },
    options
  );

  return {
    // Speaker recognition: off without IDENTITY_URL and IDENTITY_SECRET, else the service's last answer.
    identity: () => ({
      configured: speechServiceSet(config),
      lastError,
      lastOkAt,
    }),
    // Whether this job's voices are being listened to now.
    isListeningTo: queue.isListeningTo,
    // Whether voices are listened to at all.
    isOn: () => speechServiceSet(config),
    // After a transcript is stored.
    job: (jobId: string, isWake = false) => queue.enqueue(jobId, isWake, false),
    // A job heard locally, before MAI (wake or hybrid): its voices start now (`ahead`).
    ahead(jobId: string, predicted: ParsedTranscript, isWake = true) {
      // A requeued job (MAI busy) keeps what it already has: nothing is embedded twice.
      const already = early.get(jobId);
      if (already) {
        return already.then(() => undefined);
      }
      while (early.size >= EARLY_MAX) {
        const oldest = early.keys().next().value;
        if (oldest === undefined) break;
        early.delete(oldest);
      }
      const embedded = ahead(jobId, predicted, isWake).catch(
        (error: unknown) => {
          record(db, "excerpts.ahead_failed", {
            error: String(error),
            job: jobId,
          });
          return null;
        }
      );
      early.set(jobId, embedded);
      return embedded.then(() => undefined);
    },
    // Held jobs with audio store audio not cut yet, least recently attempted first. A failed job
    // yields to the rest on the next tick; overlapping ticks never drain the same batch.
    async pending() {
      if (draining) {
        return;
      }
      draining = true;
      try {
        const rows = readPendingJobExcerpts(db, EXCERPTS.jobsPerPass);
        for (const { id } of rows) {
          await queue.enqueue(id, false, true);
          await setImmediate();
        }
      } finally {
        draining = false;
      }
    },
  };
}
export type ExcerptSampler = ReturnType<typeof excerptSampler>;
