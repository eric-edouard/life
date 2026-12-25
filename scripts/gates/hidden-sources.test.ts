import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

// The sources he hides from memory (`memory.hiddenSources`, his ruling of 21 Dec 2026: "hide it from memory
// everywhere, keep the raw archive, reversible") leave memory at its read doors alone (`.claude/rules/memory.md`,
// "Hidden sources"). This gate lists those doors, and every other SQL reader of units, passages and episodes with why
// it stays raw: a new reader fails here until it is filed as a door (filtering) or as raw (a writer, a builder's
// digest, capture). Capture's and the writers' own modules never import the filter.

const SRC = join(import.meta.dir, "../../apps/server/src");

/** The filter's modules. */
const FILTERS = [
  "memory/corrections/hidden-sources",
  "memory/index/hidden-source-reads",
  "memory/matters/matter-hidden-sources",
];

/** Memory's read doors: each applies the filter. */
const DOORS: Record<string, string> = {
  "agent-service/assignments/packet-records.ts":
    "the agent packet's and a resumed wake's fact line",
  "host/matters/matter-rows.ts": "matter rows' cache key",
  "host/messaging/latest-messages.ts":
    "the main session's latest chat messages digest",
  "host/setup/settings-view.ts": "read_settings' fact line",
  "host/status/activity-page.ts": "Activity's lines, cards and task names",
  "host/status/host-activity.ts": "what came in, per source",
  "memory/matters/matter-titles.ts": "a task's name in Life's window",
  "memory/observer/owner-step-look.ts": "the night's look at owner steps",
  "memory/needs-owner/matter-list.ts":
    "read_matters, read_matter, auto-assignment",
  "memory/reads/changes.ts": "read_observation, read_memory_changes",
  "memory/reads/learned-skills.ts":
    "learned situational skills: excludes hidden-source evidence at read time",
  "memory/lookups/find-refs.ts":
    "fetch: units, episodes, observations, matters",
  "memory/reads/matter-thread.ts": "a matter's thread",
  "memory/lookups/read-appointments.ts":
    "an appointment's matter (its card's source observation stays raw: pending cards stay, a stated limit)",
  "memory/lookups/read-open-items.ts":
    "read_day's due and done: the matter book",
  "memory/reads/read-area-page.ts": "topics by area",
  "memory/reads/read-day.ts": "read_day: units, episodes, facts",
  "memory/reads/read-person-page.ts": "a person's held units and episodes",
  "memory/people/person-units.ts": "a person's newest units",
  "memory/search/index-rows.ts": "page observation lines (latest)",
  "memory/search/named-by-life.ts": "names Life gave voices, at every door",
  "memory/search/screen-words-read.ts": "search and fetch: his screen's words",
  "memory/search/search.ts": "search: units, observations, episodes",
  "memory/units/passages.ts": "search's chat and mail passages",
};

/** SQL readers of units, passages, episodes and observations that stay raw, and why. */
const RAW: Record<string, string> = {
  "memory/index/memory-reads.ts":
    "raw unit and episode lines for writers, deletions and builders' digests",
  "memory/index/memory-episode-reads.ts":
    "raw episode lines, split from memory-reads.ts: writers and builders read them raw, doors (read-day, search, a matter's thread) filter",
  "memory/index/memory-store.ts": "the JSONL mirror's writer",
  "memory/people/contact-people-writer.ts": "a writer",
  "memory/people/titled-chats.ts": "chat titles: the archive's chat reads",
  "memory/reads/past-events.ts":
    "the Past calendar's projection, an output writer",
  "memory/reads/memory-holdings.ts":
    "what memory holds per source for Your data: a hidden source stays listed with its holdings so Show is one tap",
  "memory/lookups/payment-evidence.ts":
    "a payment card's safety check reads its evidence raw (pending cards stay, a stated limit)",
  "memory/reads/source-use.ts": "per-source counts for the nightly report",
  "memory/search/episode-index-sync.ts":
    "the searched-episodes projection sync",
  "memory/search/index-dirty.ts": "the index's dirty set",
  "memory/search/index-writer.ts": "the index writer",
  "memory/units/coverage.ts": "capture coverage",
  "memory/units/passage-writer.ts": "the passage writer",
  "memory/units/read-units.ts":
    "units by id for writers, deletions and fetch (fetch filters at find-refs)",
};

/** Readers of the whole matter book that stay raw, and why: none shows a step's words. */
const RAW_MATTER_BOOKS: Record<string, string> = {
  "agent-service/owner-requests/owner-request-home.ts":
    "routes an assignment's card to its matter: the agent service's own bookkeeping",
  "host/life-thread/life-thread.ts":
    "a card's matter icon and status by id, on cards he already holds",
  "memory/reads/instructions-view.ts":
    "the names of his own instructions' matter scopes",
};

/** Capture, deletions and writers: never the filter. */
const NEVER = [
  "memory/corrections/corrections.ts",
  "memory/corrections/deletions.ts",
  "memory/delete-from-memory.ts",
  "memory/units/unit-writer.ts",
  "memory/units/gather.ts",
  "memory/units/passage-writer.ts",
  "memory/episodes/episodes.ts",
  "memory/observations/extract.ts",
  "memory/pages/situations.ts",
  "memory/pages/pages.ts",
  "personal/personas.ts",
  "personal/histories.ts",
  "memory/communication-styles/communication-styles.ts",
  ...Object.keys(RAW_MATTER_BOOKS),
];

const SQL_READ =
  /\b(?:from|join)\s+(?:units|unit_lines|passages|episode_units|episode_lines|observations)\b/i;

const sources = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(
      (e) =>
        e.isFile() && e.name.endsWith(".ts") && !e.name.endsWith(".test.ts")
    )
    .map((e) => relative(SRC, join(e.parentPath, e.name)));

const all = sources(SRC);
const text = (file: string) => readFileSync(join(SRC, file), "utf8");
const usesFilter = (file: string) =>
  FILTERS.some((f) => text(file).includes(`${f.split("/").at(-1)}"`));
const isFilter = (file: string) => FILTERS.some((f) => file === `${f}.ts`);

test("hidden-sources: every read door applies the filter", () => {
  const missing = Object.keys(DOORS).filter(
    (f) => !(all.includes(f) && usesFilter(f))
  );
  expect(missing).toEqual([]);
});

test("hidden-sources: every SQL reader of units, passages, episodes or observations is a door or filed raw", () => {
  const unfiled = all.filter(
    (f) => !isFilter(f) && SQL_READ.test(text(f)) && !(f in DOORS || f in RAW)
  );
  expect(unfiled).toEqual([]);
  const stale = Object.keys(RAW).filter(
    (f) => !(all.includes(f) && SQL_READ.test(text(f)))
  );
  expect(stale).toEqual([]);
});

test("hidden-sources: capture, deletions, writers and builders never filter", () => {
  expect(NEVER.filter((f) => all.includes(f) && usesFilter(f))).toEqual([]);
  expect(NEVER.filter((f) => !all.includes(f))).toEqual([]);
});
