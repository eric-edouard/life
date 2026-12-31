import { clock, DAY } from "../../core/clock";
import { redact } from "../../core/redact";
import type { SourceEvent } from "../../records/source";
import { messageRefOf } from "../corrections/deletions";
import type { People } from "../people/read-people";
import { meant } from "../people/read-people";
import { namedSenderOf } from "../search/chat-hits";
import { dayRanges, localTime } from "../time/zone-store";
import type { Tables } from "../units/sources";
import { asData } from "../units/unit-lines";
import { clip } from "../units/units";
import { readChatHistory } from "./chat-events";

// His mail as a list, newest first, for `read_chat_history` with `chat: "mail"`: what arrived lately, or one sender's.

/** The `chat` that asks for his mail instead of a chat. */
export const MAIL_LIST = "mail";
/** How many mails a page lists. */
const PAGE = 50;
/** How far back a list looks without `from`: all mail, and one sender's. */
const DAYS = 7;
const DAYS_OF_ONE = 90;
/** How much of a mail's words its line shows: enough to tell what it is; `fetch` opens the rest. */
const SHOWN_CHARS = 160;

/** The mails of the threads `who` wrote in or was written to: a person Life knows, else words in an address or subject (a shop's newsletter). */
function mailsOf(who: string, events: SourceEvent[], people: People) {
  const { known } = meant(who, people);
  const words = who.toLowerCase();
  const isTheirs = (e: SourceEvent) => {
    const handles = [e.sender, ...(e.recipients ?? [])];
    return known === undefined
      ? [...handles, e.chatName ?? ""].join(" ").toLowerCase().includes(words)
      : handles.some((h) => people.resolve(h, e.source) === `person:${known}`);
  };
  const threads = new Set(
    events.filter(isTheirs).map((e) => `${e.source}|${e.chat}`)
  );
  return events.filter((e) => threads.has(`${e.source}|${e.chat}`));
}

function lineOf(e: SourceEvent, people: People) {
  const subject = redact(e.chatName ?? "").trim();
  const text = redact(e.text).replaceAll(/\s+/gu, " ").trim();
  const words = text.startsWith(subject) ? text.slice(subject.length) : text;
  const newsletter = e.bulk === true ? " [newsletter]" : "";
  return `- ${localTime(e.at)} ${namedSenderOf(e, people)}: "${subject}"${newsletter} ${clip(words.trim(), SHOWN_CHARS)} (${messageRefOf(e.source, e.id)})`;
}

/** A page of his mail, newsletters included, as many whole lines as fit `budget`. */
export function mailListPage(
  o: { before?: string; from?: string; to?: string; who?: string },
  sources: Partial<Tables["SEARCHED_MAIL"]>,
  people: People,
  budget = Number.POSITIVE_INFINITY
) {
  const now = clock();
  const before = o.before === undefined ? now : new Date(o.before);
  const limit = before < now ? before : now;
  const ranges = dayRanges(o.from, o.to, limit);
  const end = ranges.at(-1)?.to ?? limit.toISOString();
  const days = o.who === undefined ? DAYS : DAYS_OF_ONE;
  const from =
    o.from === undefined
      ? new Date(Date.parse(end) - days * DAY).toISOString()
      : (ranges[0]?.from ?? end);
  const read = readChatHistory({ from, to: end }, sources);
  const found = (
    o.who === undefined ? read.events : mailsOf(o.who, read.events, people)
  ).toReversed();
  const head = [
    ...(read.failed.length > 0
      ? [`(could not read: ${read.failed.join(", ")})`]
      : []),
    ...(o.from === undefined
      ? [`(the ${days} days before ${localTime(end)}; \`from\` reads further)`]
      : []),
    ...(found.length === 0 ? ["(no mail found)"] : []),
  ];
  const pageOf = (count: number) => {
    // Mails of one instant stay on one page, so `before` never steps over one.
    const last = found[count - 1]?.at;
    const shown = found.filter((e, i) => i < count || e.at === last);
    const more =
      shown.length < found.length
        ? [`(earlier not shown: the same call with \`before\` ${last})`]
        : [];
    return asData([...head, ...shown.map((e) => lineOf(e, people)), ...more]);
  };
  let count = Math.min(PAGE, found.length);
  let text = pageOf(count);
  while (text.length > budget && count > 1) {
    count =
      Math.min(count - 1, Math.floor((count * budget) / text.length)) || 1;
    text = pageOf(count);
  }
  return text;
}
