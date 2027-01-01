import { sliceWellFormedOf } from "../../core/clip-words";
import { abortableWait, DAY, realTime } from "../../core/clock";
import { newestDays } from "../../core/lists";
import { redact } from "../../core/redact";
import type { SourceEvent } from "../../records/source";
import type { Unit } from "../../records/unit";
import type { Descriptor } from "../../sources/shared/contract";
import { conversationMetaOf } from "../../voice-server/voice-server-conversations";
import type { openStore } from "../../voice-server/voice-store";
import { readStore, withCaughtUpStore } from "../../voice-server/voice-store";
import {
  parseTurnRef,
  turnRef,
  turnsBefore,
  turnsBetween,
  turnsOverlapping,
} from "../../voice-server/voice-turns";
import { readChatsStyleLines } from "../communication-styles/record-style-wants";
import { canonicalChatResolver } from "../communication-styles/style-samples";
import { deletionsNow } from "../corrections/corrections";
import type { Deletions } from "../corrections/deletions";
import { isGone, messageRefOf, refKeyOf } from "../corrections/deletions";
import {
  hiddenRecordWordsOf,
  isSourceHidden,
} from "../corrections/hidden-sources";
import { OWNER } from "../identity/read-truth";
import { chatTakesLinesOf } from "../owner-requests/draft-ask";
import { sentDraftsNow } from "../owner-requests/submitted-requests";
import type { People } from "../people/read-people";
import { meant, nameRefusalOf, readPeople } from "../people/read-people";
import type { TitledChat } from "../people/titled-chats";
import { withGuessesShown } from "../people/voice-guesses";
import { chatLinesOf, namedSenderOf } from "../search/chat-hits";
import type { LifeName } from "../search/named-by-life";
import { lifeNameWords, lifeNamesOfTurns } from "../search/named-by-life";
import { readIndex } from "../store/read-index";
import { localDate, time } from "../time/zone-store";
import { readJudgments } from "../units/read-units";
import type { Within } from "../units/recording-cut";
import {
  pageTranscript,
  headOf,
  isEmptySpan,
  moreOf,
  spanOf,
  WITHIN_REFUSED,
} from "../units/recording-cut";
import type { Tables } from "../units/sources";
import {
  chatKeyNormalizerOf,
  enabledSources,
  isDirect,
  kindOf,
  listening,
  readConversationFromSources,
  SOURCES,
  sourceOf,
  tables,
} from "../units/sources";
import { unitId } from "../units/unit-ids";
import { asData, unitLines } from "../units/unit-lines";
import { transcripts, turnsOnUnitDay, voiceLines } from "../units/unit-words";
import { clip, UNKNOWN } from "../units/units";
import { voiceNames } from "../units/voice-units";
import {
  PAGE,
  readChatHistory,
  readWhoChats,
  scopedChatTargetOf,
} from "./chat-events";
import { findTurn, findUnit } from "./find-refs";
import { MAIL_LIST, mailListPage } from "./mail-list";
import type { Candidate } from "./open-items";
import { owed } from "./open-items";

/** A page of `fetch` stops at this many characters, whatever the count of lines (a message longer is clipped). */
const PAGE_CHARS = 50_000;

/** A fetch by turn ref opens this many turns before it: what led up to his words. */
const LEAD = 5;

/** Default poll interval while waiting for a live recording's transcript (`waitSeconds`). */
const TRANSCRIPT_POLL_MS = 2000;

export interface FetchOptions extends Within {
  /** Override poll interval in ms (tests only). */
  pollMs?: number;
  /** The characters the whole answer may take (an agent's `wordsBudget`): the page ends inside it, so its way on is never cut. */
  maxChars?: number;
  /** Caller abort signal: cancels an in-flight `waitSeconds` poll immediately. */
  signal?: AbortSignal;
  /** Show who Life names an unnamed voice, and its guesses: for a person's or an agent's read, never one a model's stored prose is made from. */
  withLifeNames?: boolean;
  /** Show each chat message's and mail's ref (`msg:…`), for an agent to open it (its files too) or answer it. */
  withMessageRefs?: boolean;
  /** Wait up to this many seconds for a live recording's in-progress transcript to advance or finish. */
  waitSeconds?: number;
  spokenEvidence?: (
    conversation: string,
    refs: readonly string[]
  ) => ReadonlyMap<string, string>;
}

