// Conversations, their grouping edits and chapters, the summary runs, and the search index over them.
import { isNull, sql } from "drizzle-orm";
import {
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  sqliteView,
  text,
  unique,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

import {
  createdAt,
  instant,
  json,
  newId,
  updatedAt,
  uuid,
  vector,
} from "./columns";
import { isOwnRecorderSql, ownRecorderOfSql } from "./sources-and-pages";

// Rebuild (docs/sync.md).
export const conversationKinds = [
  "conversation",
  "dictation",
  "silent",
  "imported",
] as const;
export const waitingReasons = [
  "macAway",
  "creditsOut",
  "transcriptionOff",
  "phoneQuiet",
] as const;
// Where a conversation stands (conversation-state.ts); the phone adds only "Not uploaded yet".
export const conversationStates = [
  "uploaded",
  "transcribing",
  "transcribed",
  "summarized",
  "failed",
] as const;
export type ConversationState = (typeof conversationStates)[number];
export const ownerEditKinds = [
  "split",
  "merge",
  "undo",
  "dismissSplit",
] as const;
export const editSources = ["owner", "ai"] as const;

// Made by grouping (grouping.ts) from the phone's timeline facts and the words, or handed over
// once by the phone at the cutover (Oct 14); the id follows the anchor rule. Its words are the turns that
// start inside its range (transcript.ts). The owner's title is edited anywhere and the latest edit
// wins (titles.ts). Generated titles live on runs.
export const conversations = sqliteTable(
  "conversations",
  {
    captureEndedAt: instant("capture_ended_at").notNull(),
    captureStartedAt: instant("capture_started_at").notNull(),
    // Set once its end is 5 minutes behind the source's heard-through; after that only an edit or
    // late audio that touches it changes it.
    closedAt: instant("closed_at"),
    createdAt,
    id: uuid("id").primaryKey(),
    kind: text("kind", { enum: conversationKinds })
      .notNull()
      .default("conversation"),
    ownerTitle: text("owner_title"),
    // When the owner's title was last set or cleared; null before it was kept.
    ownerTitleAt: instant("owner_title_at"),
    // Merged or undone away (grouping), or left out of the phone's live set at the handover. The
    // row and its runs stay, as the spending ledger; everything that reads the archive skips it.
    retiredAt: instant("retired_at"),
    // The source grouping made it from, or the Pendant's for one handed over; null for an imported
    // recording, which stays as handed over (the phone plays its own file, by this id).
    sourceId: text("source_id"),
    // Where it stands, and why it waits (conversation-state.ts), logged when either changes.
    state: text("state", { enum: conversationStates })
      .notNull()
      .default("transcribed"),
    // The live conversation that now covers its anchor (or else its range).
    successorId: uuid("successor_id"),
    // What its last finished roll read: its turn keys and whether it was open (runs.ts). A
    // summary is due when its words differ from it; null: never read, so it is due.
    turnsFp: text("turns_fp"),
    updatedAt,
    waitingReason: text("waiting_reason", { enum: waitingReasons }),
    waitingSince: instant("waiting_since"),
  },
  (t) => [
    // Live conversations, newest first (runs.ts `dueConversations`, the naming queue's cold start).
    index("conversations_live_started")
      .on(t.captureStartedAt)
      .where(sql`${t.retiredAt} is null`),
  ]
);

export const live = isNull(conversations.retiredAt);

// Grouping is done with it: closed, or one grouping doesn't hold (imported, or from before
// sources). The one rule, for a row and, in SQL, for a conversation `c` by alias.
export const isSettled = (c: {
  closedAt: Date | null;
  kind: string;
  sourceId: string | null;
}) => c.closedAt !== null || c.sourceId === null || c.kind === "imported";
export const settled = (c = "c") =>
  sql.raw(
    `(${c}.closed_at is not null or ${c}.source_id is null or ${c}.kind = 'imported')`
  );

// How a conversation `c` relates to the rest, in raw SQL by alias. Two rules, for two questions:
// - its words are the turns `t` that start inside [start, end), of the same recorder (`isOwnRecorder`) or of none: each turn in
//   exactly one live conversation, so every reader shows a word once (`holdsTurn`);
// - a job `j` touches it when its capture range overlaps: a job not transcribed yet has no turns,
//   and its state still says what the conversation waits for (`touchesJob`).
const startsIn = (c: string, t: string) =>
  `${t}.start_at >= ${c}.capture_started_at and ${t}.start_at < ${c}.capture_ended_at`;
export const holdsTurn = (c = "c", t = "t") =>
  sql.raw(
    `${startsIn(c, t)}
      and case when ${isOwnRecorderSql(`${c}.source_id`)}
        then (${t}.job_id, ${c}.source_id) in (select id, source_id from transcription_jobs where ${isOwnRecorderSql("source_id")})
        else ${t}.job_id not in (select id from transcription_jobs where ${isOwnRecorderSql("source_id")}) end`
  );

// `holdsTurn` where the turn's job `j` is joined already: for the few turns of one job or one conversation, which
// never need the set of every such recorder's jobs.
export const holdsTurnOfJob = (c = "c", t = "t", j = "j") =>
  sql.raw(
    `${startsIn(c, t)} and (${ownRecorderOfSql(`${c}.source_id`)}) is (${ownRecorderOfSql(`${j}.source_id`)})`
  );

export const touchesJob = (c = "c", j = "j") =>
  sql.raw(
    `${j}.capture_start < ${c}.capture_ended_at and ${j}.capture_end > ${c}.capture_started_at`
  );

// The jobs each live conversation holds: those with a turn starting inside its range
// (`holdsTurn`). A job over a boundary is in both.
export const conversationJobs = sqliteView("conversation_jobs", {
  conversationId: uuid("conversation_id").notNull(),
  jobId: uuid("job_id").notNull(),
}).as(sql`
  select distinct c.id as conversation_id, t.job_id
  from conversations c
  join turns t on ${holdsTurn()}
  where c.retired_at is null`);

// Intelligence run lifecycle.
//   running  calls in flight on the Mac; a restart puts it back to waiting (index.ts)
//   valid    output stored and passed validation
//   invalid  output kept raw with its validation errors; a retry is explicit
//   failed   a call errored; whatever came back is kept; the next drain or request rolls again
//   waiting  for the Mac; it resumes where it stopped, its usable
//            answers kept in intelligence_calls
export const intelligenceStates = [
  "running",
  "valid",
  "invalid",
  "failed",
  "waiting",
] as const;
// claude-code and codex: the server runs the call on the owner's subscription. openrouter:
// runs through OpenRouter with zero data retention enforced. openai and anthropic are paid APIs,
// kept so old runs decode; nothing calls them any more.
export const intelligenceProviders = [
  "openai",
  "anthropic",
  "claude-code",
  "codex",
  "openrouter",
] as const;
export type IntelligenceProvider = (typeof intelligenceProviders)[number];

// What turn id N in a run means.
export interface TurnRef {
  capturedAt: string | null;
  jobId: string;
  turnIndex: number;
}

export interface RawCall {
  costUsd?: number;
  inputTokens: number;
  latencyMs: number;
  // Absent on historical calls; the run's provider and model describe those.
  model?: string;
  outputTokens: number;
  provider?: IntelligenceProvider;
  reasoningEffort?: string | null;
  stage: string;
  // Historical: why a paid API stopped early. Never set on the Mac.
  stopReason?: string | null;
  text: string;
  // The inclusive turn-id range this call read, when it read transcript text (prompt version 4 on).
  turns?: [number, number];
}

export interface Coverage {
  // rolling for every run since Oct 14; whole, windowed and reused are older runs'.
  mode: "whole" | "windowed" | "reused" | "rolling";
  turnCount: number;
  // The tail one roll read (intelligence.ts `requestRoll`), none when it only carried the chapters
  // before; its other chapters came from the run before. Each chapter's call reads its own turns
  // again (RawCall.turns).
  windows: [number, number][];
}

// The ledger of paid text generation.
export const intelligenceRuns = sqliteTable(
  "intelligence_runs",
  {
    conversationId: uuid("conversation_id").notNull(),
    costUsd: real("cost_usd"),
    coverage: json("coverage").$type<Coverage>(),
    createdAt,
    error: text("error"),
    id: uuid("id").primaryKey().$defaultFn(newId),
    inputTokens: integer("input_tokens").notNull().default(0),
    latencyMs: integer("latency_ms"),
    model: text("model").notNull(),
    outputTokens: integer("output_tokens").notNull().default(0),
    promptVersion: integer("prompt_version").notNull(),
    provider: text("provider", { enum: intelligenceProviders }).notNull(),
    raw: json("raw")
      .$type<RawCall[]>()
      .notNull()
      .$defaultFn(() => []),
    reasoningEffort: text("reasoning_effort"),
    result: json("result"),
    state: text("state", { enum: intelligenceStates })
      .notNull()
      .default("running"),
    turns: json("turns").$type<TurnRef[]>().notNull(),
    updatedAt,
    validationErrors: json("validation_errors")
      .$type<string[]>()
      .notNull()
      .default([]),
  },
  (t) => [
    index("intelligence_runs_conversation").on(t.conversationId, t.createdAt),
    index("intelligence_runs_created").on(t.createdAt),
    // At most one run in flight per conversation.
    uniqueIndex("intelligence_runs_one_running")
      .on(t.conversationId)
      .where(sql`state = 'running'`),
    // `GET /status/live` reads `max(updated_at) where state = 'valid'` without scanning large `raw`/`result`/`turns` blobs.
    index("intelligence_runs_valid_updated")
      .on(t.updatedAt)
      .where(sql`state = 'valid'`),
  ]
);

// Each usable answer of a run, as its raw call (intelligence.ts `execute`). A run cut off (the
// Mac gone, a deploy) resumes without asking those calls again. `key` hashes the call as sent,
// so a call whose input changed since is asked anew.
export const intelligenceCalls = sqliteTable(
  "intelligence_calls",
  {
    call: json("call").$type<RawCall>().notNull(),
    createdAt,
    key: text("key").notNull(),
    runId: uuid("run_id")
      .notNull()
      .references(() => intelligenceRuns.id, { onDelete: "cascade" }),
    stage: text("stage").notNull(),
  },
  (t) => [unique("intelligence_calls_once").on(t.runId, t.stage, t.key)]
);

// Transcripts are cut into passages of about 30 to 60 s of turns and embedded, so search
// can match by meaning. Derived data, rebuilt from transcripts, speaker assignments, people
// and the time map whenever those change (search.ts).

export const searchPassages = sqliteTable(
  "search_passages",
  {
    // Capture instants of the first turn's start and the last turn's end (null on old rows).
    capturedFrom: instant("captured_from"),
    capturedTo: instant("captured_to"),
    // Its nearest centroid among its model's `search_clusters`; null before the model's first training.
    cluster: integer("cluster"),
    conversationId: uuid("conversation_id").notNull(),
    createdAt,
    embedding: vector("embedding").notNull(),
    firstTurn: integer("first_turn").notNull(),
    id: uuid("id").primaryKey().$defaultFn(newId),
    // Its job: a passage never spans two.
    jobId: uuid("job_id").notNull(),
    languageCode: text("language_code").notNull(),
    lastTurn: integer("last_turn").notNull(),
    model: text("model").notNull(),
    // People the owner named among its speakers.
    personIds: json<string[]>("person_ids").notNull(),
    speakers: json<string[]>("speakers").notNull(),
    // "Speaker: words" lines: what is embedded and what keyword matching reads.
    text: text("text").notNull(),
    // sha256 of model and text: an unchanged passage keeps its embedding.
    textHash: text("text_hash").notNull(),
  },
  (t) => [
    index("search_passages_conversation").on(t.conversationId),
    index("search_passages_captured_from").on(t.capturedFrom),
    // Semantic candidates: a query reads its nearest clusters' passages (search-clusters.ts).
    index("search_passages_cluster").on(
      t.model,
      t.cluster,
      sql`${t.capturedFrom} desc`,
      t.id
    ),
    index("search_passages_model_captured").on(
      t.model,
      sql`${t.capturedFrom} desc`,
      t.id
    ),
    // Keyword candidates come from the FTS5 trigram table `search_text` (baseline migration).
  ]
);

/** Derived person membership: indexed filtering without scanning each passage's JSON. */
export const searchPassagePeople = sqliteTable(
  "search_passage_people",
  {
    passageId: uuid("passage_id")
      .notNull()
      .references(() => searchPassages.id, { onDelete: "cascade" }),
    personId: uuid("person_id").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.personId, t.passageId] }),
    index("search_passage_people_passage").on(t.passageId),
  ]
);

