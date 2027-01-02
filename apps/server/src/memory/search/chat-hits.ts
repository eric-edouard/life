import { fuse } from "../../core/fusion";
import { redact } from "../../core/redact";
import type { SourceEvent } from "../../records/source";
import { chatGroups } from "../../records/source";
import { isSentDraft } from "../communication-styles/style-samples";
import type { People } from "../people/read-people";
import { readPeople } from "../people/read-people";
import { localTime } from "../time/zone-store";
import type { DayRange } from "../time/zone-time";
import { callSpanOf } from "../units/call-line";
import {
  boundedPassagesOf,
  readPassageCandidates,
  readPassages,
} from "../units/passages";
import { kindOf, sourceOf } from "../units/sources";
import { dayUnitId } from "../units/unit-ids";
import { messageLine } from "../units/unit-lines";
import { textOf, unitTitle } from "../units/units";
import { focus } from "./text-match";
import { readNearest } from "./vectors";

/** A message longer than this (a note's whole text) shows in `search` as its lines holding a word, cut to it. */
const HIT_MAX = 1000;

/** A mail in `search` shows its lines holding a word, cut to this. */
const MAIL_MAX = 200;

/** Mail is the longest per hit: its section stops at this, `fetch <unit>` reads a thread whole. */
export const MAIL_HITS = 5;

interface PassageRanking {
  candidates: ReturnType<typeof readPassageCandidates>;
  near: string[];
}

/** Stored source-backed passages, ranked by the same text hashes for words and meaning. */
export async function chatHits(
  words: string,
  range: DayRange = {},
  vector?: number[],
  ranking?: PassageRanking,
  limit?: number
) {
  const candidates =
    ranking?.candidates ??
    readPassageCandidates(words, range, false, undefined, !!vector);
  const { held } = candidates;
  const near = ranking?.near ?? readNearest(vector, () => candidates.hashes);
  const max = limit === undefined ? 10 : Math.min(10, limit);
  const best = fuse([near, held])
    .slice(0, max)
    .map(([id]) => id);
  const rows = boundedPassagesOf(
    readPassages(range, false, undefined, best),
    words,
    range,
    near
  );
  const byId = new Map(rows.map((p) => [p.id, p]));
  const found = best
    .flatMap((id) => byId.get(id)?.events ?? [])
    .sort((a, b) => a.at.localeCompare(b.at))
    .map((e) => ({ ...e, text: focus(redact(e.text), words, HIT_MAX) }));
  const cut = candidates.count - best.filter((id) => held.includes(id)).length;
  return [
    ...(cut ? [notShown(cut)] : []),
    ...(found.length
      ? chatLinesOf(
          found,
          await readPeople(),
          new Set(best.flatMap((id) => byId.get(id)?.unit ?? []))
        )
      : ["(nothing found)"]),
  ];
}

/** Stored mail messages grouped into thread-days after ranking, preserving source refs and fetch ids. */
export async function mailHits(
  words: string,
  range: DayRange = {},
  vector?: number[],
  ranking?: PassageRanking,
  limit?: number
) {
  const candidates =
    ranking?.candidates ??
    readPassageCandidates(words, range, true, undefined, !!vector);
  const { held } = candidates;
  const near = ranking?.near ?? readNearest(vector, () => candidates.hashes);
  const rows = boundedPassagesOf(
    readPassages(range, true, undefined, [...new Set([...near, ...held])]),
    words,
    range,
    near
  );
  const byId = new Map(rows.map((p) => [p.id, p]));
  const shown = new Map<string, (typeof rows)[number]>();
  const unitsOf = (ids: string[]) => [
    ...new Set(
      ids.flatMap((id) => {
        const p = byId.get(id);
        if (!p) {
          return [];
        }
        if (!shown.has(p.unit)) {
          shown.set(p.unit, p);
        }
        return [p.unit];
      })
    ),
  ];
  const heldUnits = unitsOf(held);
  const nearUnits = unitsOf(near);
  const max = limit === undefined ? MAIL_HITS : Math.min(MAIL_HITS, limit);
  const top = fuse([nearUnits, heldUnits])
    .slice(0, max)
    .flatMap(([id]) => shown.get(id) ?? []);
  if (!top.length) {
    return ["(nothing found)"];
  }
  const people = await readPeople();
  const cut =
    candidates.count - top.filter((p) => heldUnits.includes(p.unit)).length;
  return [
    ...(cut ? [notShown(cut)] : []),
    ...top.flatMap((p) => {
      const e = p.events[0];
      if (e === undefined) {
        return [];
      }
      const safe = redact(e.text);
      const body =
        e.chatName !== undefined && e.chatName !== ""
          ? safe.slice(safe.indexOf("\n") + 1 || safe.length)
          : safe;
      return [
        `- ${p.unit} ${localTime(e.at)} ${namedSenderOf(e, people)}: "${redact(unitTitle(e))}" ${focus(body, words, MAIL_MAX).replaceAll(/\s*\n\s*/g, " / ")}`,
      ];
    }),
  ];
}