const UNIT_ID = /^unit_[0-9a-f]{12}$/;

/**
 * A page of `fetch`: `lines` (already cut to `limit`) under their heading, then where to go on. Each message keeps its
 * newlines, continuation lines indented so every one still starts `<time> <who>:`; a page stops at `PAGE_CHARS`, or
 * where the whole answer would pass `maxChars`.
 */
function pageOf(
  p: {
    head: string;
    id: string;
    lines: { at: string; n?: number; speaker: string; text: string }[];
    note?: string;
    total: number;
  },
  from: number,
  limit: number,
  maxChars = Number.POSITIVE_INFINITY
) {
  const shownOf = (page: readonly string[], end: number) =>
    asData([
      `${p.head}: ${from + 1}–${end} of ${p.total}`,
      ...(p.note ? [p.note] : []),
      ...page,
      ...(end < p.total ? [`(more: fetch ${p.id} --from-turn ${end})`] : []),
    ]);
  // Its frame at its longest, and room for a clipped line's own note.
  const frame = shownOf([], p.total).length + p.id.length + 120;
  const most = Math.max(1, Math.min(PAGE_CHARS, maxChars - frame));
  const page: string[] = [];
  let chars = 0;
  for (const l of p.lines) {
    const text = `${time(l.at)} ${l.speaker}: ${l.text.replaceAll("\n", "\n  ")}`;
    if (page.length > 0 && chars + text.length + 1 > most) {
      break;
    }
    chars += text.length + 1;
    page.push(
      text.length > most
        ? `${sliceWellFormedOf(text, most)}… (clipped: ${text.length} characters)`
        : text
    );
  }
  // Cut by characters, the next page starts at the first line not shown (its turn's place when lines skip silent turns).
  const end =
    page.length < p.lines.length
      ? (p.lines[page.length]?.n ?? from + page.length)
      : Math.min(p.total, from + limit);
  return shownOf(page, end);
}

/** The import source an id is a conversation of (`<source>:<id>`), if any. */
const importedSourceOf = (id: string) =>
  SOURCES.find((s) => s.imported && id.startsWith(`${s.name}:`));

/**
 * A page of an imported conversation (`<source>:<id>`) whole, from its export copy: every turn of its latest version,
 * him as the owner and the assistant under its name, and whether the import kept it. The assistant's words are recorded
 * content, never his. A day he deleted is left out. None when `id` is not an imported source's.
 */
function wholeConversation(
  id: string,
  from: number,
  limit: number,
  maxChars?: number
) {
  const source = importedSourceOf(id);
  if (!source) {
    return null;
  }
  const whole = readConversationFromSources(id);
  if (!whole) {
    return asData([`(no conversation ${id})`]);
  }
  const line = readJudgments().get(id);
  let verdict = "not judged";
  if (line) {
    verdict = line.keep ? "kept" : `not kept: ${line.why}`;
  }
  // He deletes an imported conversation a day at a time (its unit): everything said that day goes, and a reply goes
  // with the deleted words it answers when midnight falls between them.
  const deletions = deletionsNow();
  const isDayGone = (at: string) =>
    isGone(unitId(source.name, id, localDate(at)), deletions);
  let isAskGone = false;
  const turns = whole.messages.filter((m) => {
    // An empty turn of his asks nothing: the reply after it still answers the words before.
    if (!(m.text || m.tags?.length)) {
      return false;
    }
    const isOwnDayGone = isDayGone(m.at);
    if (m.fromMe) {
      isAskGone = isOwnDayGone;
    }
    return !(isOwnDayGone || isAskGone);
  });
  // Its title says what it was about: with every day deleted, nothing of it is left to name.
  if (turns.length === 0) {
    return asData([`(no conversation ${id})`]);
  }
  return pageOf(
    {
      head: `Conversation with ${source.label}: "${redact(whole.title)}" (${id}), ${verdict}`,
      id,
      lines: turns.slice(from, from + limit).map((m) => ({
        at: m.at,
        speaker: m.fromMe ? OWNER : source.label,
        text: redact([m.text, ...(m.tags ?? [])].filter(Boolean).join("\n")),
      })),
      total: turns.length,
    },
    from,
    limit,
    maxChars
  );
}

