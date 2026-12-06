import { z } from "zod";
import {
  MENTIONS_READ,
  MoveReply,
  type ReadReply,
} from "../records/read-reply";
import type { SourceEvent } from "../records/source";
import { folded, locate } from "./quote-check";
import { checkedEntries } from "./run";
import { textOf } from "./units";

// The moves the mentions read lists when it reads an exchange: their shape, and the code that checks a reply's moves
// against the messages. Never stored: the replies are (`memory/read-replies.ts`), the moves are worked out when read.
// The retired connection and conflict reads' stored lines are never read here.

const cited = { line: z.int().min(0), quote: z.string() };
/** A move of the mentions read: someone not in the conversation talked about, or what a writer says of their own mind. */
const MentionsMove = z.discriminatedUnion("code", [
  z.object({
    code: z.literal("mention"),
    kind: z.enum(["fact", "judgement"]),
    purpose: z.enum([
      "informs",
      "plans",
      "complains",
      "praises",
      "worries",
      "asks_advice",
      "jokes",
    ]),
    reported: z.boolean(),
    scope: z.enum(["act", "person"]),
    tone: z.enum(["positive", "neutral", "negative"]),
    who: z.string().min(1).max(80),
    ...cited,
  }),
  z.object({
    code: z.literal("feels"),
    valence: z.enum(["positive", "negative"]),
    ...cited,
  }),
  z.object({ code: z.enum(["intends", "wants", "believes"]), ...cited }),
]);
type Listed = z.infer<typeof MentionsMove>;
/** The code of a move. */
export type Code = Listed["code"];
/** Whose words: the owner's (`me`) or the other person's (`them`). */
export type Side = "me" | "them";
/** A move as code checks it: its words found on their line, who wrote it and when from the message. */
export type Move = Pick<Listed, "line" | "quote"> & {
  at: string;
  by: Side;
  code: Code;
  who?: string;
};
/** One exchange of a checked reply: its moves. */
export type CheckedExchange = ReturnType<
  typeof checkedMoves
>["exchanges"][number];
/** One exchange of a reply; its moves are checked one by one (`movesOf`). */
export const ExchangeEntry = z.object({
  exchange: z.int().min(0),
  moves: z.array(z.unknown()),
});

/** An exchange of a batch: its messages, from line `start` of the batch. */
interface Span {
  end: number;
  messages: SourceEvent[];
  start: number;
}

/**
 * The words of a move and the line they are on, inside its exchange: the quote found there (`locate`, the cited line
 * first), else, for a quote too short for `locate`, the cited line whole when the quote is in it.
 */
function quoted(m: Listed, span: Span) {
  const texts = span.messages.map((e) => textOf(e));
  const at = m.line - span.start;
  const found = locate(m.quote, texts, at);
  if (found) {
    return { line: span.start + found.line, verbatim: found.verbatim };
  }
  const whole = texts[at] ?? "";
  const quote = folded(m.quote).out.trim();
  return quote && folded(whole).out.includes(quote)
    ? { line: m.line, verbatim: whole }
    : null;
}

/**
 * The moves of one exchange code accepts: a known code, on a line of the exchange that is not a call, its words found
 * there. Every one is kept.
 */
function movesOf(raw: unknown[], span: Span) {
  const { entries } = checkedEntries(
    raw,
    MentionsMove,
    // A line can hold a mention of each person talked about.
    (m) => `${m.line}|${m.code}|${"who" in m ? m.who : ""}`,
    (key) => {
      const line = Number.parseInt(key, 10);
      return line >= span.start && line < span.end;
    }
  );
  let offLine = 0;
  const moves = entries.flatMap((m) => {
    const found = quoted(m, span);
    const message = found ? span.messages[found.line - span.start] : undefined;
    if (!(found && message) || message.phoneCall) {
      return [];
    }
    offLine += found.line === m.line ? 0 : 1;
    return [
      {
        ...m,
        at: message.at,
        by: message.fromMe ? "me" : "them",
        line: found.line,
        quote: found.verbatim,
      } as Move,
    ];
  });
  return { dropped: raw.length - moves.length, moves, offLine };
}

/**
 * A reply's moves as code accepts them, exchange by exchange. An exchange is one the batch really holds, named by its
 * first line (`starts`), once; a move stays inside its exchange; who made it and when come from the message, never
 * from the reply. Throws on a reply that is not one. `dropped`: moves refused; `offLine`: quotes found on another
 * line of their exchange; `missing`: exchanges of the batch the reply left out or got wrong.
 */
export function checkedMoves(
  reply: unknown,
  messages: SourceEvent[],
  starts: number[]
) {
  const spans = new Map(
    starts.map((start, i): [number, Span] => {
      const end = starts[i + 1] ?? messages.length;
      return [start, { end, messages: messages.slice(start, end), start }];
    })
  );
  const { entries } = checkedEntries(
    MoveReply.shape.reply.parse(reply).exchanges,
    ExchangeEntry,
    (x) => String(x.exchange),
    (key) => spans.has(Number(key))
  );
  const counts = {
    dropped: 0,
    missing: starts.length - entries.length,
    offLine: 0,
  };
  const exchanges = entries.map((x) => {
    const { dropped, moves, offLine } = movesOf(
      x.moves,
      spans.get(x.exchange) as Span
    );
    counts.dropped += dropped;
    counts.offLine += offLine;
    return { exchange: x.exchange, moves };
  });
  return { ...counts, exchanges };
}

/**
 * Every exchange the stored lines hold for the mentions read, checked, by its first message's key; only lines whose messages are
 * all in `events`. An exchange read again after it grew counts once, from its newest line (lines oldest first).
 * `messages`: the messages of the line that read it, which a move's `line` indexes.
 */
export function checkedOf(
  lines: ReadReply[],
  events: Map<string, SourceEvent>
) {
  const out = new Map<string, CheckedExchange & { messages: SourceEvent[] }>();
  for (const line of lines) {
    if (line.read !== MENTIONS_READ) {
      continue;
    }
    const messages = line.messages.flatMap((id) => events.get(id) ?? []);
    if (messages.length === line.messages.length) {
      const checked = checkedMoves(line.reply, messages, line.starts);
      for (const x of checked.exchanges) {
        out.set(line.messages[x.exchange] as string, { ...x, messages });
      }
    }
  }
  return out;
}
