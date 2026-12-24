import type { Database } from "bun:sqlite";

import { deletionsNow } from "../memory/corrections/corrections";
import { isOpenMatter } from "../memory/matters/matter-events";
import {
  readMatterById,
  readOpenMatters,
} from "../memory/matters/matter-index-reads";
import {
  meaningKeyOf,
  type MeaningWait,
} from "../memory/observer/meaning-waits";
import type { People } from "../memory/people/read-people";
import { meant } from "../memory/people/read-people";
import type { MatterNow, MatterWatch } from "../records/matter-event";
import { activeWaitsOfMatter } from "../records/matter-event";
import {
  filtersOf,
  readAgentServiceStore,
  readCursor,
  type AssignmentRow,
} from "./agent-service-read";
import { isAwaitingEvent, reminderById } from "./reminder-reads";
import { listeningAssignments } from "./requested-work";

// Read-only view of open meaning waits (listening SQL assignments and open Matter watches) for the observer.

export const meaningSinceCursorOf = (assignmentId: string): string =>
  `wait-meaning-since:${assignmentId}`;

export const matterMeaningSinceCursorOf = (
  matterId: string,
  watchWaitId: string
): string => `wait-meaning-since:matter:${matterId}:${watchWaitId}`;

/** Parses a `wait-meaning-since:` cursor value (`Record<meaningKey, sinceIso>`). */
export const parseMeaningSinceMap = (
  raw: string | null | undefined
): Record<string, string> => {
  if (raw === null || raw === undefined || raw === "") {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      return {};
    }
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (e): e is [string, string] => typeof e[1] === "string"
      )
    );
  } catch {
    return {};
  }
};

/** Earliest per-meaning `since` stored for an assignment (clamped to `opened_at`), or `opened_at`. */
export const meaningSinceOf = (
  db: Database,
  s: Pick<AssignmentRow, "id" | "opened_at">
): string => {
  const times = Object.values(
    parseMeaningSinceMap(readCursor(db, meaningSinceCursorOf(s.id)))
  );
  if (times.length === 0) {
    return s.opened_at;
  }
  const earliest = times.reduce((a, b) =>
    Date.parse(a) <= Date.parse(b) ? a : b
  );
  return Date.parse(earliest) > Date.parse(s.opened_at)
    ? earliest
    : s.opened_at;
};

/** Per-meaning `since` for a SQL assignment, falling back to `opened_at` for meanings without a saved entry. */
export const assignmentMeaningSinceOf = (
  db: Database,
  s: Pick<AssignmentRow, "id" | "opened_at">
): ((meaning: string) => string) => {
  const map = parseMeaningSinceMap(readCursor(db, meaningSinceCursorOf(s.id)));
  return (meaning) => {
    const kept = map[meaningKeyOf(meaning)];
    return kept !== undefined && Date.parse(kept) > Date.parse(s.opened_at)
      ? kept
      : s.opened_at;
  };
};

/** Per-meaning `since` for a Matter watch: preserves each unchanged meaning's start across `until`/`reason` edits. */
const matterWatchSinceOf = (
  map: Record<string, string>,
  watch: MatterWatch & { since: string },
  meaning: string
): string => {
  const kept = map[meaningKeyOf(meaning)];
  if (kept === undefined) {
    return watch.effectiveAt ?? watch.since;
  }
  return watch.effectiveAt !== undefined &&
    Date.parse(watch.effectiveAt) > Date.parse(kept)
    ? watch.effectiveAt
    : kept;
};

/** Whether a listening assignment's linked reminder (if any) is still awaiting an event. */
export const isReminderListening = (
  db: Database,
  s: Pick<AssignmentRow, "reminder_id">
): boolean => {
  if (s.reminder_id === null) {
    return true;
  }
  const r = reminderById(db, s.reminder_id);
  return Boolean(r && isAwaitingEvent(r));
};

const personNameOf = (
  person: string | undefined,
  people: People | undefined
): string | undefined => {
  if (person === undefined || person === "" || !people) {
    return undefined;
  }
  const known = meant(person, people).known;
  return known !== undefined && known !== ""
    ? people.nameOf(`person:${known}`)
    : undefined;
};

/** Parses a `matter:<matterId>:<watchWaitId>` (with optional `:<idx>`) wait id. */
export const parseMatterMeaningWaitId = (
  waitId: string
): { matterId: string; watchWaitId: string } | undefined => {
  if (!waitId.startsWith("matter:")) {
    return undefined;
  }
  const rest = waitId.slice("matter:".length);
  const firstColon = rest.indexOf(":");
  if (firstColon === -1) {
    return undefined;
  }
  const matterId = rest.slice(0, firstColon);
  const tail = rest.slice(firstColon + 1);
  const secondColon = tail.indexOf(":");
  const watchWaitId = secondColon === -1 ? tail : tail.slice(0, secondColon);
  return { matterId, watchWaitId };
};

