import { clock, DAY, HOUR, MIN } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { CHAT_FILTER_READINGS } from "../../core/paths";
import { isChatMessageTouched } from "../../memory/corrections/chat-deletions";
import type { Deletions } from "../../memory/corrections/deletions";
import type {
  FilterMatch,
  FilterReading,
} from "../../records/chat-filter-reading";
import { FilterReadingsFile } from "../../records/chat-filter-reading";
import type { ChatFilter, ChatMarks } from "../../records/chat-mark";
import type { ChatCursor } from "../../wire/chat-message";
import { recordOwnerChange } from "../health/owner-changes";
import { chatFiltersOf, filterDigestOf } from "./chat-filter-change";
import type { MessagingOf } from "./chat-marks";
import {
  foldedRefOf,
  inChatMarksTurn,
  messagingNow,
  raiseChatMarks,
  readChatMarks,
  readOnceEach,
} from "./chat-marks";

// What his chat filters keep out of his list now, from the readings a model made (`host/watcher/chat-filter-reader.ts`,
// the one maker). Everything here is code's: which readings still hold, and never a word's meaning. A reading that no
// longer holds lists the chat, so a spent quota or a stopped watcher shows too much, never too little.

/** A chat is judged only while its newest message is this recent (the owner's OK of 17 Dec 2026). */
export const FILTERED_FOR = 30 * DAY;
/** How long news in a caught chat may wait for a new reading before the chat is listed again. */
export const NEWS_WAITS = 15 * MIN;
/** The most model calls an hour (the owner's OK of 17 Dec 2026). */
export const CALLS_AN_HOUR = 20;

/** A chat as the filters need it: a fold's entry. */
interface FilteredChat {
  ref: string;
  source: string;
  summary: { chat: string; last: ChatCursor };
}

/** The readings, each under its chat's ref as its source names it now; two stored keys of one chat take the later. */
export function readFilterReadings(messaging = messagingNow) {
  const messagingOf = readOnceEach(messaging);
  // Rebuildable: a file that doesn't read lists every chat, and the job asks again.
  const parsed = FilterReadingsFile.safeParse(readJson(CHAT_FILTER_READINGS));
  const file = parsed.success ? parsed.data : { calls: [], chats: {} };
  const chats: Record<string, FilterReading> = {};
  for (const [ref, r] of Object.entries(file.chats)) {
    const key = foldedRefOf(ref, messagingOf);
    const kept = chats[key];
    chats[key] = kept && Date.parse(kept.at) > Date.parse(r.at) ? kept : r;
  }
  return { ...file, chats };
}

/** Whether `last` came after what a reading was made on. */
export const isNewsTo = (through: ChatCursor, last: ChatCursor) =>
  last.id !== through.id && Date.parse(last.at) >= Date.parse(through.at);

/** A reading's matches with a filter that is on, as worded when it was asked. */
const heldMatchesOf = (
  r: FilterReading | undefined,
  filters: readonly ChatFilter[]
): FilterMatch[] =>
  !r || r.letGo === true
    ? []
    : r.matches.filter((m) => {
        const f = filters.find((x) => x.id === m.filter);
        return f?.on === true && r.asked[f.id] === filterDigestOf(f);
      });

/** Whether a filter may keep the chat out at all: never one he archived, unarchived or pinned himself. */
const isFiltersTo = (marks: ChatMarks | undefined) =>
  marks?.archived === undefined && marks?.pinned === undefined;

/** Whether the job judges a chat: the filters' to decide, and active within `FILTERED_FOR`. */
export const isJudged = (
  e: FilteredChat,
  marks: ChatMarks | undefined,
  now: Date
) =>
  isFiltersTo(marks) &&
  now.getTime() - Date.parse(e.summary.last.at) < FILTERED_FOR;

/**
 * What the filters keep out at `now`, over the fold's chats: `caught`, each chat with what it matched; `late`, the chats
 * whose news waited past `NEWS_WAITS`, and `touched`, those he deleted or hid a message of since, both listed again;
 * `toRead`, how many chats each filter that is on has still to be asked about.
 */
