import { join } from "node:path";

import { LIFE_STATE_DIR, OWNER_DATA_DIR } from "../../core/paths";

// Where memory lives: every path inside `memory/` and the derived folder, as constants and `xPath` functions.

export const MEMORY = join(OWNER_DATA_DIR, "memory");
export const EPISODES = join(MEMORY, "episodes");
export const OBSERVATIONS = join(MEMORY, "observations");
export const UNITS = join(MEMORY, "units");
export const EXTRACTED = join(MEMORY, "extracted.jsonl");
export const SUPERSESSIONS = join(MEMORY, "supersessions.jsonl");
export const LEDGER = join(MEMORY, "ledger.jsonl");
export const LEARNED_SKILLS = join(MEMORY, "learned-skills.jsonl");
export const ownerRequestsPath = (dataDir = OWNER_DATA_DIR) =>
  join(dataDir, "memory", "requests-for-owner.jsonl");
export const OWNER_REQUESTS = ownerRequestsPath();

/** Runs and the search index: generated, rebuildable, not in git. */
export const OUT = join(LIFE_STATE_DIR, "memory");
export const SKILL_SELECTIONS = join(OUT, "skill-selections.json");
export const LEARNED_SKILLS_STATE = join(OUT, "learned-skills-state.json");
export const VOICE_TRUTH_STAMP = join(LIFE_STATE_DIR, "voice-truth-stamp.json");

export const PAGES = join(MEMORY, "pages");

/** The kinds of page, each a folder under PAGES. */
export const PAGE_KINDS = ["people", "areas"] as const;

/** The file of a person's or an area's page. */
export const pagePath = (ref: string) =>
  ref.startsWith("person:")
    ? join(PAGES, "people", `${ref.slice("person:".length)}.md`)
    : join(PAGES, "areas", `${ref.slice("area:".length)}.md`);

/** Where things stand with him, each person with a page and each organization of his directory (`memory/pages/situations.ts`), one file each. */
export const SITUATIONS = join(MEMORY, "situations");

export const situationPath = (ref: string) =>
  join(SITUATIONS, `${ref.slice("person:".length)}.json`);

/** How he writes with each person with a page, chat and mail address (`memory/communication-styles/communication-style-read.ts`), one file each. */
export const COMMUNICATION_STYLES = join(MEMORY, "communication-styles");

/** The matters as versions (`matters/matter-store.ts`, latest live per id wins) and as events (`matters/matter-events.ts`, #2443). */
export const MATTER_LOG = join(MEMORY, "matter-log.jsonl");

/**
 * What each read of an exchange answered (`memory/people/read-replies.ts`), append-only, one file per month of the batch's
 * first message, read as an instant (UTC on purpose: a file's name never moves), so old history is never touched again.
 */
export const READ_REPLIES = join(MEMORY, "read-replies");

export const readReplyPath = (firstAt: string, dir = READ_REPLIES) =>
  join(dir, `${firstAt.slice(0, 7)}.jsonl`);

/** What each publication of units read: its days and sources (`publishUnits`, read by `coverage.ts`). Append-only. */
export const PUBLICATIONS = join(MEMORY, "publications.jsonl");

/** Each plugin source's last declared kind and label (`writeUnits`), read when a plugin is gone (`sources.ts`). Append-only. */
export const PLUGIN_SOURCES = join(MEMORY, "plugin-sources.jsonl");

export const UNRESOLVED = join(MEMORY, "unresolved.jsonl");

export const CORRECTIONS = join(MEMORY, "corrections.jsonl");

export const ZONES = join(MEMORY, "zones.jsonl");

export const INFERRED = join(MEMORY, "people-inferred.jsonl");

/** The people his Contacts name, appended by the night (`contact-people.ts`). */
export const CONTACT_PEOPLE = join(MEMORY, "people-contacts.jsonl");

export const CLOSENESS = join(MEMORY, "closeness.jsonl");

/** The appointments ahead of him (`memory/appointments/appointments.ts`), rewritten whole. */
export const APPOINTMENTS = join(MEMORY, "appointments.json");

/** The events the calendar sync wrote for them and those he removed (`host/outputs/appointments-calendar.ts`), append-only. */
export const APPOINTMENT_EVENTS = join(MEMORY, "appointment-events.jsonl");

export const IMPORTED = join(MEMORY, "imported.jsonl");

export const VERDICTS = join(MEMORY, "verdicts.jsonl");

export const FILES = join(MEMORY, "files.jsonl");

export const FACT_CHECKS = join(MEMORY, "fact-checks.jsonl");

export const FACT_CHECK_ANSWERS = join(MEMORY, "fact-check-answers.jsonl");

export const SCORES = join(MEMORY, "scores.jsonl");

/** The search index (`reindex`, index-writer.ts). */
export const INDEX = join(OUT, "index.sqlite");

/** Rebuildable source-backed search passages, independent of the index (`passages.ts`). */
export const PASSAGES = join(OUT, "passages.sqlite");

/** Search by meaning's vectors, by text (`vectors.ts`): apart from the index, which every rebuild drops whole. */
export const VECTORS = join(OUT, "vectors.sqlite");

/** What code counts between him and each person, exchange by exchange, rebuilt whole each night (`exchange-counts.ts`). */
export const EXCHANGE_COUNTS = join(OUT, "exchange-counts.json");

/** The mentions the replies of the mentions read hold, one file a month (`mentions.ts`, rebuilt whole each night). */
export const MENTIONS = join(OUT, "mentions");

export const mentionsPath = (month: string) => join(MENTIONS, `${month}.json`);

/** The local days the pendant recorded on, as the voice server says, rebuilt whole each night (`recorded-days.ts`). */
export const RECORDED_DAYS = join(OUT, "recorded-days.json");
