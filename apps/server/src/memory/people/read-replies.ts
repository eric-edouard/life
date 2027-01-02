import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { BoundedCache } from "../../core/cached";
import { DAY, iso } from "../../core/clock";
import { digest } from "../../core/hash";
import type { FileCursor } from "../../core/jsonl";
import {
  readAppended,
  readAppendedMatching,
  readLogSince,
} from "../../core/jsonl";
import { isPromptFamily } from "../../models/prompt-parts";
import type { AskedRead, ReadName } from "../../records/model-analysis-result";
import {
  ALL_READ_NAMES,
  ARRIVAL_CONFIRM_READ,
  LeftReply,
  ModelAnalysisResult,
  VOICE_NAMING_READ,
} from "../../records/model-analysis-result";
import { checkedEntries } from "../runs/run";
import { READ_REPLIES, readReplyPath } from "../store/memory-paths";
import { ExchangeEntry } from "./moves";

// The store of a model's reads (docs/glossary.md, "read reply"): each reply kept as given (a voice naming's after `checkedVoices`) in
// memory/read-replies/ (model output is expensive), what is pending derived from the stored lines (`hasReplyFor`). The
// one reader of that folder (or of a trial's); its one writer is `store-reply.ts`.

/** The prompt of each read; the mentions read's moves are `MentionsMove`, `memory/people/moves.ts`, the summary's is `memory/people/conversation-summaries.ts`, the voice naming's `memory/people/voice-naming.ts`. */
export const READS = {
  arrival_appointment: { prompt: "memory-arrival-appointment.v4" },
  conversation_summary: { prompt: "memory-conversation-summary.v2" },
  day_record: { prompt: "memory-day-record.v2" },
  mentions: { prompt: "memory-mentions.v2" },
  voice_naming: { prompt: "memory-voice-naming.v5" },
} satisfies Record<AskedRead, { prompt: string }>;
const isAsked = (read: ReadName): read is AskedRead => read in READS;
/** The digest of a prompt's text, stored beside its name and never matched on. */
export const promptDigestOf = (text: string) => digest("sha256", text, 16);

/** The month files of a folder of replies (memory's, or a trial's), oldest month first. */
const filesOf = (dir: string) =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((n) => n.endsWith(".jsonl"))
        .sort()
        .map((n) => join(dir, n))
    : [];

/** A file's stored lines, by `readAppended` (its new lines only). */
const readReplyFile = (file: string) =>
  readAppended<ModelAnalysisResult, ModelAnalysisResult[]>(
    file,
    ModelAnalysisResult,
    () => [],
    (all, line) => {
      all.push(line);
    }
  );

const KNOWN_READS: readonly unknown[] = ALL_READ_NAMES;

const isRequestedOrUnknownRead = (parsed: unknown, read: ReadName): boolean => {
  if (typeof parsed !== "object" || parsed === null || !("read" in parsed)) {
    return true;
  }
  const kind = Reflect.get(parsed, "read");
  return kind === read || !KNOWN_READS.includes(kind);
};

/**
 * What of a voice naming line stays in memory: its guesses and the keys of the turns no one had named (`unnamedTurnKey`),
 * all its readers use. A named turn's key leaves "" in its place, so the line numbers a guess cites still hold.
 */
const keepUnnamedKeys = (line: ModelAnalysisResult): ModelAnalysisResult => ({
  ...line,
  messages: line.messages.map((k) => (k.includes(" voice:") ? k : "")),
});

/** A file's stored lines of one `read` kind, skipping recognized unrelated rows before Zod validation while still validating unknown discriminators. */
const readReplyFileByRead = (
  file: string,
  read: ReadName
): ModelAnalysisResult[] =>
  readAppendedMatching<ModelAnalysisResult, ModelAnalysisResult[]>(
    file,
    ModelAnalysisResult,
    {
      add: (all, line) => {
        if (line.read === read) {
          all.push(line);
        }
      },
      isMatch: (parsed) => isRequestedOrUnknownRead(parsed, read),
      ...(read === VOICE_NAMING_READ ? { keep: keepUnnamedKeys } : {}),
      key: read,
      start: () => [],
    }
  );