/**
 * `bun life memory fetch <id> [--from-turn n] [--limit n] [--at t] [--until t]`: the lines of a recorded conversation or
 * voice unit (who spoke and when from Life's store, the words from the voice server), or of a chat or mail unit (from the
 * archive), `limit` at a time. A turn ref (`<job>:<turn>@<at>`, an ask's `ref`) opens its conversation as it is now, LEAD
 * turns before the turn. `within` cuts a recording to a span (inside a unit's own): its turns that overlap it, a turn
 * kept to visible words wholly inside (`pageTranscript`); a turn ref then opens at the span's first turn.
 * Anything but a recording refuses a span.
 */
export async function readFetch(
  id: string,
  from?: number,
  limit = PAGE,
  open = readStore,
  within: FetchOptions = {}
): Promise<string> {
  const isCut = Boolean(within.at || within.until);
  const turn = parseTurnRef(id);
  // A recording or an import of a source he hid from memory opens nothing, by its turn, its id or its unit.
  const imported = importedSourceOf(id);
  const isHidden =
    imported === undefined
      ? turn !== null && isSourceHidden("voice")
      : isSourceHidden(imported.name);
  if (isHidden) {
    return asData([`(${hiddenRecordWordsOf(id)})`]);
  }
  if (turn) {
    return await fetchTurn(id, turn, from, limit, open, within);
  }
  const fromTurn = from ?? 0;
  // An imported conversation is no recording: it refuses a span.
  if (isCut && importedSourceOf(id)) {
    return asData([`(${WITHIN_REFUSED})`]);
  }
  const whole = wholeConversation(id, fromTurn, limit, within.maxChars);
  if (whole) {
    return whole;
  }
  const people = await readPeople();
  const found = UNIT_ID.test(id) ? await findUnit(id) : { unit: undefined };
  if ("why" in found) {
    return asData([`(${found.why})`]);
  }
  const { unit } = found;
  const isVoice = !unit || kindOf(unit.source) === "voice";
  if (isVoice && isSourceHidden("voice")) {
    return asData([`(${hiddenRecordWordsOf(id)})`]);
  }
  if (isCut && !isVoice) {
    return asData([`(${WITHIN_REFUSED})`]);
  }
  const span = isCut ? spanOf(within, unit) : null;
  const head = headOf(id, unit, span);
  const read = isVoice
    ? await spokenPageWithWait(
        id,
        unit,
        span,
        fromTurn,
        limit,
        people,
        open,
        within
      )
    : await writtenPage(unit, fromTurn, limit, people, within.withMessageRefs);
  if (read === "hidden") {
    return asData([`(${hiddenRecordWordsOf(id)})`]);
  }
  if (!read) {
    return asData([
      head,
      "(no words: the voice server no longer has this recording, or these turns are empty)",
    ]);
  }
  if (read.total === 0) {
    const emptyLine = () => {
      if ("unavailable" in read && read.unavailable === true) {
        return "(voice server temporarily unavailable: transcript pending; pass waitSeconds on fetch to try again)";
      }
      if ("pending" in read && read.pending === true) {
        return "(transcript pending: this recording is still being transcribed; pass waitSeconds on fetch to wait for it)";
      }
      return "(nothing found)";
    };
    return asData([head, emptyLine()]);
  }
  if (isVoice && !span && within.spokenEvidence) {
    try {
      const decisions = within.spokenEvidence(
        unit?.key ?? id,
        read.lines.map((l) => l.ref)
      );
      for (const line of read.lines) {
        const decision = decisions.get(line.ref);
        if (decision !== undefined) line.speaker += ` [${decision}]`;
      }
    } catch {
      // A diagnostic read must never cost the caller the transcript.
    }
  }
  const pendingNote =
    "pending" in read && read.pending === true
      ? "(transcript still in progress: newer speech may still be transcribing; pass waitSeconds on fetch to wait for it)"
      : undefined;
  const note =
    [wholeNoteOf(unit), pendingNote].filter(Boolean).join("\n") || undefined;
  return pageOf(
    { ...read, head, id: moreOf(id, span), note },
    fromTurn,
    limit,
    within.maxChars
  );
}

/** Where an imported unit's whole conversation is. */
const wholeNoteOf = (unit?: Unit) =>
  unit && sourceOf(unit.source).imported
    ? `(the whole conversation: fetch ${unit.key})`
    : undefined;

