import { clock } from "../core/clock";
import { alreadyRemoved } from "../core/refused";
import { titleOfMatter } from "../records/matter-event";
import type { Unit } from "../records/unit";
import { deletionsNow } from "./corrections/corrections";
import { isGone, isObservationDeleted } from "./corrections/deletions";
import { readEpisodeLineById, readObservationById } from "./index/memory-reads";
import { findTurn } from "./lookups/find-refs";
import { readInstructions } from "./matters/instructions";
import { readMatterById } from "./matters/matter-index-reads";
import { readSubmittedRequestById } from "./owner-requests/submitted-requests";
import {
  deletionRefusalOf,
  isReminderRef,
  parseRef,
  parseThreadEntryRef,
} from "./refs/refs";
import { readScreenWordsToDelete } from "./search/screen-words-read";
import { localDate } from "./time/zone-store";
import { readMessageById } from "./units/message-by-id";
import { readFiles } from "./units/read-files";
import { readUnit } from "./units/read-units";
import { isSavedLineRef, readSavedLines } from "./units/told-life";
import { dayUnitId, unitId, voiceUnitId } from "./units/unit-ids";
import { transcripts } from "./units/unit-words";
import { clip, isFrozen, textOf } from "./units/units";

// What a deletion names (`delete-from-memory.ts`): each ref it is asked for resolved to its kind, a short line, its day
// and its unit, refused when it is not there; and a cut's line's own words.

/** One named ref as the preview shows it: what it is, one short line of it, and the day its words sat on. */
export interface DeletionNamed {
  day: string | null;
  id: string;
  kind: string;
  line: string;
}

export interface ResolvedTarget {
  text?: string;
  conversation?: string;
  /** Its text is too little to know a copy by (a window's title alone): copies are found by ref only. */
  isKnownByRefAlone?: boolean;
  /** Refs the named one stands for (a span's screen words): an answer citing one of them goes too. */
  holds?: string[];
  named: DeletionNamed;
  /** One line he told Life (`resolvedSavedLine`): the same day's other lines still in memory, their words. */
  savedLine?: { others: string[]; words: string[] };
  turnAt?: string;
  unit?: string;
}

/** A message as a deletion names it, its day and day unit: refused unless still present. */
function resolvedMessage(
  id: string,
  ref: Parameters<typeof readMessageById>[0]
): ResolvedTarget {
  const found = readMessageById(ref);
  if (!found.found) {
    throw new Error(`Not done: ${found.why}.`);
  }
  return {
    named: {
      day: localDate(found.event.at),
      id,
      kind: "message",
      line: clip(textOf(found.event), 120),
    },
    text: found.event.text,
    // A sticker sits in no unit (`read` never gives one): naming its day's unit would delete that day's facts.
    unit: found.isSticker ? undefined : dayUnitId(found.event),
  };
}

/**
 * One line he told Life, from its own file, with the question it answers (`holds`). Its source has no `messageAt`: that
 * would open these lines to `fetch`, cards and drafts too.
 */
function resolvedSavedLine(id: string): ResolvedTarget {
  const lines = readSavedLines();
  const line = lines.find((l) => l.ref === id);
  if (!line) {
    throw new Error(`Not done: no saved line ${id}.`);
  }
  const gone = deletionsNow();
  if (isGone(id, gone)) {
    throw alreadyRemoved("already removed from memory.");
  }
  const day = localDate(line.at);
  const wordsOf = (l: typeof line) => [l.said, l.asked ?? []].flat();
  return {
    ...namedTargetOf(id, "saved line", line.said, day),
    holds: [line.questionRef ?? []].flat(),
    savedLine: {
      others: lines.flatMap((l) =>
        l.ref !== id && localDate(l.at) === day && !isGone(l.ref, gone)
          ? wordsOf(l)
          : []
      ),
      words: wordsOf(line),
    },
    text: line.said,
    unit: unitId("told-life", "told-life", day),
  };
}

/** A turn as a deletion names it, its day and conversation-day unit from the store: refused unless still present. */
async function resolvedTurn(
  id: string,
  t: { jobId: string; turnIndex: number }
): Promise<ResolvedTarget> {
  const found = await findTurn(id, t);
  if (!found.found) {
    throw new Error(`Not done: ${found.why}.`);
  }
  const lines = await transcripts([{ jobId: t.jobId }]);
  const line = lines.get(t.jobId)?.[t.turnIndex];
  if (!line) {
    throw new Error(`Not done: the voice server has no turn ${id}.`);
  }
  const turnAt = found.place.at;
  const day = localDate(turnAt);
  return {
    text: line.text,
    conversation: found.place.conversation,
    named: {
      day,
      id,
      kind: "turn",
      line: clip(id, 120),
    },
    turnAt,
    unit: voiceUnitId(found.place.conversation, day),
  };
}

const namedTargetOf = (
  id: string,
  kind: string,
  line: string,
  day: string | null = null,
  unit?: string
): ResolvedTarget => ({
  named: {
    day,
    id,
    kind,
    line: clip(line, 120),
  },
  unit,
});