/** Open, non-owner-held Matter watch and its per-meaning `since` lookup; shared by reader and poll. */
export function activeMatterMeaningWatchOf(
  db: Database,
  matterId: string,
  watchWaitId: string,
  matterFile?: string
):
  | {
      matter: MatterNow;
      sinceOf: (meaning: string) => string;
      watch: MatterWatch & { since: string };
    }
  | undefined {
  const m = readMatterById(matterId, deletionsNow(), matterFile);
  if (!(m && isOpenMatter(m)) || m.control === "owner") {
    return undefined;
  }
  const watch = activeWaitsOfMatter(m).find(([id]) => id === watchWaitId)?.[1];
  if (!watch) {
    return undefined;
  }
  const map = parseMeaningSinceMap(
    readCursor(db, matterMeaningSinceCursorOf(m.id, watchWaitId))
  );
  return {
    matter: m,
    sinceOf: (meaning) => matterWatchSinceOf(map, watch, meaning),
    watch,
  };
}

/** Open Matter watches carrying `meaning` triggers. */
function readMatterMeaningWaits(
  db: Database,
  people?: People,
  matterFile?: string
): MeaningWait[] {
  const waits: MeaningWait[] = [];
  for (const m of readOpenMatters(deletionsNow(), matterFile)) {
    if (!isOpenMatter(m) || m.control === "owner") {
      continue;
    }
    for (const [watchWaitId, watch] of activeWaitsOfMatter(m)) {
      const meaningFilters = watch.triggers.filter(
        (f) => f.meaning !== undefined
      );
      if (meaningFilters.length === 0) {
        continue;
      }
      const map = parseMeaningSinceMap(
        readCursor(db, matterMeaningSinceCursorOf(m.id, watchWaitId))
      );
      for (const [i, f] of meaningFilters.entries()) {
        const meaning = f.meaning;
        if (meaning === undefined) {
          continue;
        }
        const person = personNameOf(f.person, people);
        waits.push({
          filter: f,
          id:
            meaningFilters.length === 1
              ? `matter:${m.id}:${watchWaitId}`
              : `matter:${m.id}:${watchWaitId}:${i}`,
          meaning,
          meaningKey: meaningKeyOf(meaning),
          ...(person === undefined ? {} : { person }),
          since: matterWatchSinceOf(map, watch, meaning),
        });
      }
    }
  }
  return waits;
}

/** Every listening assignment's and open Matter watch's filters carrying `meaning`. */
export function readOpenMeaningWaits(
  db: Database,
  people?: People,
  opts: { includeMatters?: boolean; matterFile?: string } = {}
): MeaningWait[] {
  const waits: MeaningWait[] = [];
  for (const s of listeningAssignments(db)) {
    const meaningFilters = filtersOf(s).filter((f) => f.meaning !== undefined);
    if (meaningFilters.length === 0 || !isReminderListening(db, s)) {
      continue;
    }
    const sinceOf = assignmentMeaningSinceOf(db, s);
    for (const [i, f] of meaningFilters.entries()) {
      const meaning = f.meaning;
      if (meaning === undefined) {
        continue;
      }
      const person = personNameOf(f.person, people);
      waits.push({
        filter: f,
        id: meaningFilters.length === 1 ? s.id : `${s.id}:${i}`,
        meaning,
        meaningKey: meaningKeyOf(meaning),
        ...(person === undefined ? {} : { person }),
        since: sinceOf(meaning),
      });
    }
  }
  if (opts.includeMatters !== false) {
    waits.push(...readMatterMeaningWaits(db, people, opts.matterFile));
  }
  return waits;
}

/**
 * Open meaning waits from the live agent service store and matter index.
 * Returns `[]` when the agent service is off, and `null` when the store is briefly unreadable
 * so the arrival pass leaves items unread rather than skipping meaning matching.
 */
export function readOpenMeaningWaitsNow(
  people?: People,
  matterFile?: string
): MeaningWait[] | null {
  const read = readAgentServiceStore(
    (db) => readOpenMeaningWaits(db, people, { matterFile }),
    []
  );
  if (read.state === "off") {
    return [];
  }
  return read.state === "ok" ? read.value : null;
}