/** The stored lines of each file of the folder `where`, oldest first. */
export const readReplies = (where = READ_REPLIES) =>
  filesOf(where).map(readReplyFile);

/** The stored lines of one `read` kind from each file of `where`, oldest first (a voice naming's as `keepUnnamedKeys`). */
export const readRepliesOfRead = (
  read: ReadName,
  where = READ_REPLIES
): ModelAnalysisResult[][] =>
  filesOf(where).map((file) => readReplyFileByRead(file, read));

/**
 * The stored lines of one `read` kind from the month files an instant window touches (replies are filed by their first
 * message's UTC month): a reader of recent replies never reads every year or unrelated read kinds.
 */
export const readRepliesSince = (
  since: string,
  read: ReadName,
  where = READ_REPLIES
): ModelAnalysisResult[] =>
  filesOf(where)
    .filter((f) => f >= readReplyPath(since, where))
    .flatMap((file) => readReplyFileByRead(file, read));

/** The stored lines of one `read` kind from the month files of `months` (`YYYY-MM`), one list each (none: empty). */
export const readRepliesOfMonths = (
  months: readonly string[],
  read: ReadName,
  where = READ_REPLIES
): ModelAnalysisResult[][] =>
  [...new Set(months)].map((m) =>
    readReplyFileByRead(readReplyPath(m, where), read)
  );

/** A confirmed arrival: new lines of a unit his engine confirmed leave something for him (an ask, a promise). */
export interface ConfirmedArrival {
  at: string;
  /** The keys of the messages the confirm read, oldest first. */
  messages: string[];
  /** Who wrote them, as read (never him). */
  people: string[];
  unit: string;
  /** Whether it wakes an agent: something left above low priority (a low one is kept for the night alone, quietly). */
  wakes: boolean;
}

/**
 * The one rule of what is a confirmed arrival: a confirm line, of any prompt version, that leaves something for him
 * (from v3 a thing `left`, which wakes an agent unless every one is low; before it `isActionable`), the newest (by
 * `at`) of those ending at the same message (the agent service's wake id), so a message wakes one agent. An older prompt's yes
 * still counts: the reader reads only today's lines, so a prompt bumped before the night would otherwise leave that
 * day's confirmed units unread (an importance-1 reply keeping a promise). Read by extraction's choice of units (every
 * one) and the agent service's wake (`wakes`), never decided twice.
 */
export const confirmedArrivalsOf = (
  lines: ModelAnalysisResult[]
): ConfirmedArrival[] => [
  ...new Map(
    lines
      .flatMap((l) => {
        if (l.read !== ARRIVAL_CONFIRM_READ) {
          return [];
        }
        const left = LeftReply.safeParse(l.reply).data?.left;
        return (left ? left.length > 0 : l.reply.isActionable === true)
          ? [
              {
                at: l.at,
                messages: l.messages,
                people: l.people,
                unit: l.unit,
                wakes: left ? left.some((x) => x.priority !== "low") : true,
              },
            ]
          : [];
      })
      .toSorted((a, b) => a.at.localeCompare(b.at))
      .map((a) => [a.messages.at(-1), a])
  ).values(),
];

/**
 * The confirmed arrivals stored since the instant `since`. A confirm is filed by its first line's month, at most two
 * days before it was made (the reader reads yesterday's voice too), so the files from two days before `since` are read.
 */
export const readConfirmedArrivals = (since: string, where = READ_REPLIES) =>
  confirmedArrivalsOf(
    readRepliesSince(
      iso(Date.parse(since) - 2 * DAY),
      ARRIVAL_CONFIRM_READ,
      where
    )
  ).filter((a) => a.at >= since);

/** How many replies may leave an exchange out before it counts as read anyway: a model that always skips it is not asked forever. */
export const OMITTED_TRIES = 3;