/** A chat or mail unit's lines, re-read from its source, a page of them. */
async function writtenPage(
  unit: Unit | undefined,
  from: number,
  limit: number,
  people: People,
  withMessageRefs = false
) {
  const all = unit ? ((await unitLines(unit, people))?.lines ?? []) : [];
  const refOf = (id: string) =>
    withMessageRefs &&
    unit !== undefined &&
    ["chat", "mail"].includes(kindOf(unit.source))
      ? ` (${messageRefOf(unit.source, id)})`
      : "";
  return {
    lines: all.slice(from, from + limit).map((l) => ({
      ...l,
      speaker: `${l.speakerName ?? l.speaker}${refOf(l.ref)}`,
    })),
    total: all.length,
  };
}

async function fetchTurn(
  id: string,
  turn: NonNullable<ReturnType<typeof parseTurnRef>>,
  from: number | undefined,
  limit: number,
  open: typeof openStore,
  within: FetchOptions
) {
  if (!listening()) {
    return asData(["(nothing found)"]);
  }
  const at = await findTurn(id, turn, open);
  const lead = within.at || within.until ? Number.POSITIVE_INFINITY : LEAD;
  return at.found
    ? await readFetch(
        at.place.conversation,
        from ?? Math.max(0, at.place.offset - lead),
        limit,
        open,
        within
      )
    : asData([`(${at.why})`]);
}

/** The lines with what Life thinks of each unnamed voice: its name where Life is sure, else its guess when the owner shows those. */
function shownNames(
  lines: ReturnType<typeof voiceLines>,
  turns: ReturnType<typeof turnsBetween>,
  people: People
) {
  const refsOf = (some: typeof turns) =>
    new Set(some.map((t) => turnRef(t.jobId, t.turnIndex, t.at)));
  const noOne = refsOf(turns.filter((t) => t.noOne === true));
  // The turns are read live: his answer or the sound's name since the last index pass wins over the table.
  const answered = refsOf(
    turns.filter(
      (t) => t.noOne === true || t.owner || Boolean(t.personId ?? t.name)
    )
  );
  const named =
    readIndex((db) =>
      lifeNamesOfTurns(
        db,
        lines.map((l) => l.ref)
      )
    ) ?? new Map<string, LifeName[]>();
  return withGuessesShown(
    lines.map((l) => ({ ...l, noOne: noOne.has(l.ref) })),
    people
  ).map((l) => {
    const name = named.get(l.ref)?.[0];
    return name?.byLife === true && !answered.has(l.ref)
      ? { ...l, speaker: lifeNameWords(name, people.nameOf) }
      : l;
  });
}

/**
 * A recording's lines, a page of them: its turns from Life's store (a unit's, or cut to a span), the words from the voice server.
 * Null when turns are shown but none has words.
 */
