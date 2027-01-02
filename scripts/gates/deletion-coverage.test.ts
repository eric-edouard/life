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
  "people-inferred.jsonl": {
    file: "memory/needs-owner/owner-request-sentences.ts",
    mechanism: "atRead",
    why: "drops evidence quotes whose unit is gone or whose quote no longer stands in its reached unit (`deletedQuotesOf`, also called by `memory/reads/changes.ts` and `host/agents/registered-agents.ts`); hides guess cards, descriptions and agent rows when all evidence is gone",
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
    why: "summaries of gone or cut turns and deleted conversations are dropped, by the deletion's days when the voice store can't be asked (`isMadeBeforeDeletionOn`), as are arrival appointments and day records; the voice namings hold who spoke, no words; mention replies are the `mentions` gap",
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
  "supersessions.jsonl": {
    file: "memory/index/memory-reads.ts",
    mechanism: "atRead",
    why: "blanks `why` in `hydrateObservationsInDb` (including `extraObs`) when either observation is deleted via `whyNow`; `memory/matters/matters.ts` does the same for local retirements and `memory/reads/changes.ts` for feed items",
  },
  "told-life.jsonl": {
    file: "memory/units/sources.ts",
    mechanism: "atRead",
    why: "read through `deletedReadOf` / `deletedEventsOf` like every chat source",
  },
  "unresolved.jsonl": {
    file: "memory/people/read-people.ts",
    mechanism: "atRead",
    why: "drops unresolved rows whose unit or observation is gone (`isGone`/`isDeleted`) or, without an observation, whose unit was reached (`readReachedUnits`); fails closed when there is no index",
  },
  "verdicts.jsonl": {
    file: "memory/units/unit-verdicts.ts",
    mechanism: "atRead",
    why: "`readVerdicts` drops deleted units and `oldHashes` (and `memory/reads/read-area-page.ts` excludes them from `unit_topics` in SQL before reindex); `readVerdictsRaw` stays unfiltered for cache checks in `episodes.ts` and `observations/extract.ts`",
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
  mentions: {
    file: "memory/people/mentions.ts",
    mechanism: "atRead",
    why: "drops mentions whose unit is deleted (`isGone`) or whose whole `line` (falling back to `quote` when empty) no longer stands in its reached unit (`deletedQuotesOf`)",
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

/** Stored text shown again that lives outside `memory-writers.json` and `DERIVED_STORES`. */
const EXTRA_TEXT: Record<string, Coverage> = {
  "first-message": {
    file: "host/life-thread/first-message-records.ts",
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
  const listed = { ...MEMORY_COVERAGE, ...DERIVED_COVERAGE };
  expect(unlistedOf([...writers, ...derived], listed)).toEqual([]);
  // Stale entries fail too.
  expect(
    Object.keys(listed).filter((k) => ![...writers, ...derived].includes(k))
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
