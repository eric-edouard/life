import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { DERIVED_STORES } from "@life/server/src/memory/derived-stores";
import { z } from "zod";

// Every stored text that can be shown again must declare how it honours a deletion, or why it needs none.
// Inventory comes directly from `memory-writers.json` and `DERIVED_STORES`, never a second hand list.

const SRC = join(import.meta.dir, "../../apps/server/src");
const WRITERS_JSON = join(import.meta.dir, "memory-writers.json");
const DELETE_DOOR = "memory/delete-from-memory.ts";

type Mechanism = "atRead" | "byTime" | "hiddenByKey" | "none";

interface Coverage {
  file?: string;
  mechanism: Mechanism;
  why: string;
}

const MECHANISM_CALL: Record<Exclude<Mechanism, "none">, RegExp> = {
  atRead:
    /\b(?:isGone|isCut|isDeleted|isHiddenByDeletion|isObservationDeleted|deletedEventsOf|deletedWordsOf|deletedReadOf|chatMessagesShownOf|withoutDeleted|isDeletedOrCut)\s*\(/,
  byTime: /\bhasDeletedSince\s*\(/,
  hiddenByKey: /\bisHiddenUntilRedone\s*\(/,
};

/** Stores in `memory-writers.json` (keyed by `stored`) and how their real reader honours deletions. */
const MEMORY_COVERAGE: Record<string, Coverage> = {
  "appointment-events.jsonl": {
    mechanism: "none",
    why: "ids, refs and times of appointments only, no message words",
  },
  "appointments.json": {
    file: "memory/appointments/appointments.ts",
    mechanism: "atRead",
    why: "drops appointments whose source facts or refs are deleted",
  },
  "closeness.jsonl": {
    mechanism: "none",
    why: "levels and a reason, both judged from counts alone, never from words",
  },
  "communication-styles/*": {
    file: "memory/communication-styles/communication-style-read.ts",
    mechanism: "hiddenByKey",
    why: "hides styles shown deleted words until redone (`shownKeyOf.communicationStyle`)",
  },
  "corrections.jsonl": {
    mechanism: "none",
    why: "the deletion and correction log itself",
  },
  "episodes/*": {
    file: "memory/reads/read-day.ts",
    mechanism: "hiddenByKey",
    why: "hides episodes shown deleted words until redone (`shownKeyOf.episode`)",
  },
  "extracted.jsonl": {
    mechanism: "none",
    why: "unit extraction bookkeeping ids/hashes only, no message words",
  },
  "files.jsonl": {
    file: "memory/units/read-files.ts",
    mechanism: "atRead",
    why: "checks `isGone(fileRefOf(ref), d)` before returning file descriptions",
  },
  "histories/*": {
    file: "personal/histories.ts",
    mechanism: "hiddenByKey",
    why: "hides month and story histories shown deleted words until redone",
  },
  "icon-picks.jsonl": {
    mechanism: "none",
    why: "a pick and its short line are found only by the digest of the exact text of a matter or card still shown",
  },
  "imported.jsonl": {
    mechanism: "none",
    why: "whether a conversation is kept; its `why` is read by nothing",
  },
  "instructions.jsonl": {
    file: "memory/matters/instructions.ts",
    mechanism: "atRead",
    why: "filters deleted instruction ids with `isGone(i.id, d)`",
  },
  "learned-skills.jsonl": {
    file: "memory/reads/learned-skills.ts",
    mechanism: "atRead",
    why: "excludes deleted evidence refs at read time",
  },
  "ledger.jsonl": {
    file: "host/agents/action-log.ts",
    mechanism: "atRead",
    why: "his quoted words and an entry's titles are listed only when neither is gone or cut",
  },
  "matter-log.jsonl": {
    file: "memory/matters/matter-index.ts",
    mechanism: "atRead",
    why: "applies `isGone` and `isCut` when folding matters from the log",
  },
  "observations/*": {
    file: "memory/reads/read-day.ts",
    mechanism: "atRead",
    why: "filters deleted observations with `isDeleted(f, deleted)`",
  },
  "pages/rejects.json": {
    mechanism: "none",
    why: "diagnostic output of rejected page lines, never shown to users or models",
  },
  "people-contacts.jsonl": {
    mechanism: "none",
    why: "snapshot of Contacts app entries, not captured messages",
  },
  "personas/*": {
    file: "personal/personas.ts",
    mechanism: "hiddenByKey",
    why: "hides personas shown deleted words until redone",
  },
  "plugin-sources.jsonl": {
    mechanism: "none",
    why: "plugin source metadata (name, kind, label) only, no content",
  },
  "project-situations/*": {
    file: "memory/pages/situation-parts.ts",
    mechanism: "hiddenByKey",
    why: "reads stored project situations through `readStoredSituation` (`isHiddenUntilRedone`)",
  },
  "publications.jsonl": {
    mechanism: "none",
    why: "coverage metadata (days and source names) only, no content",
  },
  "read-replies/*": {
    file: "memory/people/conversation-summaries.ts",
    mechanism: "atRead",
    why: "summaries of gone or cut turns are dropped, as are arrival appointments and day records; the voice namings hold who spoke, no words; mention replies are the `mentions` gap",
  },
  "requests-for-owner.jsonl": {
    file: "memory/needs-owner/owner-request-model.ts",
    mechanism: "atRead",
    why: "filters cards via `isHiddenByDeletion` (and `visibleCardsOf` in packets)",
  },
  "situations/*": {
    file: "memory/pages/situations.ts",
    mechanism: "hiddenByKey",
    why: "hides situations shown deleted words until redone",
  },
  "state:passages.sqlite": {
    file: "memory/units/passages.ts",
    mechanism: "atRead",
    why: "filters deleted units and cut messages with `isGone`/`isCut`",
  },
  "state:period-cursors.sqlite": {
    mechanism: "none",
    why: "incremental cursor and day-cell bookkeeping only, no content shown",
  },
  "told-life.jsonl": {
    file: "memory/units/sources.ts",
    mechanism: "atRead",
    why: "read through `deletedReadOf` / `deletedEventsOf` like every chat source",
  },
  "zones.jsonl": {
    mechanism: "none",
    why: "phone timezone stamps only, no content",
  },
};

/** Stores in `DERIVED_STORES` (keyed by `name`) and how their real reader honours deletions. */
const DERIVED_COVERAGE: Record<string, Coverage> = {
  "chat-search": {
    file: "memory/search/chat-search-index.ts",
    mechanism: "atRead",
    why: "applies `chatMessagesShownOf` on every pass and returns only un-deleted hits",
  },
  "exchange-counts": {
    mechanism: "none",
    why: "numeric exchange counts and timestamps only, no message words",
  },
  index: {
    file: "memory/search/search.ts",
    mechanism: "atRead",
    why: "filters index rows with `isGone`, `isCut` and `isDeleted`",
  },
  "matter-index": {
    file: "memory/matters/matter-index.ts",
    mechanism: "atRead",
    why: "tracks log refs and applies `isGone`/`isCut` on read",
  },
  passages: {
    file: "memory/units/passages.ts",
    mechanism: "atRead",
    why: "filters passages with `isGone`/`isCut`",
  },
  "period-cursors": {
    mechanism: "none",
    why: "incremental cursor bookkeeping only, no content shown",
  },
  "recorded-days": {
    mechanism: "none",
    why: "local date strings only, no content",
  },
  "screen-words-search": {
    file: "memory/search/screen-words-read.ts",
    mechanism: "atRead",
    why: "drops deleted/cut rows with `isGone` and `cutsOn`",
  },
  "skill-selections": {
    mechanism: "none",
    why: "learned skill id selections only; skill text is filtered by `readLearnedSkills`",
  },
  vectors: {
    file: "memory/search/search.ts",
    mechanism: "atRead",
    why: "vector search hits are filtered against `isGone` and `isDeleted`",
  },
};

/**
 * Known gaps: stored text that currently ignores deletions. Listed separately so it is never
 * misreported as covered, and stays visible until fixed.
 */
const KNOWN_GAPS: Record<string, string> = {
  "people-inferred.jsonl":
    "memory/needs-owner/owner-request-model.ts shows an `evidence` quote on a guessed person's card without checking its unit; only memory/reads/changes.ts drops quotes of deleted units, and `name` and `relation` stay",
  "supersessions.jsonl":
    "memory/reads/changes.ts blanks the `why` of a deleted observation; memory/matters/matters.ts passes it on unchecked",
  "unresolved.jsonl":
    "memory/people/read-people.ts reads each `nameAsWritten` without checking whether its unit is deleted",
  "verdicts.jsonl":
    "memory/pages/pages.ts and memory/reads/read-area-page.ts count the `topics` of units without checking whether they are deleted",
  mentions:
    "memory/people/mentions.ts reads stored `quote` and `line` (full message text) without filtering deleted units (`isGone`) or message cuts",
};

/** Stored text shown again that lives outside `memory-writers.json` and `DERIVED_STORES`. */
const EXTRA_TEXT: Record<string, Coverage> = {
  "first-message": {
    file: "host/life-thread/first-message.ts",
    mechanism: "byTime",
    why: "drops cached first message after any deletion (`hasDeletedSince`)",
  },
  pages: {
    file: "memory/search/index-rows.ts",
    mechanism: "atRead",
    why: "drops page lines citing deleted observations via `pageTextNow` (`isGone`/`isDeleted`)",
  },
  "visuals/matters": {
    file: "memory/pages/matter-briefing-pass.ts",
    mechanism: "byTime",
    why: "drops cached matter briefing after any deletion (`hasDeletedSince`)",
  },
  "visuals/people": {
    file: "memory/pages/person-now-pass.ts",
    mechanism: "byTime",
    why: "drops cached person-now page after any deletion (`hasDeletedSince`)",
  },
  "visuals/portraits": {
    file: "memory/pages/person-portrait-pass.ts",
    mechanism: "byTime",
    why: "drops cached portrait after any deletion (`hasDeletedSince`)",
  },
};

const readSrc = (rel: string) => readFileSync(join(SRC, rel), "utf8");

const unlistedOf = (
  names: readonly string[],
  classified: Readonly<Record<string, unknown>>
) => names.filter((n) => !(n in classified));

const isCommunicationStylesReached = (doorText: string) =>
  /\breadStylesHolding\s*\(/.test(doorText);

const WritersFile = z.array(z.object({ stored: z.string() }));

const writersInventory = (): string[] =>
  WritersFile.parse(JSON.parse(readFileSync(WRITERS_JSON, "utf8"))).map(
    (r) => r.stored
  );

const derivedInventory = (): string[] => DERIVED_STORES.map((s) => s.name);

const checkCoverage = (entries: Record<string, Coverage>): string[] => {
  const problems: string[] = [];
  for (const [name, c] of Object.entries(entries)) {
    if (c.mechanism === "none") {
      continue;
    }
    if (c.file === undefined || !existsSync(join(SRC, c.file))) {
      problems.push(`${name}: missing reader file ${c.file ?? "(none)"}`);
      continue;
    }
    if (!MECHANISM_CALL[c.mechanism].test(readSrc(c.file))) {
      problems.push(
        `${name}: ${c.file} does not call ${c.mechanism}'s function`
      );
    }
  }
  return problems;
};

test("deletion-coverage: every store in memory-writers.json and DERIVED_STORES is classified", () => {
  const writers = writersInventory();
  const derived = derivedInventory();
  const listed = { ...MEMORY_COVERAGE, ...DERIVED_COVERAGE, ...KNOWN_GAPS };
  expect(unlistedOf([...writers, ...derived], listed)).toEqual([]);
  // Stale entries fail too, and a known gap is never also claimed as covered.
  expect(
    Object.keys(listed).filter((k) => ![...writers, ...derived].includes(k))
  ).toEqual([]);
  expect(
    Object.keys(KNOWN_GAPS).filter(
      (k) => k in MEMORY_COVERAGE || k in DERIVED_COVERAGE
    )
  ).toEqual([]);
});

test("deletion-coverage: every covered store and extra shown text calls its declared mechanism", () => {
  expect(checkCoverage(MEMORY_COVERAGE)).toEqual([]);
  expect(checkCoverage(DERIVED_COVERAGE)).toEqual([]);
  expect(checkCoverage(EXTRA_TEXT)).toEqual([]);
});

test("deletion-coverage: delete-from-memory reaches communication styles", () => {
  expect(isCommunicationStylesReached(readSrc(DELETE_DOOR))).toBe(true);
});

test("deletion-coverage: unlisted store and dropped communication-style reach both fail", () => {
  expect(unlistedOf(["brand-new-store.jsonl"], MEMORY_COVERAGE)).toEqual([
    "brand-new-store.jsonl",
  ]);
  const withoutStyles = readSrc(DELETE_DOOR).replaceAll(
    "readStylesHolding(",
    "removed_("
  );
  expect(isCommunicationStylesReached(withoutStyles)).toBe(false);
});