async function spokenPage(
  id: string,
  unit: Unit | undefined,
  span: Within | null,
  from: number,
  limit: number,
  people: People,
  open: typeof openStore,
  withLifeNames: boolean
) {
  if (!listening()) {
    return {
      cutCounts: new Map<string, number>(),
      lines: [],
      pending: false,
      total: 0,
      unavailable: false,
    };
  }
  const names = voiceNames(people.truth);
  const key = unit?.key ?? id;
  const deletions = deletionsNow();
  if (!unit && isGone(key, deletions)) {
    return {
      cutCounts: new Map<string, number>(),
      lines: [],
      pending: false,
      total: 0,
      unavailable: false,
    };
  }
  const read =
    span && isEmptySpan(span)
      ? {
          pending: false,
          prior: [],
          turns: [] as ReturnType<typeof turnsBetween>,
          unavailable: false,
        }
      : await withCaughtUpStore((store) => {
          const meta = unit ? null : conversationMetaOf(store, key);
          if (meta !== null && !meta.isLive) {
            return {
              pending: false,
              prior: [],
              turns: [] as ReturnType<typeof turnsBetween>,
              unavailable: false,
            };
          }
          const turns = span
            ? turnsOnUnitDay(
                turnsOverlapping(
                  store,
                  key,
                  span.at ?? "",
                  span.until ?? "9999",
                  names
                ),
                unit
              )
            : turnsOnUnitDay(
                turnsBetween(store, key, unit?.start, unit?.end, names),
                unit
              );
          const pending =
            meta !== null &&
            meta.isLive &&
            (meta.state === "uploaded" || meta.state === "transcribing");
          const first = turns[from];
          const prior =
            span && first && limit > 0
              ? turnsBefore(store, key, first, LEAD + 1, unit?.start, unit?.end)
              : turns.slice(Math.max(0, from - LEAD - 1), from);
          return { pending, turns, prior, unavailable: false };
        }, open).catch(() => ({
          pending: false,
          prior: [],
          turns: [] as ReturnType<typeof turnsBetween>,
          unavailable: true,
        }));
  const { pending, turns, unavailable } = read;
  const shown = turns.slice(from, from + limit);
  const prior = shown.length ? read.prior : [];
  const lead = turnsOnUnitDay(prior.slice(-LEAD), unit);
  const jobs = await transcripts([...lead, ...shown], {
    withTiming: span !== null,
  });
  // Re-read visibility & deletions after awaiting the voice server so turns deleted or cut mid-flight never reappear.
  if (isSourceHidden("voice") || !listening()) {
    return {
      cutCounts: new Map<string, number>(),
      lines: [],
      pending: false,
      total: 0,
      unavailable: false,
    };
  }
  const latestDeletions = deletionsNow();
  if (!unit && isGone(key, latestDeletions)) {
    return {
      cutCounts: new Map<string, number>(),
      lines: [],
      pending: false,
      total: 0,
      unavailable: false,
    };
  }
  const visibleTurns = shown.filter(
    (t) => !isGone(turnRef(t.jobId, t.turnIndex, t.at), latestDeletions)
  );
  const said = pageTranscript(
    visibleTurns,
    jobs,
    span,
    latestDeletions,
    lead,
    prior.length > LEAD
  );
  // A voice guess is shown here, in the display alone: the lines extraction and the episodes read never carry it.
  // Each line keeps its turn's place, so a page on starts after the last turn shown, not the last line.
  const place = new Map(
    shown.map((t, n) => [turnRef(t.jobId, t.turnIndex, t.at), from + n])
  );
  const heard = voiceLines(visibleTurns, said, people.resolve);
  const lines = (
    withLifeNames ? shownNames(heard, visibleTurns, people) : heard
  ).map((l) => ({ ...l, n: place.get(l.ref) }));
  const cutCounts = new Map(
    lines.map((l) => [
      refKeyOf(l.ref),
      latestDeletions.cuts.get(refKeyOf(l.ref))?.length ?? 0,
    ])
  );
  return !span &&
    visibleTurns.length > 0 &&
    lines.length === 0 &&
    from + shown.length >= turns.length
    ? null
    : { cutCounts, lines, pending, total: turns.length, unavailable };
}

/** Races `p` against `deadline` and `signal` so an in-flight transcript fetch never outlives `waitSeconds` or abort. */
const raceWithBudget = <T>(
  p: Promise<T>,
  deadline: number,
  signal?: AbortSignal
): Promise<T | "aborted"> =>
  Promise.race([
    p,
    abortableWait(Math.max(0, deadline - realTime()), signal).then(
      () => "aborted" as const
    ),
  ]);

/**
 * Reads a voice page, optionally waiting up to `within.waitSeconds` while a live recording is still transcribing.
 * Bounds the complete wait (including in-flight transcript requests) against an absolute deadline and `within.signal`,
 * preserves the last valid pending page across transient catch-up failures, and revalidates visibility and per-turn
 * deletions before returning.
 */