// Each model's search clusters: k-means centroids over its passages' embeddings (search-clusters.ts), trained when the
// model has none or its passage count doubled since; `passages` is the count they were trained on. Derived.
export const searchClusters = sqliteTable(
  "search_clusters",
  {
    centroid: vector("centroid").notNull(),
    id: integer("id").notNull(),
    model: text("model").notNull(),
    passages: integer("passages").notNull(),
  },
  (t) => [primaryKey({ columns: [t.model, t.id] })]
);

// When each conversation was last indexed, with which model, and the change log seq it read
// through. A change that touches it deletes the row, so it is indexed again (search.ts).
export const searchIndex = sqliteTable("search_index", {
  conversationId: uuid("conversation_id").primaryKey(),
  indexedAt: instant("indexed_at").notNull(),
  model: text("model").notNull(),
  seq: integer("seq"),
});

// Grouping edits from the owner (or the AI's confident splits), by client uuid so a replay is a
// no-op. Grouping applies them in edited order; an undone one is skipped.
export const ownerEdits = sqliteTable("owner_edits", {
  at: instant("at"),
  createdAt,
  editedAt: instant("edited_at").notNull(),
  // merge: the range it joins.
  from: instant("from"),
  id: uuid("id").primaryKey(),
  kind: text("kind", { enum: ownerEditKinds }).notNull(),
  source: text("source", { enum: editSources }).notNull().default("owner"),
  // undo: the edit it undoes.
  target: uuid("target"),
  to: instant("to"),
  undoneAt: instant("undone_at"),
});

// A chapter of a conversation, summarized as soon as it closes (rolling chapters).
export const chapters = sqliteTable(
  "chapters",
  {
    conversationId: uuid("conversation_id").notNull(),
    endAt: instant("end_at").notNull(),
    id: uuid("id").primaryKey().$defaultFn(newId),
    runId: uuid("run_id"),
    startAt: instant("start_at").notNull(),
    summarizedAt: instant("summarized_at"),
    // As the run wrote it, speaker tokens ({S2}) included; the feed renders it when read.
    summary: text("summary"),
    title: text("title"),
    updatedAt,
  },
  (t) => [index("chapters_conversation").on(t.conversationId)]
);
