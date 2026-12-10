// The server cuts its own voice excerpts (docs/processing.md, "Speakers").
//
// When a block's job is stored, its clean turns (speakers/samples.ts `uncleanTurn`, the one rule) are cut
// from the block's own Ogg Opus, whose timeline is the one the turns' seconds are in. The audio goes
// to the speech service (apps/identity) once with the turns' ranges; the embeddings are stored as voice samples of
// source "server", and recognition runs. Nothing here transcribes, buys or stores audio. A turn the
// phone sampled before the rebuild keeps its sample. The speech service gets the whole Ogg, so a block whose
// map touches a quiet range (dictation, playback) is never sent, and neither is an old job's audio
// (sent again by the phone, `PUT /jobs/{id}/audio`): it may hold dictation from before the Mac kept
// quiet ranges.

import { clock } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";
import {
  type ParsedTranscript,
  speakerAssignments,
  transcriptionJobs,
  transcripts,
  voiceSamples,
} from "@voice/db/schema";
import { and, asc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import type { Config } from "../config";
import { type AudioStore, isBlockKey } from "../cut/audio-store";
import { heldBack, touchesQuiet } from "../cut/cutter";
import { record } from "../events";
import { macSocket } from "../mac/mac-socket";
import { isRejected, speakerOf } from "../speakers/assignments";
import { recognize } from "../speakers/recognize";
import {
  holdingConversations,
  keepServerSamples,
  loadTranscript,
  uncleanTurn,
} from "../speakers/samples";
import { switches } from "../switches";
import { embedRanges, speechServiceSet } from "../transcribe/speech-service";

// Voice excerpts the server cuts from a job's bucket audio (excerpts.ts, docs/processing.md).
const EXCERPTS = {
  // Longest clean turns first, at most this many per job (a block holds 5 minutes of speech), each
  // cut to its first `maxSeconds`.
  maxPerJob: 200,
  maxSeconds: 30,
} as const;

// The clean turns of a job without a sample yet, longest first up to the cap, in order.
function wantedTurns(db: Db, jobId: string, parsed: ParsedTranscript) {
  const sampled = new Set(
    db
      .select({ turnIndex: voiceSamples.turnIndex })
      .from(voiceSamples)
      .where(eq(voiceSamples.jobId, jobId))
      .all()
      .map((r) => r.turnIndex)
  );
  const assignments = db
    .select()
    .from(speakerAssignments)
    .where(eq(speakerAssignments.jobId, jobId))
    .all();
  return parsed.turns
    .flatMap((turn, index) => {
      const assignment = speakerOf(assignments, turn.speakerId, index);
      return turn.speakerId &&
        !isRejected(assignment) &&
        !sampled.has(index) &&
        !uncleanTurn(parsed, index)
        ? [{ index, speaker: turn.speakerId, turn }]
        : [];
    })
    .sort((a, b) => b.turn.end - b.turn.start - (a.turn.end - a.turn.start))
    .slice(0, EXCERPTS.maxPerJob)
    .sort((a, b) => a.index - b.index);
}
type Wanted = Awaited<ReturnType<typeof wantedTurns>>;

// The seconds of a turn that are embedded: its first `maxSeconds`.
export const excerptRange = (turn: {
  end: number;
  start: number;
}): [number, number] => [
  turn.start,
  Math.min(turn.end, turn.start + EXCERPTS.maxSeconds),
];

// Whether the speech service may hear a job's audio: a block's that no quiet range touches.
export const mayHear = (
  db: Db,
  job: {
    map: Parameters<typeof touchesQuiet>[1] | null;
    objectKey: string | null;
  }
) =>
  !!job.objectKey &&
  isBlockKey(job.objectKey) &&
  !!job.map &&
  !touchesQuiet(db, job.map);

// The job whose audio the speech service may hear (`mayHear`). "never" for any other (an old job's, or one
// with dictation or playback in it); null when there is nothing to cut (no audio, or cut already).
function audioToCut(db: Db, jobId: string) {
  const row = db
    .select({
      captureEnd: transcriptionJobs.captureEnd,
      cutAt: transcripts.excerptsAt,
      map: transcriptionJobs.map,
      objectKey: transcriptionJobs.objectKey,
    })
    .from(transcripts)
    .innerJoin(transcriptionJobs, eq(transcriptionJobs.id, transcripts.jobId))
    .where(eq(transcripts.jobId, jobId))
    .get();
  if (!row?.objectKey || row.cutAt) {
    return null;
  }
  return mayHear(db, row) ? { ...row, objectKey: row.objectKey } : "never";
}

// ponytail: in-process, one replica, like the other loops; `busy` keeps a webhook and the tick
// from cutting one job twice.
export function excerptSampler(
  db: Db,
  config: Config,
  audio: AudioStore,
  // What the Mac vouches for: nothing past it is heard.
  vouched: () => Date = () => macSocket(db).vouchedThrough()
) {
  const busy = new Set<string>();
  let draining = false;
  // How the speech service last answered, for `GET /status/live`: no probe per poll.
  let lastOkAt: string | null = null;
  let lastError: string | null = null;

  // Nothing more to cut from this job: marked, so the tick leaves it.
  const done = (jobId: string) => {
    keepServerSamples(db, jobId, []);
    return 0;
  };

  // The audio and the turns' ranges go to the speech service once; the embeddings are stored and
  // the job recognized. As `cut`.
  async function embedAndKeep(
    jobId: string,
    conversationId: string,
    wanted: Wanted,
    ogg: Uint8Array,
    isHeld: () => boolean
  ) {
    const result = await embedRanges(
      config,
      ogg,
      wanted.map(({ turn }) => excerptRange(turn)),
      isHeld
    );
    // Held back as it left: the next try finds whether it may ever go.
    if (result === null) {
      return null;
    }
    if (!("embeddings" in result)) {
      if (result.error === "identity_unavailable") {
        lastError = result.message;
      }
      if (result.error !== "identity_busy") {
        record(db, "excerpts.failed", {
          error: result.error,
          job: jobId,
        });
      }
      // The same bytes fail every time: the job is left as it is.
      return result.error === "invalid_audio" ? done(jobId) : null;
    }
    lastOkAt = clock().toISOString();
    lastError = null;
    const samples = wanted.flatMap(({ index, speaker, turn }, i) => {
      const e = result.embeddings[i];
      return e
        ? [
            {
              conversationId,
              durationSeconds: Math.min(
                e.durationSeconds,
                turn.end - turn.start
              ),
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
    record(db, "excerpts.cut", {
      job: jobId,
      stored: samples.length,
      turns: wanted.length,
    });
    return samples.length;
  }

  // Cuts one job's clean turns. The number of samples stored, or null when it must be tried
  // again (the speech service busy or down, the bucket unreachable, no conversation holds the job yet).
  async function cut(jobId: string): Promise<number | null> {
    const cuttable = audioToCut(db, jobId);
    if (cuttable === null) {
      return 0;
    }
    if (cuttable === "never") {
      return done(jobId);
    }
    const transcript = loadTranscript(db, jobId);
    const [conversationId] = holdingConversations(db, jobId);
    if (!(transcript && conversationId)) {
      return null;
    }
    const wanted = wantedTurns(db, jobId, transcript.parsed);
    if (wanted.length === 0) {
      return done(jobId);
    }
    const ogg = await audio.get(cuttable.objectKey).catch(() => undefined);
    if (ogg === undefined) {
      return null;
    }
    if (!ogg) {
      record(db, "excerpts.skipped", { job: jobId, reason: "no_audio" });
      return done(jobId);
    }
    // Read again before each call to the speech service: a range that came, or the watermark that moved, since.
    return embedAndKeep(
      jobId,
      conversationId,
      wanted,
      ogg,
      () => heldBack(db, cuttable, vouched) !== null
    );
  }

  const job = async (jobId: string) => {
    if (
      !(speechServiceSet(config) && switches().transcription) ||
      busy.has(jobId)
    ) {
      return null;
    }
    busy.add(jobId);
    try {
      db.update(transcripts)
        .set({ excerptsAttemptedAt: clock() })
        .where(eq(transcripts.jobId, jobId))
        .run();
      return await cut(jobId);
    } finally {
      busy.delete(jobId);
    }
  };

  return {
    // Speaker recognition: off without IDENTITY_URL and IDENTITY_SECRET, else the service's last answer.
    identity: () => ({
      configured: speechServiceSet(config),
      lastError,
      lastOkAt,
    }),
    // After a transcript is stored.
    job,
    // Held jobs with bucket audio not cut yet, least recently attempted first. A failed job
    // yields to the rest on the next tick; overlapping ticks never drain the same batch.
    async pending() {
      if (draining) {
        return;
      }
      draining = true;
      try {
        const rows = db
          .select({ id: transcripts.jobId })
          .from(transcripts)
          .innerJoin(
            transcriptionJobs,
            eq(transcriptionJobs.id, transcripts.jobId)
          )
          .where(
            and(
              isNull(transcripts.excerptsAt),
              isNotNull(transcriptionJobs.objectKey),
              sql`exists (select 1 from conversation_jobs c where c.job_id = ${transcripts.jobId})`
            )
          )
          .orderBy(
            asc(transcripts.excerptsAttemptedAt),
            asc(transcripts.createdAt),
            asc(transcripts.jobId)
          )
          .limit(50)
          .all();
        for (const { id } of rows) {
          // biome-ignore lint/performance/noAwaitInLoops: the speech service takes one job at a time
          await job(id);
        }
      } finally {
        draining = false;
      }
    },
  };
}
export type ExcerptSampler = ReturnType<typeof excerptSampler>;