async function spokenPageWithWait(
  id: string,
  unit: Unit | undefined,
  span: Within | null,
  from: number,
  limit: number,
  people: People,
  open: typeof openStore,
  within: FetchOptions
) {
  const withLifeNames = within.withLifeNames ?? false;
  const waitSeconds = within.waitSeconds;
  const deadline =
    waitSeconds !== undefined && waitSeconds > 0
      ? realTime() + waitSeconds * 1000
      : undefined;
  const readOnce = () => {
    const p = spokenPage(
      id,
      unit,
      span,
      from,
      limit,
      people,
      open,
      withLifeNames
    );
    return deadline === undefined
      ? p
      : raceWithBudget(p, deadline, within.signal);
  };
  const first = await readOnce();
  if (first === "aborted") {
    return {
      cutCounts: new Map<string, number>(),
      lines: [],
      pending: true,
      total: 0,
      unavailable: false,
    };
  }
  let read = first;
  if (
    deadline === undefined ||
    read === null ||
    !(read.pending || read.unavailable)
  ) {
    return read;
  }
  const initialTotal = read.total;
  const pollMs = within.pollMs ?? TRANSCRIPT_POLL_MS;
  const isAborted = () => within.signal?.aborted === true;
  while (realTime() < deadline && !isAborted()) {
    await abortableWait(Math.min(pollMs, deadline - realTime()), within.signal);
    if (isAborted() || realTime() >= deadline) {
      break;
    }
    if (isSourceHidden("voice")) {
      return "hidden" as const;
    }
    const next = await readOnce();
    if (next === "aborted") {
      break;
    }
    if (next === null) {
      return null;
    }
    if (next.unavailable) {
      continue;
    }
    read = next;
    if (!next.pending || next.total > initialTotal) {
      break;
    }
  }
  if (isSourceHidden("voice")) {
    return "hidden" as const;
  }
  const key = unit?.key ?? id;
  const latestDeletions = deletionsNow();
  if (!listening() || (!unit && isGone(key, latestDeletions))) {
    return {
      cutCounts: new Map<string, number>(),
      lines: [],
      pending: false,
      total: 0,
      unavailable: false,
    };
  }
  return {
    ...read,
    lines: read.lines.filter(
      (l) =>
        !isGone(l.ref, latestDeletions) &&
        (latestDeletions.cuts.get(refKeyOf(l.ref))?.length ?? 0) ===
          (read.cutCounts.get(refKeyOf(l.ref)) ?? 0)
    ),
  };
}

const readSafeTitleBefore = (
  desc: Descriptor,
  e: SourceEvent,
  before: Date,
  deletions: Deletions
): string | undefined => {
  const isHidden = (msgId: string): boolean =>
    isGone(messageRefOf(e.source, msgId), deletions) ||
    isGone(msgId, deletions);
  try {
    return desc.messaging?.titleBefore?.(e.chat, before, isHidden);
  } catch {
    return undefined;
  }
};

const readEventHistoricalTitle = (
  e: SourceEvent,
  desc: Descriptor,
  o: {
    before: Date;
    cache: Map<string, string | undefined>;
    deletions: Deletions;
    keyOf: (source: string, key: string) => string;
    titledMap: ReadonlyMap<string, string>;
  }
): string | undefined => {
  const canonical = o.keyOf(e.source, e.chat);
  const id = `${e.source}\0${canonical}`;
  if (o.cache.has(id)) {
    return o.cache.get(id);
  }
  const resolved =
    o.titledMap.get(id) ??
    readSafeTitleBefore(desc, { ...e, chat: canonical }, o.before, o.deletions);
  o.cache.set(id, resolved);
  return resolved;
};

const readHistoricalPageEvents = (
  page: readonly SourceEvent[],
  titled: readonly TitledChat[],
  liveSources: readonly Descriptor[],
  before: Date | undefined
): SourceEvent[] => {
  if (before === undefined) {
    return [...page];
  }
  const byName = new Map(liveSources.map((s) => [s.name, s]));
  const keyOf = chatKeyNormalizerOf(liveSources);
  const titledMap = new Map(
    titled.map((t) => [`${t.source}\0${keyOf(t.source, t.key)}`, t.title])
  );
  const cache = new Map<string, string | undefined>();
  const deletions = deletionsNow();
  return page.map((e) => {
    const desc = byName.get(e.source);
    if (desc?.messaging?.hasLiveOnlyChatName === true) {
      return { ...e, chatName: undefined };
    }
    if (desc?.messaging?.titleBefore === undefined) {
      return e;
    }
    return {
      ...e,
      chatName: readEventHistoricalTitle(e, desc, {
        before,
        cache,
        deletions,
        keyOf,
        titledMap,
      }),
    };
  });
};

const boundsSuffixOf = (bounds?: { from?: string; to?: string }): string =>
  [
    bounds?.from !== undefined && bounds.from !== ""
      ? `\`from\` ${bounds.from}`
      : "",
    bounds?.to !== undefined && bounds.to !== "" ? `\`to\` ${bounds.to}` : "",
  ]
    .filter((part) => part !== "")
    .join(" and ");

