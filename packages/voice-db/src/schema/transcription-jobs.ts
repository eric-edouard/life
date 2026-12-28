// Transcription: the paid jobs, the speech fragments they are cut from, their transcripts and turns.

import { clock } from "@life/server/src/core/clock";
import { sql } from "drizzle-orm";
import {
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

import {
  boolean,
  compressedJson,
  createdAt,
  instant,
  json,
  newId,
  updatedAt,
  uuid,
} from "./columns";
import { transcribers } from "./processing-switches";

// Pendant pages: [[first, last], …] inclusive, sorted, touching ones joined. Admission never buys a
// page a job or fragment already holds, failed or not (cutter.ts `holderOf`, under the one writer).
export type PageRanges = [number, number][];
// Sorted ranges with touching ones joined.
export const joinTouching = (pages: PageRanges) =>
  pages.reduce<PageRanges>((joined, [first, last]) => {
    const previous = joined.at(-1);
    if (previous && first === previous[1] + 1) {
      previous[1] = last;
    } else {
      joined.push([first, last]);
    }
    return joined;
  }, []);
export const pageRanges = (name: string) => json<PageRanges>(name);
// The first and last page `pages` holds, derived (never written): the paid-once guard
// (cutter.ts `holderOf`) seeks by them instead of reading a source's whole history.
export const pageBounds = () => ({
  firstPage: integer("first_page").generatedAlwaysAs(sql`pages ->> '$[0][0]'`, {
    mode: "virtual",
  }),
  lastPage: integer("last_page").generatedAlwaysAs(sql`pages ->> '$[#-1][1]'`, {
    mode: "virtual",
  }),
});

// Transcription job lifecycle (jobs.ts). Shared with the client through the OpenAPI document.
//   queued      admitted, waiting for the worker (or its next attempt not due yet)
//   submitted   claimed for transcription, with requestSentAt marking a send attempt
//   completed   transcript stored
//   failed      never sent again: the audio was refused or left the bucket, or a possibly billed
//               send has no confirmed result. Its pages stay its own.
export const jobStates = [
  "queued",
  "submitted",
  "completed",
  "failed",
] as const;
export type JobState = (typeof jobStates)[number];
// Named, never `not in` the others: `in` seeks the state index, `not in` reads every job.
export const unfinishedJobStates = ["queued", "submitted"] as const;

export interface TranscriptionSettings {
  keyterms: string[];
  languageCode: string | null;
  numSpeakers: number | null;
  /**
   * Matched on-device wake detector interval (epoch ms), persisted when a wake mark covers this job. `speechEnd`: when
   * his speech after it ended, as his phone heard it; `closed`: his request ended there, nothing later joins it.
   */
  wake?: { closed?: boolean; end: number; speechEnd?: number; start: number };
}

export interface Word {
  end: number;
  logprob: number | null;
  // What came before this word in the provider text: " ", "" (Thai), or more.
  spacing: string;
  speakerId: string | null;
  start: number;
  text: string;
}

export interface Turn {
  end: number;
  speakerId: string | null;
  start: number;
  text: string;
}

export interface ParsedTranscript {
  languageCode: string;
  languageProbability: number;
  turns: Turn[];
  words: Word[];
}

// The ledger. Usage is computed from it (state <> 'failed'), by admittedAt.
export const transcriptionJobs = sqliteTable(
  "transcription_jobs",
  {
    admittedAt: instant("admitted_at").notNull().$defaultFn(clock),
    // Its fragments' `approvalId`.
    approvalId: uuid("approval_id"),
    // Sends that bought nothing and went again (the backoff, and which send a webhook answers).
    attempts: integer("attempts").notNull().default(0),
    audioSha256: text("audio_sha256").notNull(),
    // Audio bitrate tier (tiering.ts): 0 original (24 kbps), 1 warm >= 30 d (16 kbps VOIP),
    // 2 cold >= 90 d (12 kbps VOIP).
    audioTier: integer("audio_tier").notNull().default(0),
    billableSeconds: real("billable_seconds").notNull(),
    // The capture range of the job's map, so a time finds its jobs. Its end is the job's last
    // instant of speech, where latency starts (`latency`).
    captureEnd: instant("capture_end"),
    captureStart: instant("capture_start"),
    completedAt: instant("completed_at"),
    createdAt,
    // True: the cutter closed its block after 30 s with no kept speech (cutter.ts rule 3), so
    // nothing said follows it closely. False: the cap or a pause closed it, whatever followed.
    // Null on jobs from before 22 Oct 2026 and imports.
    endedOnSilence: boolean("ended_on_silence"),
    error: text("error"),
    id: uuid("id").primaryKey().$defaultFn(newId),
    lastAttemptAt: instant("last_attempt_at"),
    // How a position in the prepared audio maps back to capture time (turns.ts): a block's own,
    // an older job's copied from the conversations that cited it; null when none did.
    map: json("map").$type<JobMap>(),
    // A send the provider may have taken and billed without telling us (was `uncertain`).
    maybeBilled: boolean("maybe_billed").notNull().default(false),
    nextAttemptAt: instant("next_attempt_at"),
    // The audio in the bucket (audio-store.ts), stored before the job was admitted; null for
    // jobs from before it, until their audio is sent again.
    objectKey: text("object_key"),
    // The Pendant pages its audio was rendered from (null for jobs from before blocks).
    pages: pageRanges("pages"),
    ...pageBounds(),
    preparedDurationSeconds: real("prepared_duration_seconds").notNull(),
    providerRequestId: text("provider_request_id").unique(),
    providerTranscriptionId: text("provider_transcription_id"),
    // Set immediately before the provider call: unset means the request never left.
    requestSentAt: instant("request_sent_at"),
    settings: json("settings").$type<TranscriptionSettings>().notNull(),
    settingsHash: text("settings_hash").notNull(),
    sourceId: text("source_id"),
    state: text("state", { enum: jobStates }).notNull().default("queued"),
    transcriber: text("transcriber", { enum: transcribers })
      .notNull()
      .default("scribe"),
    updatedAt,
  },
  (t) => [
    // One job per (audio, settings): paid work happens once (and per page, `cutter.ts` `holderOf`).
    uniqueIndex("transcription_jobs_identity").on(
      t.audioSha256,
      t.settingsHash
    ),
    index("transcription_jobs_state_created").on(t.state, t.createdAt),
    index("transcription_jobs_completed")
      .on(t.completedAt)
      .where(sql`${t.completedAt} is not null`),
    index("transcription_jobs_failed_updated")
      .on(t.state, t.updatedAt)
      .where(sql`${t.state} = 'failed'`),
    // The job worker's claim: queued jobs, oldest first (jobs.ts).
    index("transcription_jobs_claim_due")
      .on(t.state, t.lastAttemptAt, t.createdAt, t.id)
      .where(sql`${t.state} = 'queued'`),
    index("transcription_jobs_submitted_sent")
      .on(t.state, t.requestSentAt, t.id)
      .where(sql`${t.state} = 'submitted'`),
    // A source's jobs from a capture time on (page-processing.ts, the pages a window holds).
    index("transcription_jobs_source_end").on(t.sourceId, t.captureEnd),
    index("transcription_jobs_source_last").on(t.sourceId, t.lastPage),
    index("transcription_jobs_admitted").on(t.admittedAt),
    index("transcription_jobs_audio_object").on(t.objectKey),
    // Nightly audio tiering (tiering.ts): completed jobs with local audio still below cold tier 2.
    index("transcription_jobs_tier_due")
      .on(t.audioTier, t.completedAt)
      .where(
        sql`${t.state} = 'completed' and ${t.objectKey} is not null and ${t.audioTier} < 2`
      ),
  ]
);

// A job's kept capture intervals in prepared order ([start, end) epoch milliseconds) and the
// silence between them: the client's TimeMap (docs/formats.md), read by `captureMillis`.
export interface JobMap {
  segments: [number, number][];
  separatorMs: number;
  // Where each interval begins in the prepared audio (ms, maybe fractional), when the audio was
  // joined from fragments (audio.ts); absent, each starts one separator after the one before.
  starts?: number[];
}

// A speech fragment (docs/timeline.md, "Fragments and blocks"): the kept speech of a run of whole
// Pendant pages, as the phone rendered it, in the bucket until the server closes its block
// (cutter.ts). A page is in one fragment (`holderOf`), a fragment in one job. Its audio may hold
// dictation the Mac hasn't reported yet: it is never read before its block passed the Mac's gate
// and the quiet ranges, and leaves the bucket once its job is admitted or it is withdrawn.
export const speechFragments = sqliteTable(
  "speech_fragments",
  {
    // The `voice_approvals` row that let this voice in; null for the owner's own, whole conversations and every
    // recording kept as it came. Approvals are never deleted, so no foreign key guards it.
    approvalId: uuid("approval_id"),
    audioSha256: text("audio_sha256").notNull(),
    // `captureRange` of its map, so a conversation finds its fragments (`touchesJob`).
    captureEnd: instant("capture_end").notNull(),
    captureStart: instant("capture_start").notNull(),
    createdAt,
    id: uuid("id").primaryKey().$defaultFn(newId),
    // The job its block became.
    jobId: uuid("job_id").references(() => transcriptionJobs.id),
    map: json("map").$type<JobMap>().notNull(),
    // Its audio in the bucket while its block is open; null once in a job, or covered: audio bought
    // already, or from before the quiet ranges, no job and no audio, its pages held.
    objectKey: text("object_key"),
    pages: pageRanges("pages").notNull(),
    ...pageBounds(),
    sourceId: text("source_id").notNull(),
  },
  (t) => [
    index("speech_fragments_open")
      .on(t.sourceId, t.captureStart)
      .where(sql`${t.objectKey} is not null`),
    // A source's fragments from a capture time on (page-processing.ts `heldIn`).
    index("speech_fragments_source_end").on(t.sourceId, t.captureEnd),
    index("speech_fragments_source_last").on(t.sourceId, t.lastPage),
    index("speech_fragments_audio_object").on(t.objectKey),
  ]
);

export const transcripts = sqliteTable(
  "transcripts",
  {
    createdAt,
    // When the server finished cutting this job's clean turns (excerpts.ts); null until then.
    excerptsAt: instant("excerpts_at"),
    excerptsAttemptedAt: instant("excerpts_attempted_at"), // Failed attempts yield to the rest of the queue.
    jobId: uuid("job_id")
      .primaryKey()
      .references(() => transcriptionJobs.id),
    languageCode: text("language_code").notNull(),
    parsed: compressedJson<ParsedTranscript>("parsed").notNull(),
    // Bump when parseTranscript changes so stored rows can be re-parsed from raw.
    parserVersion: integer("parser_version").notNull(),
    raw: compressedJson("raw").notNull(),
    // When Scribe's words of the whole block replaced the speech service's, turn by turn: the owner's
    // one-off of 29 Oct 2026 (docs/decisions.md), its step since removed; null otherwise.
    scribeWordsAt: instant("scribe_words_at"),
  },
  (t) => [
    // The excerpts queue: transcripts not cut yet, least recently attempted first (excerpts.ts `pending`).
    index("transcripts_excerpts_due")
      .on(t.excerptsAttemptedAt, t.createdAt, t.jobId)
      .where(sql`${t.excerptsAt} is null`),
  ]
);

// A transcript turn in capture time, rebuilt from `transcripts.parsed` and the job's map (turns.ts): a cache, one row
// per turn, indexed as the owner's assignments index them. A conversation shows the turns that start inside its range.
export interface TurnWord {
  // Capture instants (epoch milliseconds).
  end: number;
  spacing: string;
  start: number;
  text: string;
}

export const turns = sqliteTable(
  "turns",
  {
    endAt: instant("end_at").notNull(),
    jobId: uuid("job_id")
      .notNull()
      .references(() => transcriptionJobs.id, { onDelete: "cascade" }),
    language: text("language").notNull(),
    speakerLabel: text("speaker_label"),
    startAt: instant("start_at").notNull(),
    text: text("text").notNull(),
    turnIndex: integer("turn_index").notNull(),
    words: json("words").$type<TurnWord[]>().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.jobId, t.turnIndex] }),
    // Its last two columns let a range of time say which turns it holds without reading their wide rows (runs.ts).
    index("turns_start_at").on(t.startAt, t.jobId, t.turnIndex),
  ]
);

