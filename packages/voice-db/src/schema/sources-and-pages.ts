// The audio sources, the raw pages a thin phone stores, their labeled pieces and timeline spans, and
// the raw backup.
import { clock } from "@life/server/src/core/clock";
import type { SQLWrapper } from "drizzle-orm";
import { sql } from "drizzle-orm";
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core";

import { boolean, createdAt, instant, json, updatedAt } from "./columns";

// One stream of audio: a Pendant (its store's deviceID), an old-app recording (`import:<id>`) or a computer's calls
// (`computer:<id>`, `isComputer`).
export const sources = sqliteTable("sources", {
  createdAt,
  // What changed since the last regroup, as one capture range: set with the change, cleared by the
  // regroup that covered it, so a regroup that failed runs again on the tick (grouping.ts).
  dirtyFrom: instant("dirty_from"),
  dirtyTo: instant("dirty_to"),
  // When the cutover (Oct 14) handed this source over; null before. `alreadyBought` (cutter.ts)
  // reads it so old audio is never bought twice.
  handedOverAt: instant("handed_over_at"),
  // The capture time of the phone's durable, analyzed, contiguous page prefix; only moves forward.
  heardThrough: instant("heard_through"),
  id: text("id").primaryKey(),
  // A raw-page source's first page not cut into fragments yet (page-processing.ts); null for the
  // iPhone's sources, whose phone keeps its own cursor.
  pagesCutFrom: integer("pages_cut_from"),
  // Every kept second before it is in a fragment the server holds; equal to heard-through when
  // nothing waits (cutter.ts). One writer per source: the iPhone's timeline (PUT
  // /sources/{id}/timeline) for its sources, the server's page processing for raw-page sources;
  // heard-through likewise.
  sentThrough: instant("sent_through"),
  updatedAt,
});

// A raw page as the phone stored it (pages.ts, docs/sync.md "Raw pages from a thin phone"): a
// thin phone's durable copy, byte for byte. Its bytes are `length` bytes at `offset` in the batch
// object the phone sent it in. An index keeps its first bytes: other bytes there are refused (409).
// Labeled and cut into speech fragments by page-processing.ts.
export const rawPages = sqliteTable(
  "raw_pages",
  {
    codec: text("codec", { enum: ["computer", "limitless", "omi"] }).notNull(),
    // In a labeled piece (`page_pieces`) or read with no audio (page-processing.ts). An unlabeled
    // page below a labeled one came late, and is labeled on its own.
    labeled: boolean("labeled").notNull().default(false),
    length: integer("length").notNull(),
    objectKey: text("object_key").notNull(),
    offset: integer("offset").notNull(),
    // The phone's store index: its flash life's band (`FlashLife`, 2^40 each) plus the device's.
    pageIndex: integer("page_index").notNull(),
    receivedAt: instant("received_at").notNull().$defaultFn(clock),
    sha256: text("sha256").notNull(),
    sourceId: text("source_id").notNull(),
    // Its sender's placement in capture time: where a computer's page plays, and a Limitless page the phone placed
    // (page-labels.ts); null for one placed from its own stamp, as every Omi record is.
    startAt: instant("start_at"),
  },
  (t) => [
    primaryKey({ columns: [t.sourceId, t.pageIndex] }),
    // The pages labeled or not, by index: the next to label, late ones, and the highest labeled
    // (a max read off its end).
    index("raw_pages_labeled").on(t.sourceId, t.labeled, t.pageIndex),
    // When a source last sent pages (page-processing.ts, heard-through).
    index("raw_pages_received").on(t.sourceId, t.receivedAt),
    // `hasRawPages`: whether a source has pages of a processed codec.
    index("raw_pages_codec").on(t.sourceId, t.codec),
  ]
);

// The codecs whose pages the server labels and cuts (page-labels.ts). An iPhone sends no raw pages, so its sources
// stay its phone's: nothing here writes them.
export const PROCESSED_CODECS = ["computer", "limitless", "omi"] as const;
// A source whose raw pages the server processes: it labels and cuts them, and writes its
// heard-through and sent-through. The one page-source predicate; `id` names the source,
// `sources.id` by default.
export const hasRawPages = (id: SQLWrapper = sources.id) =>
  sql`exists (select 1 from raw_pages p where p.source_id = ${id} and p.codec in (${sql.join(
    PROCESSED_CODECS.map((c) => sql`${c}`),
    sql`, `
  )}))`;

