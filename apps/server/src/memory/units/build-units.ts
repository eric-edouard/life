import { DAY } from "../../core/clock";
import { readImessageAutomation } from "../../core/imessage-automation";
import { redact } from "../../core/redact";
import type { SourceEvent } from "../../records/source";
import type { Unit } from "../../records/unit";
import { messageIdOfMail } from "../../sources/shared/normalize";
import { OWNER } from "../identity/read-truth";
import { localDate } from "../time/zone-store";
import {
  deviceDayText,
  measurementDayText,
  photoDayText,
  screenDayStints,
} from "./activity-days";
import { storedCallLine } from "./call-line";
import { readFiles, showFiles } from "./read-files";
import type { Readable } from "./sources";
import {
  deletedReadOf,
  enabledSources,
  hasReader,
  isWithPeople,
  kindOf,
  otherMailReadersOf,
  sourceOf,
} from "./sources";
import { dayUnitId } from "./unit-ids";
import type { Built, Resolve } from "./units";
import {
  byDay,
  chatPerson,
  clip,
  contentHash,
  lineOf,
  messagesHash,
  reactionQuoteOf,
  speakerOf,
  textOf,
  UNKNOWN,
  unitTitle,
} from "./units";

// Units (docs/architecture.md, "The pipeline"): one conversation-day, chat-day, mail thread-day, note-day or repo-day
// (and the voice server's chapters, as stored before conversation-days: `isFrozen`). Built by code, nothing judged yet. A unit's
// id is stable (same conversation or chat and day -> same id); its hash changes when its content does, so a verdict is
// reused only while the content is unchanged.

/** A chat-day, thread-day, note-day, repo-day, device-day, measurement-day or photo-day, cut by its source's kind. */
function cut(list: SourceEvent[], resolve: Resolve) {
  const [first] = list;
  if (!first) {
    throw new Error("cut requires a non-empty event list");
  }
  const kind = kindOf(first.source);
  if (kind === "screen") {
    return activityDay(list, deviceDayText(list));
  }
  if (kind === "photos") {
    return activityDay(list, photoDayText(list));
  }
  return kind === "physical"
    ? activityDay(list, measurementDayText(list))
    : chatDay(list, resolve);
}

/** Chat-days, mail thread-days, note-days and repo-days: every event of one chat, thread, note or repo on one local day. */
const messageUnits = (events: SourceEvent[], resolve: Resolve) => {
  const { testRows } = readImessageAutomation();
  return byDay(
    screenDayStints(
      events.filter(
        (e) =>
          !testRows.includes(e.id) &&
          (!e.isReaction || Boolean(e.reaction?.key))
      )
    )
  ).map((list) => cut(list, resolve));
};

/**
 * The unit of one chat's (or thread's) messages. Where people write (a chat, a mail) it keeps each sender as
 * `unknown:<sender>`, never resolved here: a reader maps them as of its day (`unitNow`). Its text, read once by the
 * episodes step, names them as `speakerOf` does now.
 */
function chatDay(list: SourceEvent[], resolve: Resolve): Built {
  const sorted = list
    .map((e) => ({
      ...e,
      hashText: e.phoneCall ? storedCallLine(e) : undefined,
      text: textOf(e, true, resolve),
    }))
    .sort((a, b) => a.at.localeCompare(b.at));
  const [first] = sorted;
  const last = sorted.at(-1);
  if (!(first && last)) {
    throw new Error("chatDay requires a non-empty event list");
  }
  const kind = kindOf(first.source);
  const written = isWithPeople(kind);
  const lines = sorted.map((e) =>
    lineOf(e.at, speakerOf(e.source, e, resolve), e.sender, redact(e.text))
  );
  const title = unitTitle(first);
  const ids = sorted.map((e) => e.id);
  // His words to Life: what its reader marked, or every message of a chat with himself.
  const toSelf = chatPerson(sorted, resolve) === OWNER;
  const marked = sorted
    .filter((e) => e.marked === true || toSelf)
    .map((e) => e.id);
  const quotes = sorted.flatMap((e) =>
    e.reaction !== undefined &&
    typeof e.reaction.onId === "string" &&
    e.reaction.onId !== "" &&
    reactionQuoteOf(e.reaction.onText)
      ? [e.reaction.onId]
      : []
  );
  return {
    messages: sorted.map((e) => ({
      at: e.at,
      bulk: e.bulk,
      fromMe: e.fromMe,
      ...(typeof e.hashText === "string" &&
        e.hashText !== "" && { hashText: e.hashText }),
      id: e.id,
      ...(e.reaction ? { reaction: e.reaction } : {}),
      sender: e.sender,
      text: e.text,
      transaction: e.transaction,
    })),
    text: `${redact(title)}\n${lines.join("\n")}`,
    unit: {
      date: localDate(first.at),
      end: last.at,
      // Content only, not ids or times: the same chat seen through two sources hashes the same. A mark is content (a
      // line becomes his to keep when whose the chat is resolves later), added only to a marked line.
      hash: messagesHash(sorted, marked),
      id: dayUnitId(first),
      key: first.chat,
      ...(marked.length > 0 ? { marked } : {}),
      people: [
        ...new Set(
          sorted.flatMap((e) => {
            if (e.fromMe) {
              return [
                OWNER,
                ...(e.photo?.pictured ?? []).map(
                  (p) => `${UNKNOWN}${p.handle ?? p.name}`
                ),
              ];
            }
            return written ? [`${UNKNOWN}${e.sender}`] : [];
          })
        ),
      ].sort(),
      refs:
        kindOf(first.source) === "mail"
          ? ids
          : [...new Set([ids[0], ids.at(-1)])].filter(
              (id): id is string => typeof id === "string" && id !== ""
            ),
      ...(quotes.length ? { quotes: [...new Set(quotes)] } : {}),
      schemaVersion: 1,
      source: first.source,
      start: first.at,
      stats: {
        chars: sorted.reduce((n, e) => n + e.text.length, 0),
        fromMe: sorted.filter((e) => e.fromMe).length,
        items: sorted.length,
      },
      title,
    },
  };
}