// Whether a row of `table` holds any of `pages` (inclusive [first, last] ranges, sorted, as
// stored). Its page bounds come first, so an index on (source_id, last_page) seeks the rows that
// can: never a source's whole history.
export const holdsPages = (table: string, pages: PageRanges) => {
  const t = sql.raw(table);
  const first = pages[0]?.[0] ?? 0;
  const last = pages.at(-1)?.[1] ?? 0;
  return sql`${t}.last_page >= ${first} and ${t}.first_page <= ${last}
    and exists (select 1 from json_each(${t}.pages) r, json_each(${JSON.stringify(pages)}) w
    where r.value ->> 0 <= w.value ->> 1 and r.value ->> 1 >= w.value ->> 0)`;
};

// Historical credit waits. Only unsent, unbilled jobs may leave this queue once
// cloud transcription is authorized. Keep the sentinel for existing archives.
export const UNTIL_CREDITS = new Date(8_640_000_000_000_000);
export const waitsForCredits = (j = "transcription_jobs") =>
  sql.raw(
    `${j}.state = 'queued' and ${j}.next_attempt_at = ${UNTIL_CREDITS.getTime()}`
  );

// One row per press transcribed at once, as it was written before PR 595 cut the press and its route: no writer
// since; a later migration drops the table.
export const quickTranscriptions = sqliteTable(
  "quick_transcriptions",
  {
    // At the base Scribe rate, keyterms included, as `transcription_jobs.billable_seconds`.
    billableSeconds: real("billable_seconds").notNull(),
    createdAt,
    durationSeconds: real("duration_seconds").notNull(),
    id: uuid("id").primaryKey().$defaultFn(newId),
  },
  (t) => [index("quick_transcriptions_created_at").on(t.createdAt)]
);

// Words the owner wants spelled right; sent to the provider as keyterms.
export const vocabulary = sqliteTable("vocabulary", {
  createdAt,
  term: text("term").primaryKey(),
});