// A labeled stretch of a raw-page source (page-processing.ts), the server's playback sidecar: whole
// pages of one capture span, at most about 10 minutes, and the speech Silero heard in it. Its
// pages play from `startAt` back to back as their stamps say (`page-rules.ts` `placePages`).
export const pagePieces = sqliteTable(
  "page_pieces",
  {
    // Where the energy detector heard sound (`EnergyDetector`, -50 dB a second), epoch ms.
    audible: json("audible").$type<[number, number][]>().notNull().default([]),
    // Why its span starts apart from the one before (`BreakReason`); empty when it goes on from
    // the piece before, or begins the source. A piece that begins a span carries them.
    breaks: json("breaks").$type<string[]>().notNull().default([]),
    endAt: instant("end_at").notNull(),
    firstPage: integer("first_page").notNull(),
    lastPage: integer("last_page").notNull(),
    sourceId: text("source_id").notNull(),
    // Its timeline span, by the span's first page: set when the piece is made (the piece it goes on
    // from, or its own first page for a new span or a late batch), never derived from breaks.
    spanFirst: integer("span_first").notNull(),
    speech: json("speech").$type<[number, number][]>().notNull(),
    startAt: instant("start_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.sourceId, t.firstPage] }),
    // The pieces from a page on, and those near a time: windows read the archive's end.
    index("page_pieces_last").on(t.sourceId, t.lastPage),
    index("page_pieces_end").on(t.sourceId, t.endAt),
    index("page_pieces_span").on(t.sourceId, t.spanFirst),
  ]
);

// A computer's sound (calls, both sides in one track): its own kind of source, never a Pendant. It overlaps a Pendant
// in the same room, so whatever places turns, quiet ranges or paid audio by time asks which of the two it reads.
export const isComputer = (sourceId: string | null | undefined) =>
  sourceId?.startsWith("computer:") ?? false;
// `isComputer` of a source id column, in raw SQL; by range, so an index on it can seek.
export const isComputerSql = (sourceId: string) =>
  `${sourceId} >= 'computer:' and ${sourceId} < 'computer;'`;

// A recorder of its own: a computer, or one Omi an Android phone copies (`android-omi-<its address>`). It may record while
// another does, so its audio, turns and conversations are its own: none covers, holds or joins another's. All other
// sources share one timeline.
export const isOwnRecorder = (sourceId: string | null | undefined) =>
  isComputer(sourceId) || (sourceId?.startsWith("android-omi-") ?? false);
// `isOwnRecorder` of a source id column, in raw SQL; by ranges, so an index on it can seek.
export const isOwnRecorderSql = (sourceId: string) =>
  `(${isComputerSql(sourceId)} or ${sourceId} >= 'android-omi-' and ${sourceId} < 'android-omi.')`;
// The recorder of its own a source id column names, else null.
export const ownRecorderOfSql = (sourceId: string) =>
  `case when ${isOwnRecorderSql(sourceId)} then ${sourceId} end`;

// A source that is a Pendant: not an old-app recording (`import:<id>`), nor a computer.
export const isPendant = sql`(${sources.id} not like 'import:%' and ${sources.id} not like 'computer:%')`;

// What the phone knows of a run of pages, for grouping: speech, audible and unanalyzed intervals,
// breaks and pauses, in capture time. A clock change sends the span again and replaces it.
export const timelineSpans = sqliteTable(
  "timeline_spans",
  {
    endAt: instant("end_at").notNull(),
    facts: json("facts").$type<TimelineFacts>().notNull(),
    firstPage: integer("first_page").notNull(),
    sourceId: text("source_id").notNull(),
    startAt: instant("start_at").notNull(),
    updatedAt,
  },
  (t) => [
    primaryKey({ columns: [t.sourceId, t.firstPage] }),
    index("timeline_spans_start_at").on(t.startAt),
    // A regroup reads what ends after its cut: without it, every span the source ever sent.
    index("timeline_spans_source_end").on(t.sourceId, t.endAt),
  ]
);

export interface TimelineFacts {
  audible: [string, string][];
  breaks: { at: string; kind: string }[];
  pauses: { at: string }[];
  speech: [string, string][];
  unanalyzed: [string, string][];
}

// The raw backup in the bucket (backup.ts; docs/sync.md, "Who owns what"): each pack once, by content, and the phone's
// last source.sqlite snapshots (name = their UTC date). Nothing reads these but a restore. Beside
// them, one row for the latest restic snapshot (restic.ts), its columns read differently: `key`
// `restic/<snapshot id>`, `sha256` the snapshot id, `name` the Mac's local date it was taken,
// `bytes` what it added to the repository, `sourceId` "server", `createdAt` when it was taken.
export const backupFiles = sqliteTable(
  "backup_files",
  {
    bytes: integer("bytes").notNull(),
    // Permanent restic snapshot ID (`--tag cold-packs`) holding this raw pack before local pruning.
    coldSnapshotId: text("cold_snapshot_id"),
    createdAt,
    key: text("key").primaryKey(),
    kind: text("kind", {
      enum: ["pack", "source_db", "archive", "restic"],
    }).notNull(),
    name: text("name").notNull(),
    // When the local raw pack file was removed after permanent cold-pack snapshot verification.
    prunedAt: instant("pruned_at"),
    sha256: text("sha256").notNull(),
    sourceId: text("source_id").notNull(),
  },
  (t) => [
    index("backup_files_source").on(t.sourceId, t.kind),
    index("backup_files_pack_prune_due")
      .on(t.createdAt)
      .where(sql`${t.kind} = 'pack' and ${t.prunedAt} is null`),
  ]
);