async function readRefTarget(
  id: string,
  ref: Exclude<ReturnType<typeof parseRef>, { error: string }>
): Promise<ResolvedTarget> {
  switch (ref.kind) {
    case "unit": {
      const unit = await readUnit(id);
      if (!unit) {
        throw new Error(`Not done: no unit ${id}.`);
      }
      return namedTargetOf(
        id,
        "unit",
        `${unit.source}: ${unit.title}`,
        localDate(unit.start),
        id
      );
    }
    case "observation": {
      const o = readObservationById(id);
      if (!o || isObservationDeleted(o, deletionsNow())) {
        throw new Error(`Not done: no observation ${id}.`);
      }
      return namedTargetOf(id, "observation", o.text, o.date, o.unit);
    }
    case "episode": {
      const line = readEpisodeLineById(id);
      if (!line) {
        throw new Error(`Not done: no episode ${id}.`);
      }
      return namedTargetOf(id, "episode", line.day, line.day.slice(0, 10));
    }
    case "message":
      return isSavedLineRef(id)
        ? resolvedSavedLine(id)
        : resolvedMessage(id, ref);
    case "turn":
      return await resolvedTurn(id, ref);
    case "file": {
      const file = readFiles().get(ref.file);
      if (!file) {
        throw new Error(`Not done: no file ${ref.file}.`);
      }
      return namedTargetOf(
        id,
        "file",
        file.description ?? file.text ?? ref.file
      );
    }
    case "matter":
      return namedTargetOf(id, "matter", matterTitleOf(id));
    case "requestForOwner": {
      const card = readSubmittedRequestById(id, clock(), {
        includeOwnerComposedMessages: true,
      });
      if (!card) {
        throw new Error(`Not done: no request ${id}.`);
      }
      return namedTargetOf(id, "requestForOwner", card.title);
    }
    case "instruction": {
      const line = readInstructions().find((i) => i.id === id);
      if (!line) {
        throw new Error(`Not done: no instruction ${id}.`);
      }
      return namedTargetOf(id, "instruction", `${line.scope}: ${line.text}`);
    }
    case "appointment":
    case "ask":
    case "chat":
    case "conversation":
    case "payments":
    case "person":
    case "question":
    case "slip":
    case "visual":
      break;
  }
  throw new Error(
    `Not done: a deletion names no ${ref.kind}: its units, its messages or its turns instead.`
  );
}

/**
 * A ref's kind, short line, day, and resolved unit id when known; screen words by their own door; a thread entry (`thread:<id>`) by its words, read by
 * the host (`entryWords`), a reminder (`rem_…`) likewise (`reminderWords`). Throws when it is not there.
 */
export async function readResolvedTarget(
  id: string,
  read: {
    entryWords: (entry: number) => string | undefined;
    reminderWords: (id: string) => string | undefined;
  } = { entryWords: () => undefined, reminderWords: () => undefined }
): Promise<ResolvedTarget> {
  const refusal = deletionRefusalOf(id);
  if (typeof refusal === "string" && refusal !== "") {
    throw new Error(`Not done: ${refusal}.`);
  }
  const entry = parseThreadEntryRef(id);
  if (entry !== undefined) {
    const words = read.entryWords(entry);
    if (words === undefined) {
      throw new Error(`Not done: no thread entry ${id}.`);
    }
    // A reminder set by it goes with it.
    return {
      ...namedTargetOf(id, "thread entry", words || id),
      holds: [id],
    };
  }
  if (isReminderRef(id)) {
    const words = read.reminderWords(id);
    if (words === undefined) {
      throw new Error(`Not done: no reminder ${id}.`);
    }
    return { ...namedTargetOf(id, "reminder", words), holds: [id] };
  }
  const screen = readScreenWordsToDelete(id);
  if (screen) {
    return {
      ...namedTargetOf(id, "screen words", screen.line),
      holds: screen.refs,
      isKnownByRefAlone: screen.isTitleAlone,
      text: screen.text,
    };
  }
  const ref = parseRef(id);
  if ("error" in ref) {
    throw new Error(`Not done: ${ref.error}.`);
  }
  return await readRefTarget(id, ref);
}

/** Matter `id`'s title as its readers read it (`titleOfMatter`), else its full goal when merged. */
function matterTitleOf(id: string) {
  const m = readMatterById(id);
  if (!m) {
    throw new Error(`Not done: no matter ${id}.`);
  }
  return typeof m.mergedInto === "string" && m.mergedInto !== ""
    ? m.goal
    : titleOfMatter(m);
}

/** Maps resolved interior messages and turns to their unit id (and matching frozen voice chapters). */
export function extraUnitRefsOf(
  resolved: readonly ResolvedTarget[],
  units: readonly Unit[]
) {
  const extra = new Map<string, string[]>();
  const add = (unitId: string, refId: string) =>
    extra.set(unitId, [...(extra.get(unitId) ?? []), refId]);
  const frozen = units.filter(isFrozen);
  for (const r of resolved) {
    if (
      (r.named.kind === "message" || r.named.kind === "turn") &&
      r.unit !== undefined
    ) {
      add(r.unit, r.named.id);
    }
    if (
      r.named.kind === "turn" &&
      typeof r.conversation === "string" &&
      r.conversation !== "" &&
      typeof r.turnAt === "string" &&
      r.turnAt !== ""
    ) {
      for (const u of frozen) {
        if (
          u.key === r.conversation &&
          u.start <= r.turnAt &&
          r.turnAt <= u.end
        ) {
          add(u.id, r.named.id);
        }
      }
    }
  }
  return extra;
}