/** A device-day, measurement-day or photo-day, made like a chat-day of its lines; its text is their body (a device-day's its totals), its title their headline. */
function activityDay(
  list: SourceEvent[],
  { body, headline, lines }: ReturnType<typeof deviceDayText>
): Built {
  list.sort((a, b) => a.at.localeCompare(b.at));
  const { messages, unit } = chatDay(
    lines.length > 0 ? lines : list,
    () => null
  );
  const [first] = list;
  if (!first) {
    throw new Error("activityDay requires a non-empty event list");
  }
  const end = list
    .map((e) => e.until ?? e.at)
    .reduce((a, b) => (a > b ? a : b), first.until ?? first.at);
  const title = `${unit.title}: ${headline}`;
  return {
    messages,
    text: `${title}\n${body}`,
    unit: {
      ...unit,
      end,
      hash: contentHash(body),
      start: first.at,
      stats: { ...unit.stats, chars: body.length },
      summary: clip(body.split("\n")[0] ?? ""),
      title,
    },
  };
}

/**
 * A source's events since `since`, its words as a deletion leaves them: none for a source Life no longer reads (`git`).
 */
const readEventsOf = (s: Readable, since: Date, before?: Date) =>
  deletedReadOf(s.name, s.read)(since, before);

/**
 * A stored unit of a source Life no longer reads (`git`), as the unit kept it: its `summary` (a repo-day's commit subjects)
 * under its first ref, and its title above. A live re-read is gone, so this is all its text now is.
 */
function storedDay(unit: Unit): Built {
  const text = unit.summary ?? unit.title;
  const id = unit.refs[0] ?? unit.id;
  const message = { at: unit.start, fromMe: true, id, sender: OWNER, text };
  return { messages: [message], text: `${unit.title}\n${text}`, unit };
}

/** Raw events of `unit` from its source (or a sibling mail copy when its own source no longer reads it). */
const readUnitEventsOf = (unit: Unit, source: Readable): SourceEvent[] => {
  const read = readEventsOf(
    source,
    new Date(unit.start),
    new Date(Date.parse(unit.end) + 1)
  ).filter(
    (e) =>
      e.chat === unit.key && e.at <= unit.end && localDate(e.at) === unit.date
  );
  if (read.length > 0) {
    return read;
  }
  const ids = new Set(unit.refs.flatMap((r) => messageIdOfMail(r) ?? []));
  return otherMailReadersOf(source, enabledSources()).flatMap((s) =>
    readEventsOf(
      s,
      new Date(Date.parse(unit.start) - DAY),
      new Date(Date.parse(unit.end) + DAY)
    ).filter((e) => ids.has(messageIdOfMail(e.id) ?? ""))
  );
};

/**
 * The chat-day, mail thread-day, note-day or repo-day behind a unit, read from its source again: its chat's messages from its
 * `start` to its `end`, whatever zone it was cut in. Nothing for a voice unit, or when they are all gone; a source Life no
 * longer reads gives the text its unit kept (`storedDay`).
 */
function readBuiltFor(unit: Unit, resolve: Resolve): Built | undefined {
  const source = sourceOf(unit.source);
  if (source.kind === "voice") {
    return undefined;
  }
  if (!hasReader(source)) {
    return storedDay(unit);
  }
  const events = showFiles(
    screenDayStints(readUnitEventsOf(unit, source)),
    readFiles()
  );
  if (events.length > 0) {
    return cut(events, resolve);
  }
  return undefined;
}

export { messageUnits, readBuiltFor, readEventsOf, readUnitEventsOf };