const nextPageLinesOf = (
  next: string | undefined,
  titled: readonly TitledChat[],
  bounds?: { from?: string; to?: string }
): string[] => {
  if (next === undefined) {
    return [];
  }
  if (titled.length === 0) {
    return [`(earlier not shown: the same call with \`before\` ${next})`];
  }
  const byChat = titled.map((t) => `\`chat\` ${t.source}:${t.key}`).join(", ");
  const range = boundsSuffixOf(bounds);
  const withRange = range === "" ? "" : ` and ${range}`;
  if (titled.length === 1) {
    return [
      `(earlier not shown: read ${byChat} with \`before\` ${next}${withRange})`,
    ];
  }
  return [
    `(earlier not shown: the same call with \`before\` ${next} (or read ${byChat} with \`before\` ${next}${withRange}))`,
  ];
};

/** Matched-chat header lines for titled `read_chat_history --who` fallbacks, showing each chat's key, last indexed date, and sendability. */
export const readTitledChatLines = (
  titled: readonly TitledChat[],
  sendSources: readonly Descriptor[] = enabledSources()
): string[] =>
  titled.map((t) => {
    const takes = chatTakesLinesOf(
      t.key,
      sendSources.filter((s) => s.name === t.source)
    );
    const title = redact(t.title).replaceAll(/\s+/gu, " ").trim();
    const suffix = takes.length > 0 ? ` ${takes.join(" ")}` : "";
    return `(matched chat: ${t.source} ${t.key} "${title}", last ${t.lastDate}${suffix})`;
  });

/**
 * `bun life memory chats --who <name|handle> | --chat <id> [--from d] [--to d] [--before instant]`: the latest 200
 * messages inside the range, deleted ones included (marked deleted), today included. `--chat`: that chat, from
 * WhatsApp's and the bridges' archives and iMessage, 7 days without `from`. `--who`: a person (as `read_people_and_organizations` reads a name,
 * `meant`) or a handle no one is known by: their one-to-one chats and what they wrote in groups, found through their
 * units in the index (`readPersonUnits`), all history without `from`; a `--who` no one is known by that titles chats (`readChatsTitled`) reads those chats across all indexed history and lists each matched chat with its sendability. `before` (exclusive) pages back: each answer
 * names the next one.
 */
const chatPageSpanLinesOf = (o: {
  end: Date;
  from?: string;
  isFullHistory: boolean;
  shown: number;
  start: Date;
}): string[] => {
  const fromLabel = o.isFullHistory
    ? (o.from ?? "From the first")
    : localDate(o.start.toISOString());
  const head = `${fromLabel} to ${localDate(o.end.toISOString())} (the latest ${o.shown} messages)`;
  if (o.from !== undefined || o.isFullHistory) {
    return [head];
  }
  return [
    head,
    `(no \`from\`: ${Math.round((o.end.getTime() - o.start.getTime()) / DAY)} days; give \`from\` to read further back)`,
  ];
};

const readPageSlice = (
  res: ReturnType<typeof readWhoChats>,
  liveSources: readonly Descriptor[],
  before: string | undefined,
  limit = PAGE
): { next: string | undefined; page: SourceEvent[] } => {
  const { next, taken } = newestDays(
    res.events.toReversed(),
    (e) => e.at,
    limit,
    before
  );
  const historicalBefore =
    res.isHistoricalBefore && before !== undefined
      ? new Date(before)
      : undefined;
  return {
    next,
    page: readHistoricalPageEvents(
      taken.toReversed(),
      res.titled,
      liveSources,
      historicalBefore
    ),
  };
};

/** What a message cut to fit a page ends with. */
const CUT_MESSAGE = " [cut: too long for this page; `fetch` its id]";

/**
 * A page of messages: the latest 200 (`PAGE`), or the newest that fit `budget` characters whole, so a reader short of room
 * loses the oldest, never the newest, and pages back from the true edge. The newest instant alone over it is cut to fit.
 */
