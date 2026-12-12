import { clock } from "../../core/clock";
import { titleOfMatter } from "../../records/matter-event";
import type { Unit } from "../../records/unit";
import {
  readEpisodeLineById,
  readObservationById,
} from "../index/memory-reads";
import { readInstructions } from "../ledger/instructions";
import { readMatterById } from "../matters/matter-index-reads";
import { readSubmittedRequestById } from "../owner-requests/submitted-requests";
import { findTurn } from "../reads/find-refs";
import { deletionRefusalOf, parseRef, parseThreadEntryRef } from "../refs/refs";
import { readIndex } from "../store/read-index";
import { localDate } from "../time/zone-store";
import { readMessageById } from "../units/message-by-id";
import { readFiles } from "../units/read-files";
import { readUnit } from "../units/read-units";
import { dayUnitId, voiceUnitId } from "../units/unit-ids";
import { transcripts } from "../units/unit-words";
import { clip, isFrozen, textOf } from "../units/units";
import { deletionsNow } from "./corrections";
import { isDeleted } from "./deletions";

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
  conversation?: string;
  named: DeletionNamed;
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
    // A sticker sits in no unit (`read` never gives one): naming its day's unit would delete that day's facts.
    unit: found.isSticker ? undefined : dayUnitId(found.event),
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
  const turnAt = id.slice(id.indexOf("@") + 1);
  const day = localDate(turnAt);
  return {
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

/** Resolves an observation by id from the index (falling back to observations files), refusing deleted ones. */
function resolvedObservation(id: string): ResolvedTarget {
  const indexed = readIndex((db) =>
    db
      .query<
        {
          channel: string;
          date: string;
          ref: string;
          text: string;
          unit: string;
        },
        [string]
      >("select date, text, channel, ref, unit from observations where id = ?")
      .get(id)
  );
  const fromFile = indexed ? undefined : readObservationById(id);
  const o =
    indexed ??
    (fromFile && {
      channel: fromFile.source?.channel,
      date: fromFile.date,
      ref: fromFile.source?.ref ?? "",
      text: fromFile.text,
      unit: fromFile.unit,
    });
  if (
    !o ||
    isDeleted(
      { channel: o.channel, id, ref: o.ref, unit: o.unit },
      deletionsNow()
    )
  ) {
    throw new Error(`Not done: no observation ${id}.`);
  }
  return {
    named: { day: o.date, id, kind: "observation", line: clip(o.text, 120) },
    unit: o.unit,
  };
}

/** One line of his instructions, in force or not: it goes whole, nothing cut from any other layer. */
function resolvedInstruction(id: string): ResolvedTarget {
  const line = readInstructions().find((i) => i.id === id);
  if (!line) {
    throw new Error(`Not done: no instruction ${id}.`);
  }
  return {
    named: {
      day: null,
      id,
      kind: "instruction",
      line: clip(`${line.scope}: ${line.text}`, 120),
    },
  };
}

/** A thread entry by its words (`words`, undefined when there is no such entry). */
function resolvedThreadEntry(
  id: string,
  words: string | undefined
): ResolvedTarget {
  if (words === undefined) {
    throw new Error(`Not done: no thread entry ${id}.`);
  }
  return {
    named: {
      day: null,
      id,
      kind: "thread entry",
      line: clip(words || id, 120),
    },
  };
}

/**
 * A ref's kind, short line, day, and resolved unit id when known; a thread entry (`thread:<id>`) by its words, read by
 * the host (`entryWords`). Throws when it is not there.
 */
export async function readResolvedTarget(
  id: string,
  entryWords: (entry: number) => string | undefined = () => undefined
): Promise<ResolvedTarget> {
  const refusal = deletionRefusalOf(id);
  if (refusal) {
    throw new Error(`Not done: ${refusal}.`);
  }
  const named = (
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
  const entry = parseThreadEntryRef(id);
  if (entry !== undefined) {
    return resolvedThreadEntry(id, entryWords(entry));
  }
  const ref = parseRef(id);
  if ("error" in ref) {
    throw new Error(`Not done: ${ref.error}.`);
  }
  switch (ref.kind) {
    case "unit": {
      const unit = await readUnit(id);
      if (!unit) {
        throw new Error(`Not done: no unit ${id}.`);
      }
      return named(
        "unit",
        `${unit.source}: ${unit.title}`,
        localDate(unit.start),
        id
      );
    }
    case "observation":
      return await resolvedObservation(id);
    case "episode": {
      const line = readEpisodeLineById(id);
      if (!line) {
        throw new Error(`Not done: no episode ${id}.`);
      }
      return named("episode", line.day, line.day.slice(0, 10));
    }
    case "message":
      return resolvedMessage(id, ref);
    case "turn":
      return await resolvedTurn(id, ref);
    case "file": {
      const file = readFiles().get(ref.file);
      if (!file) {
        throw new Error(`Not done: no file ${ref.file}.`);
      }
      return named("file", file.description ?? file.text ?? ref.file);
    }
    case "matter":
      return named("matter", matterTitleOf(id));
    case "decision": {
      const card = readSubmittedRequestById(id, clock(), {
        includeOwnerComposedMessages: true,
      });
      if (!card) {
        throw new Error(`Not done: no decision ${id}.`);
      }
      return named("decision", card.title);
    }
    case "instruction":
      return resolvedInstruction(id);
    default:
      throw new Error(
        `Not done: a deletion names no ${ref.kind}: its units, its messages or its turns instead.`
      );
  }
}

/** Matter `id`'s title as its readers read it (`titleOfMatter`), else its full goal when merged. */
function matterTitleOf(id: string) {
  const m = readMatterById(id);
  if (!m) {
    throw new Error(`Not done: no matter ${id}.`);
  }
  return m.mergedInto ? m.goal : titleOfMatter(m);
}

/** A line's own words, for the cuts on it: a message's text, a turn's words, as the reads give them. */
export async function readLineText(ref: string): Promise<string> {
  const parsed = parseRef(ref);
  if (!("error" in parsed) && parsed.kind === "message") {
    const found = readMessageById(parsed);
    if (found.found) {
      return found.event.text;
    }
    throw new Error(`Not done: ${found.why}.`);
  }
  if (!("error" in parsed) && parsed.kind === "turn") {
    const lines = await transcripts([{ jobId: parsed.jobId }]);
    const line = lines.get(parsed.jobId)?.[parsed.turnIndex];
    if (line) {
      return line.text;
    }
    throw new Error(`Not done: the voice server has no turn ${parsed.id}.`);
  }
  throw new Error(
    `Not done: a cut names a message (msg:<source>|<id>) or a turn, never ${ref}.`
  );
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
    if (r.named.kind === "turn" && r.conversation && r.turnAt) {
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