/**
 * The exchanges an exchange-shaped reply (`{exchanges: [{exchange}]}`, numbered by their first line) answered with an
 * entry its reader takes (`ExchangeEntry`); undefined
 * for a reply of another shape, which answers all it was asked.
 */
const answeredStartsOf = (reply: unknown) => {
  const list =
    typeof reply === "object" && reply !== null && "exchanges" in reply
      ? reply.exchanges
      : undefined;
  return Array.isArray(list)
    ? new Set(
        checkedEntries(
          list,
          ExchangeEntry,
          (e) => String(e.exchange),
          () => true
        ).entries.map((e) => e.exchange)
      )
    : undefined;
};
/** Per read, how many replies read each exchange (the digest of its message keys); one that answered it counts as `OMITTED_TRIES`. */
type ReplyIndex = Record<AskedRead, Map<string, number>>;
interface KeptIndex {
  cursors: Map<string, FileCursor>;
  index: ReplyIndex;
}
const MAX_REPLY_INDEXES = 4;
// Weight 1 each: the live folder's index stays whatever its size, trial and test folders are bounded by count.
const indexes = new BoundedCache<string, KeptIndex>(MAX_REPLY_INDEXES);
const exchangeOf = (keys: readonly string[]) =>
  digest("sha256", keys.join("\0"), 16);

function addLine(index: ReplyIndex, line: ModelAnalysisResult) {
  const { read } = line;
  if (
    !(isAsked(read) && isPromptFamily(line.madeBy.prompt, READS[read].prompt))
  ) {
    return;
  }
  const answered = answeredStartsOf(line.reply);
  for (const [i, start] of line.starts.entries()) {
    const exchange = exchangeOf(line.messages.slice(start, line.starts[i + 1]));
    index[read].set(
      exchange,
      (answered?.has(start) ?? true)
        ? OMITTED_TRIES
        : (index[read].get(exchange) ?? 0) + 1
    );
  }
}

/** Adds each file's new lines to `kept`; false when a file it read was replaced or is gone, so it must be built again. */
function addNewLines(kept: KeptIndex, files: string[]) {
  if ([...kept.cursors.keys()].some((f) => !files.includes(f))) {
    return false;
  }
  for (const file of files) {
    const before = kept.cursors.get(file);
    const { cursor, reset, rows } = readLogSince(
      file,
      before,
      ModelAnalysisResult
    );
    if (before && reset) {
      return false;
    }
    for (const line of rows) {
      addLine(kept.index, line);
    }
    if (cursor) {
      kept.cursors.set(file, cursor);
    }
  }
  return true;
}

/**
 * Which exchanges each read's current prompt has read (its versioned name: a version changes only when the meaning
 * does, so the digest is never matched on). Built once per folder, then each call costs one stat per month file and
 * parses only appended lines, into the same index. It keeps its own cursors and no stored line: the folder outgrew
 * the fold cache's byte budget, which rebuilt it whole on every call.
 */
export function readReplyIndex(where = READ_REPLIES) {
  const files = filesOf(where);
  const kept = indexes.get(where);
  if (kept && addNewLines(kept, files)) {
    return kept.index;
  }
  const made: KeptIndex = {
    cursors: new Map(),
    index: {
      arrival_appointment: new Map(),
      conversation_summary: new Map(),
      day_record: new Map(),
      mentions: new Map(),
      voice_naming: new Map(),
    },
  };
  addNewLines(made, files);
  indexes.set(where, made, 1);
  return made.index;
}

/**
 * Whether `read` holds a reply for an exchange, by the keys of its messages: a line of the read's current prompt
 * answered it with exactly the messages it has now (a line that read it before it grew or was filled does not match).
 * Decides both "pending" and "counted". An exchange the replies left out is pending again, until `OMITTED_TRIES`
 * replies left it out (case exchange-omitted-retried).
 */
export const hasReplyFor = (
  keys: string[],
  read: AskedRead,
  index = readReplyIndex()
) => (index[read].get(exchangeOf(keys)) ?? 0) >= OMITTED_TRIES;