export async function readChatsPage(
  o: {
    before?: string;
    chat?: string;
    from?: string;
    to?: string;
    who?: string;
  },
  givenSources?: Partial<Tables["CHATS"]>,
  liveSources: readonly Descriptor[] = enabledSources(),
  budget = Number.POSITIVE_INFINITY
) {
  if (!(o.who || o.chat)) {
    return null;
  }
  const people = await readPeople();
  // A caller that names its sources means a chat of theirs, whatever its key.
  if (o.chat === MAIL_LIST && givenSources === undefined) {
    return mailListPage(o, tables().SEARCHED_MAIL, people, budget);
  }
  const sources = givenSources ?? tables().CHATS;
  const target = scopedChatTargetOf(o.chat, sources);
  const query = { ...o, chat: target.chat };
  const before = o.before ? new Date(o.before).toISOString() : undefined;
  const known = o.who ? meant(o.who, people).known : undefined;
  const ref = known ? `person:${known}` : `${UNKNOWN}${o.who}`;
  const res = readWhoChats(
    query,
    known,
    ref,
    query,
    before,
    target.sources,
    people,
    liveSources
  );
  if (res.person && !known && res.events.length === 0) {
    return asData([
      ...unread(res.failed),
      `(${nameRefusalOf(o.who as string, people)})`,
    ]);
  }
  const metaSources =
    target.source === undefined
      ? [...liveSources]
      : liveSources.filter((s) => s.name === target.source);
  const sent = sentDraftsNow();
  const canonicalChatOf = canonicalChatResolver();
  const style = await readChatsStyleLines(
    { chat: target.chat, source: target.source, sources: metaSources },
    known && ref,
    people,
    () => sent
  );
  const about =
    res.titled.length > 0
      ? readTitledChatLines(res.titled, liveSources)
      : chatTakesLinesOf(target.chat, metaSources);
  const textOfPage = (
    { next, page }: ReturnType<typeof readPageSlice>,
    isWhole = false
  ) =>
    asData([
      ...chatPageSpanLinesOf({
        end: res.end,
        from: o.from,
        isFullHistory: res.person || res.titled.length > 0,
        shown: isWhole ? PAGE : page.length,
        start: res.start,
      }),
      ...unread(res.failed),
      ...style,
      ...about,
      ...nextPageLinesOf(next, res.titled, { from: o.from, to: o.to }),
      ...chatLinesOf(page, people, undefined, sent, canonicalChatOf),
    ]);
  let slice = readPageSlice(res, liveSources, before);
  let text = textOfPage(slice, true);
  let limit = slice.page.length;
  while (text.length > budget && limit > 1) {
    limit = Math.max(
      1,
      Math.min(limit - 1, Math.floor((limit * budget) / text.length))
    );
    slice = readPageSlice(res, liveSources, before, limit);
    text = textOfPage(slice);
  }
  if (text.length > budget) {
    const { next, page } = slice;
    const bare = textOfPage({
      next,
      page: page.map((e) => ({ ...e, text: "" })),
    });
    const room = Math.floor((budget - bare.length) / page.length);
    text = textOfPage({
      next,
      page: page.map((e) => {
        const safe = redact(e.text);
        return safe.length <= room
          ? { ...e, text: safe }
          : {
              ...e,
              text: `${clip(safe, Math.max(1, room - CUT_MESSAGE.length))}${CUT_MESSAGE}`,
            };
      }),
    });
  }
  return text;
}

/** The sources that could not be read, said in one line; nothing when none. */
const unread = (names: string[]) =>
  names.length > 0 ? [`(could not read: ${names.join(", ")})`] : [];

/** How far back a chat counts as one he writes in (audit 5). */
const WROTE_DAYS = 60;

/**
 * The replies he owes up to `end` (`owed`, apps/server/src/memory/lookups/open-items.ts), as open items for `read_day`: in a 1:1 chat (its source can tell
 * a group) of his last 60 days, the last word is theirs. Who wrote is the person's name when Life has one.
 */
export async function repliesOwed(
  end: Date,
  existingPeople?: People
): Promise<Candidate[]> {
  const people = existingPeople ?? (await readPeople());
  const from = new Date(end.getTime() - WROTE_DAYS * DAY).toISOString();
  const { events } = readChatHistory(
    { from, to: end.toISOString() },
    tables().CHATS
  );
  const direct = (e: SourceEvent, others: number) =>
    isDirect(e.source, e.chat, others);
  return owed(events, direct).map((e) => ({
    at: e.at,
    id: e.id,
    kind: "reply",
    line: `- ${e.id} ${localDate(e.at)} reply owed: ${namedSenderOf(e, people)} wrote "${clip(redact(e.text).replaceAll(/\s+/g, " "), 200)}" (\`chats --chat ${e.chat}\`)`,
    person: people.resolve(e.sender, e.source) ?? undefined,
    said: localDate(e.at),
  }));
}