export function filteringOf(args: {
  deletions: Deletions;
  entries: Iterable<FilteredChat>;
  filters: readonly ChatFilter[];
  marks: Record<string, ChatMarks>;
  messagingOf: MessagingOf;
  now: Date;
  readings: Record<string, FilterReading>;
}) {
  const { deletions, filters, marks, messagingOf, now, readings } = args;
  const on = filters.filter((f) => f.on);
  const caught = new Map<string, FilterMatch[]>();
  const late = new Set<string>();
  const touched = new Set<string>();
  const toRead = new Map(on.map((f) => [f.id, 0]));
  const look = (e: FilteredChat) => {
    const mine = marks[e.ref];
    const r = readings[e.ref];
    if (isJudged(e, mine, now)) {
      for (const f of on) {
        if (r?.asked[f.id] !== filterDigestOf(f)) {
          toRead.set(f.id, (toRead.get(f.id) ?? 0) + 1);
        }
      }
    }
    const matches = isFiltersTo(mine) ? heldMatchesOf(r, filters) : [];
    if (!r || matches.length === 0) {
      return;
    }
    const isTouched =
      r.messages?.some(
        (id) =>
          mine?.hidden?.includes(id) === true ||
          isChatMessageTouched(e.source, id, deletions)
      ) === true;
    if (isTouched) {
      touched.add(e.ref);
      return;
    }
    const [news] = isNewsTo(r.through, e.summary.last)
      ? (messagingOf(e.source)?.page(e.summary.chat, { after: r.through }, 1) ??
        [])
      : [];
    if (news && now.getTime() - Date.parse(news.at) >= NEWS_WAITS) {
      late.add(e.ref);
      return;
    }
    caught.set(e.ref, matches);
  };
  for (const e of args.entries) {
    look(e);
  }
  return { caught, filters, late, touched, toRead };
}

/** One action-log line per filter for the chats it caught, or let back. */
function logFlips(
  flips: { ref: string; matches: readonly FilterMatch[] }[],
  filters: readonly ChatFilter[],
  what: string
) {
  for (const f of filters) {
    const refs = flips
      .filter((x) => x.matches.some((m) => m.filter === f.id))
      .map((x) => x.ref);
    if (refs.length > 0) {
      recordOwnerChange({
        act: "chat-marks",
        allowedBy: f.words,
        from: "filter",
        ref: refs.join(" "),
        what,
      });
    }
  }
}

/**
 * Keeps what a model made of these chats (`change_local_chat_state`'s lock): the marks' `seq` and `changed` move, with one
 * action-log line per filter, only for chats a filter starts or stops keeping out, so a pass that catches nothing wakes
 * no phone. A quiet chat's reading with no match goes once the chat is past `FILTERED_FOR`.
 */
export const recordFilterReadings = (
  made: Record<string, FilterReading>,
  now = clock(),
  messaging: MessagingOf = messagingNow
) =>
  inChatMarksTurn(() => {
    const messagingOf = readOnceEach(messaging);
    const marks = readChatMarks(now, messagingOf);
    const filters = chatFiltersOf(marks);
    const was = readFilterReadings(messagingOf);
    const flips = Object.entries(made)
      .filter(([ref]) => isFiltersTo(marks.chats[ref]))
      .map(([ref, r]) => ({
        before: heldMatchesOf(was.chats[ref], filters),
        now: heldMatchesOf(r, filters),
        ref,
      }));
    const chats = Object.fromEntries(
      Object.entries({ ...was.chats, ...made }).filter(
        ([, r]) =>
          r.matches.length > 0 ||
          now.getTime() - Date.parse(r.through.at) < FILTERED_FOR
      )
    );
    const caught = flips.filter(
      (f) => f.before.length === 0 && f.now.length > 0
    );
    const back = flips.filter((f) => f.before.length > 0 && f.now.length === 0);
    if (caught.length + back.length > 0) {
      raiseChatMarks(
        marks,
        [...caught, ...back].map((f) => f.ref)
      );
    }
    logFlips(
      caught.map((f) => ({ matches: f.now, ref: f.ref })),
      filters,
      "kept out of the chat list"
    );
    logFlips(
      back.map((f) => ({ matches: f.before, ref: f.ref })),
      filters,
      "back in the chat list"
    );
    // Last: cut short before it, the next pass finds the same flips again and loses none.
    writeJson(CHAT_FILTER_READINGS, { ...was, chats });
    return Promise.resolve();
  });

/** Counts one model call against the hour, before it is made; false (and nothing counted) when the hour's are spent. */
export const takeFilterCall = (now = clock()) =>
  inChatMarksTurn(() => {
    const was = readFilterReadings();
    const calls = was.calls.filter(
      (at) => now.getTime() - Date.parse(at) < HOUR
    );
    if (calls.length >= CALLS_AN_HOUR) {
      return Promise.resolve(false);
    }
    writeJson(CHAT_FILTER_READINGS, {
      ...was,
      calls: [...calls, now.toISOString()],
    });
    return Promise.resolve(true);
  });

/** A paused model never received the chat. Return just this reservation, even when two share an instant. */
export const returnFilterCall = (reserved: Date) =>
  inChatMarksTurn(() => {
    const was = readFilterReadings();
    const index = was.calls.lastIndexOf(reserved.toISOString());
    if (index !== -1)
      writeJson(CHAT_FILTER_READINGS, {
        ...was,
        calls: was.calls.toSpliced(index, 1),
      });
    return Promise.resolve();
  });