/** How many matches of the words a section left out, and how to read them. */
const notShown = (n: number) =>
  `(${n} more matches not shown: narrow with \`from\`/\`to\`)`;

/** Who wrote a message, named as everywhere else: the directory, inferred people, and the handles the owner named. */
export function namedSenderOf(
  e: SourceEvent,
  { names, resolve }: Pick<People, "names" | "resolve">
) {
  const who = e.fromMe ? null : resolve(e.sender, e.source);
  return e.fromMe
    ? "me"
    : ((who !== null && who !== "" ? names.get(who) : undefined) ?? e.sender);
}

/**
 * Where to read more of messages `read_chat_history` does not read: an imported conversation whole by its id, a note's versions
 * by the units memory has (`units`) of their days.
 */
export function noteUnits(list: SourceEvent[], units: Set<string>) {
  const [first] = list;
  if (first && sourceOf(first.source).imported === true) {
    return `fetch ${first.chat}`;
  }
  const ids = [...new Set(list.map(dayUnitId))].filter((id) => units.has(id));
  return ids.length > 0 ? `fetch ${ids.join(", ")}` : "no unit in memory";
}

/**
 * Messages as lines, a heading for each chat when it changes: where to read more, `chats --chat` for a chat app's,
 * `fetch` for the others' (`noteUnits`). A chat's line ends with the message's id and, beside a name, its sender's id: the
 * values a draft's `onMessage` and `mentions` take.
 */
export function chatLinesOf(
  events: SourceEvent[],
  people: Pick<People, "names" | "resolve">,
  units = new Set<string>(),
  sentDrafts?: ReadonlySet<string>,
  canonicalChatOf?: (source: string, chat: string) => string
) {
  const byChat = chatGroups(events);
  return [...byChat.values()].flatMap((list) => {
    const [first] = list;
    const isChat = first !== undefined && kindOf(first.source) === "chat";
    const more = isChat ? `chat ${first.chat}` : noteUnits(list, units);
    return [
      "",
      `## ${redact(first?.chatName ?? first?.chat ?? "")} (${first?.source}, ${more})`,
      ...list.map((e) => {
        const who = namedSenderOf(e, people);
        const line = messageLine(
          localTime(e.at),
          who,
          redact(textOf(e)),
          e.deleted
        );
        // A picked-up call's supported recording window: what `fetch` cuts its recording to (`at`, `until`).
        const call =
          e.phoneCall?.seconds !== undefined && e.phoneCall.seconds !== 0
            ? callSpanOf(e)
            : null;
        const viaLife =
          isChat &&
          e.fromMe &&
          sentDrafts !== undefined &&
          isSentDraft(sentDrafts, e.source, e.chat, e.text, canonicalChatOf);
        return isChat
          ? `${line} [id ${e.id}${e.fromMe || e.sender === who ? "" : `; sender ${e.sender}`}${call ? `; call at ${call.at} until ${call.until}` : ""}${viaLife ? "; sent via Life" : ""}]`
          : line;
      }),
    ];
  });
}
