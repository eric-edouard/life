import { z } from "zod";

import { SourceName } from "../core/source-name";
import { ContentHash, isoDate, isoDateTime, UnitId } from "./fields";

// Memory's units (memory/units/, docs/SCHEMA.md); each record is one file (`verdict.ts`, `file-entry.ts`, `zone.ts`,
// `memory-label.ts`). Every record carries schemaVersion and, when a model judged it, the model and prompt version.

/** What a unit or observation is (owner's decision, 11 Oct). Owner-facing names: docs/SCHEMA.md, "Words used below". */
export const MemoryType = z.enum([
  "to_do",
  "promise",
  "waiting_on_someone",
  "choice",
  "about_a_person",
  "preference",
  "idea",
  "news",
  "nothing",
]);

export type MemoryType = z.infer<typeof MemoryType>;

/** What kind of recording a voice unit is (decision 6: the fast-tier model tags it). */
export const RecordingKind = z.enum([
  "conversation",
  "small-talk",
  "media",
  "dictation",
  "customer",
]);

/**
 * The importance policy: the importance from which a unit is kept and its observations are shown. Extraction reads a kept unit
 * in full; pages and searches list its observations. The owner's labels (11 Oct): importance 1 was mostly noise to him, 2 and 3
 * mostly right. A importance-1 unit stays in units/ and verdicts.jsonl, searchable; it is read only with an episode that
 * holds a kept unit.
 */
export const KEEP_AT = 2;

/** The importance from which a unit is worth a searchable line, and is read with its episode. */
export const SEARCHABLE_AT = 1;

/** The top importance: what must not be missed (an open item, a to-do item the auto-add permission may make, a new fact the nightly email lists). */
export const TOP_AT = 3;

/** L1: one conversation-day, chat-day or mail thread-day (or one of the voice server's chapters, as stored). Refs, hashes and metadata; never raw text. */
export const Unit = z
  .object({
    date: isoDate,
    // The code rule that dropped the unit as obvious noise (units.ts RULES); absent when none did.
    drop: z.string().optional(),
    end: isoDateTime,
    hash: ContentHash,
    id: UnitId,
    // The conversation, chat or mail thread the unit belongs to.
    key: z.string(),
    // The refs of the lines he gave Life to keep (marks: a "hey Life" or an ask's span, a message to himself, a
    // `save_owner_words_to_memory` line); absent when none.
    marked: z.array(z.string()).optional(),
    // As the source names them, unresolved (unknown:<name or sender>, person:me): readers map them (`unitNow`, who.ts).
    people: z.array(z.string()),
    // Targets quoted by this unit's reactions; prospective metadata, never raw words.
    quotes: z.array(z.string()).optional(),
    // The voice server: the first and last turn's jobId:turnIndex@capturedAt (a chapter: conversation#chapter and its first turn's); chats: first and last message id; mail: message ids.
    refs: z.array(z.string()).min(1),
    schemaVersion: z.literal(1),
    source: SourceName,
    start: isoDateTime,
    stats: z
      .object({
        // Git only: lines added and removed that day, and other authors' commits by name (items counts all of them).
        added: z.int().min(0).optional(),
        chars: z.int().min(0),
        fromMe: z.int().min(0),
        items: z.int().min(0),
        others: z.record(z.string(), z.int().min(1)).optional(),
        removed: z.int().min(0).optional(),
      })
      .strict(),
    // A voice chapter's own summary, as stored (it makes the unit frozen, `isFrozen`); a repo-day's commit subjects.
    summary: z.string().optional(),
    title: z.string(),
  })
  .strict();

export type Unit = z.infer<typeof Unit>;
