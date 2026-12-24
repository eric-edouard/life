import { z } from "zod";

import { clock, DAY } from "../../core/clock";
import { readChangeStamp } from "../../core/file-stamp";
import { CONVERSATION_ENDS_AFTER } from "../../core/quiet";
import { redact } from "../../core/redact";
import { isPromptFamily } from "../../models/prompt-parts";
import type { ModelAnalysisResult } from "../../records/model-analysis-result";
import { SUMMARY_READ } from "../../records/model-analysis-result";
import { readSpokenTurns } from "../../voice-server/voice-server-conversations";
import {
  openStore,
  readStore,
  storeFiles,
  withCaughtUpStore,
  withStore,
} from "../../voice-server/voice-store";
import {
  digestTurnsUpTo,
  parseTurnRef,
  turnRef,
} from "../../voice-server/voice-turns";
import { deletionsNow } from "../corrections/corrections";
import type { Deletions } from "../corrections/deletions";
import { deletedAtOf, isCut, isGone, refKeyOf } from "../corrections/deletions";
import { OWNER } from "../identity/read-truth";
import { chunks } from "../runs/run";
import { CORRECTIONS, READ_REPLIES } from "../store/memory-paths";
import { dayStart, localDate, time } from "../time/zone-store";
import { locate } from "../units/quote-check";
import { listening } from "../units/sources";
import type { TwinDeletions } from "../units/twin-deletions";
import {
  readTwinDeletions,
  turnsWithDeletedTwin,
} from "../units/twin-deletions";
import { voiceUnitId } from "../units/unit-ids";
import { transcripts } from "../units/unit-words";
import { clip } from "../units/units";
import { turnKey, turnRefOf, voiceNames } from "../units/voice-units";
import type { People } from "./read-people";
import { READS, readRepliesOfRead } from "./read-replies";
import type { SpokenPart, SpokenTurn } from "./spoken-conversations";
import {
  isSummarised,
  readSpokenParts,
  spokenConversationsOf,
} from "./spoken-conversations";

// The conversation summaries (docs/glossary.md): one per long conversation recorded in person, written by a model
// from every line, stored by `memory/people/read-replies.ts` as one more read. What is pending and what shows is derived from
// the stored lines and the voice server's turns (their keys, `turnKey`); the night asks (`conversation-summaries-writer.ts`).

/** The most calls a night makes, all its passes together: a first build takes several nights, the newest first. */
export const NIGHT_CALLS = 40;
/** The night examines the conversations with a turn the voice server first brought in this long ago. */
const SEEN_WITHIN = 7 * DAY;

/** The size asked for a part of `chars` characters: 200 words per 15,000 characters, at least 300. */
export const maxWordsOf = (chars: number) =>
  Math.max(300, Math.round((chars / 15_000) * 200));

type SummaryLine = Extract<ModelAnalysisResult, { read: typeof SUMMARY_READ }>;
const { prompt: PROMPT } = READS.conversation_summary;

const Subject = z.object({ label: z.string().min(1), line: z.int().min(0) });
const Quote = z.object({ line: z.int().min(0), quote: z.string().min(1) });
const Items = z.array(z.unknown()).catch([]);
const Reply = z.looseObject({
  doubts: Items,
  quotes: Items,
  subjects: Items,
  summary: z.string(),
});

/** A stored summary that shows: its first turn's ref, the instant of it, and what the model said, checked as far as the lines' numbers go. */
export interface HeldSummary {
  at: string;
  doubts: string[];
  /** The turn keys of the lines it read, in order: line `n` is key `n`. */
  keys: string[];
  /** The ref of the part that follows it in the same conversation, once that one is written. */
  next?: string;
  quotes: { line: number; quote: string }[];
  ref: string;
  /** Who else spoke in it, as the voice server named them (`personId`, `name`), each once: who they are is `heardPersonOf`'s. */
  speakers: { id: string | null; name: string | null }[];
  /** Only the subjects whose line is one of its lines. */
  subjects: { label: string; line: number }[];
  summary: string;
}

function heldOf(
  line: SummaryLine,
  turnOf: (key: string) => SpokenTurn | undefined
): HeldSummary {
  const r = Reply.parse(line.reply);
  const keys = line.messages;
  const ref = turnRefOf(keys[0] as string);
  const named = keys.flatMap((k) => {
    const t = turnOf(k);
    return t && !t.owner && (t.personId || t.name)
      ? [{ id: t.personId, name: t.name }]
      : [];
  });
  return {
    at: ref.slice(ref.indexOf("@") + 1),
    doubts: r.doubts.filter((d): d is string => typeof d === "string"),
    keys,
    quotes: r.quotes.flatMap((q) => Quote.safeParse(q).data ?? []),
    ref,
    speakers: [...new Map(named.map((v) => [`${v.id} ${v.name}`, v])).values()],
    subjects: r.subjects.flatMap((s) => {
      const o = Subject.safeParse(s).data;
      return o && o.line < keys.length ? [o] : [];
    }),
    summary: r.summary,
  };
}

const isTurnUnitGone = (
  k: string,
  ctx: {
    d: Deletions;
    hasDeletedUnit: boolean;
    order: ReadonlyMap<string, number>;
    turns: readonly SpokenTurn[];
  }
): boolean => {
  if (!ctx.hasDeletedUnit) {
    return false;
  }
  const turn = ctx.turns[ctx.order.get(k) ?? -1];
  return (
    turn !== undefined &&
    isGone(voiceUnitId(turn.conversation, localDate(turn.at)), ctx.d)
  );
};

const isTurnInvalidated = (
  k: string,
  lineAt: string,
  ctx: {
    d: Deletions;
    hasDeletedUnit: boolean;
    order: ReadonlyMap<string, number>;
    turns: readonly SpokenTurn[];
    twins: TwinDeletions;
  }
): boolean => {
  const ref = turnRefOf(k);
  const twinAt = ctx.twins.get(refKeyOf(ref));
  if (twinAt !== undefined && lineAt < twinAt) {
    return true;
  }
  if (isGone(ref, ctx.d) || isTurnUnitGone(k, ctx)) {
    return true;
  }
  if (!isCut(ref, ctx.d)) {
    return false;
  }
  const cutAt = deletedAtOf(ref, ctx.d);
  return cutAt === undefined || lineAt < cutAt;
};

/** Whether a stored summary line is still valid given the voice store's live turns and the owner's live deletions. */
const isSummaryValid = (
  line: SummaryLine,
  ctx: {
    d: Deletions;
    hasDeletedUnit: boolean;
    order: ReadonlyMap<string, number>;
    talkId: Int32Array;
    talkTainted: ReadonlyMap<number, { at: string; idx: number }[]>;
    turns: readonly SpokenTurn[];
    twins: TwinDeletions;
  }
): boolean => {
  if (line.messages.some((k) => !ctx.order.has(k))) {
    return false;
  }
  if (ctx.d.refs.size === 0 && ctx.d.cuts.size === 0) {
    return true;
  }
  if (line.messages.some((k) => isTurnInvalidated(k, line.at, ctx))) {
    return false;
  }
  const firstIdx = ctx.order.get(line.messages[0] ?? "") ?? 0;
  const talk = ctx.talkId[firstIdx];
  return (
    (talk === undefined ? undefined : ctx.talkTainted.get(talk))?.every(
      (t) => !(t.idx < firstIdx && line.at < t.at)
    ) ?? true
  );
};

const sortedIndicesOf = (
  turns: readonly SpokenTurn[]
): number[] | undefined => {
  for (let i = 1; i < turns.length; i += 1) {
    const prev = turns[i - 1];
    const curr = turns[i];
    if (prev !== undefined && curr !== undefined && prev.at > curr.at) {
      return Array.from({ length: turns.length }, (_, idx) => idx).sort(
        (a, b) => (turns[a]?.at ?? "").localeCompare(turns[b]?.at ?? "")
      );
    }
  }
  return undefined;
};

/** Assigns each turn its spoken-conversation index (same cut as `exchangesOf(..., CONVERSATION_ENDS_AFTER)`) in one flat Int32Array. */
const talkIdsOf = (turns: readonly SpokenTurn[]): Int32Array => {
  const talkId = new Int32Array(turns.length);
  const indices = sortedIndicesOf(turns);
  let latest = Number.NEGATIVE_INFINITY;
  let talk = -1;
  for (let i = 0; i < turns.length; i += 1) {
    const idx = indices === undefined ? i : (indices[i] ?? i);
    const t = turns[idx];
    if (t !== undefined) {
      const atMs = Date.parse(t.at);
      talk =
        talk >= 0 && atMs - latest < CONVERSATION_ENDS_AFTER ? talk : talk + 1;
      talkId[idx] = talk;
      latest = Math.max(latest, t.end === null ? atMs : Date.parse(t.end));
    }
  }
  return talkId;
};

const MINUTE_BUCKET_LEN = 16;

const cachedMapGet = (
  map: Map<string, string>,
  key: string,
  make: () => string
): string => {
  const existing = map.get(key);
  if (existing !== undefined) {
    return existing;
  }
  const next = make();
  map.set(key, next);
  return next;
};

const makeUnitLookup = (): ((t: SpokenTurn) => string) => {
  const minuteDay = new Map<string, string>();
  const convUnit = new Map<string, string>();
  return (t: SpokenTurn): string => {
    const day = cachedMapGet(minuteDay, t.at.slice(0, MINUTE_BUCKET_LEN), () =>
      localDate(t.at)
    );
    return cachedMapGet(convUnit, `${t.conversation}\0${day}`, () =>
      voiceUnitId(t.conversation, day)
    );
  };
};

const taintedAtOf = (
  t: SpokenTurn,
  d: Deletions,
  hasDeletedUnit: boolean,
  unitOf: (turn: SpokenTurn) => string,
  twins: TwinDeletions
): string | undefined => {
  const ref = turnRef(t.jobId, t.turnIndex, t.at);
  if (isGone(ref, d) || isCut(ref, d)) {
    return deletedAtOf(ref, d) ?? "\uFFFF";
  }
  const twinAt = twins.get(refKeyOf(ref));
  if (!hasDeletedUnit) {
    return twinAt;
  }
  const unit = unitOf(t);
  return isGone(unit, d) ? (deletedAtOf(unit, d) ?? "\uFFFF") : twinAt;
};

/** Maps each spoken conversation id to the `(orderIndex, deletedAt)` pairs of its deleted or cut turns. */
const talkTaintedOf = (
  turns: readonly SpokenTurn[],
  talkId: Int32Array,
  d: Deletions,
  hasDeletedUnit: boolean,
  twins: TwinDeletions
): Map<number, { at: string; idx: number }[]> => {
  const tainted = new Map<number, { at: string; idx: number }[]>();
  if (d.refs.size === 0 && d.cuts.size === 0) {
    return tainted;
  }
  const unitOf = makeUnitLookup();
  for (const [idx, t] of turns.entries()) {
    const talk = talkId[idx];
    const at =
      talk === undefined
        ? undefined
        : taintedAtOf(t, d, hasDeletedUnit, unitOf, twins);
    if (talk !== undefined && at !== undefined) {
      tainted.set(talk, [...(tainted.get(talk) ?? []), { at, idx }]);
    }
  }
  return tainted;
};

interface HeldCacheEntry {
  lines: SummaryLine[];
  validationStamp: string;
  value: { current: HeldSummary[]; stale: Set<string> };
  where: string;
}
let heldCache: HeldCacheEntry | undefined;

let voiceStampMemo: { digest: string; key: string } | undefined;

const isSummaryLine = (l: ModelAnalysisResult): l is SummaryLine =>
  l.read === SUMMARY_READ && isPromptFamily(l.madeBy.prompt, PROMPT);

/** A month file's summaries so far: how many, and their latest turn instant ("" none, undefined once one is not UTC ISO). */
interface SummarySpan {
  /** How many of the file's lines are counted in. */
  counted: number;
  maxAt: string | undefined;
  summaries: number;
}

/** Each month file's span, by its lines as `readAppended` keeps them: only the lines appended since are read. */
const spanOfFile = new WeakMap<readonly ModelAnalysisResult[], SummarySpan>();

const laterOf = (a: string | undefined, b: string | undefined) => {
  if (a === undefined || b === undefined) {
    return undefined;
  }
  return b > a ? b : a;
};

const instantOf = (key: string) => {
  const ref = turnRefOf(key);
  const at = ref.slice(ref.indexOf("@") + 1);
  return at.endsWith("Z") ? at : undefined;
};

const summarySpanOf = (lines: readonly ModelAnalysisResult[]): SummarySpan => {
  const span = spanOfFile.get(lines) ?? { counted: 0, maxAt: "", summaries: 0 };
  for (const line of lines.slice(span.counted)) {
    if (isSummaryLine(line)) {
      span.summaries += 1;
      for (const key of line.messages) {
        span.maxAt = laterOf(span.maxAt, instantOf(key));
      }
    }
  }
  span.counted = lines.length;
  spanOfFile.set(lines, span);
  return span;
};

/** The digest of the live turns up to `maxAt` (`digestTurnsUpTo`), so a newer turn re-triggers nothing. */
const readVoiceSummaryDigestFromStore = (maxAt: string | undefined): string => {
  try {
    const store = readStore();
    try {
      return digestTurnsUpTo(store, maxAt);
    } finally {
      store.close();
    }
  } catch {
    const voiceFile = storeFiles().file;
    const fallbackStamp = readChangeStamp([voiceFile, `${voiceFile}-wal`]);
    return `err:${fallbackStamp}`;
  }
};

const readVoiceSummaryDigest = (maxAt: string | undefined): string => {
  const voiceFile = storeFiles().file;
  const fileStamp = readChangeStamp([voiceFile, `${voiceFile}-wal`]);
  const key = `${fileStamp}\n${maxAt ?? "*"}`;
  if (voiceStampMemo?.key === key) {
    return voiceStampMemo.digest;
  }
  const digest = readVoiceSummaryDigestFromStore(maxAt);
  voiceStampMemo = { digest, key };
  return digest;
};

/** What can change a stored summary's validity, even without a new summary reply; ignores turns strictly newer than the newest stored summary. */
export const readSummaryValidationStamp = (
  where = READ_REPLIES,
  files?: readonly (readonly ModelAnalysisResult[])[]
): string => {
  const correctionsStamp = readChangeStamp([CORRECTIONS]);
  if (!listening()) {
    return `false/${correctionsStamp}`;
  }
  const spans = (files ?? readRepliesOfRead(SUMMARY_READ, where)).map(
    summarySpanOf
  );
  if (spans.every((s) => s.summaries === 0)) {
    return `true/empty/${correctionsStamp}`;
  }
  const maxAt = spans
    .map((s) => s.maxAt)
    .reduce<string | undefined>(laterOf, "");
  return `true/${readVoiceSummaryDigest(maxAt === "" ? undefined : maxAt)}/${correctionsStamp}`;
};

const matchesHeldCache = (
  where: string,
  validationStamp: string,
  lines: readonly SummaryLine[]
): HeldCacheEntry["value"] | undefined => {
  if (
    heldCache !== undefined &&
    heldCache.where === where &&
    heldCache.validationStamp === validationStamp &&
    heldCache.lines.length === lines.length &&
    heldCache.lines.every((l, i) => l === lines[i])
  ) {
    return heldCache.value;
  }
  return undefined;
};

const storeHeldCache = (entry: HeldCacheEntry): void => {
  heldCache = entry;
};

/**
 * The stored summaries of the current prompt, sorted by when they start: `current` the ones that show (the newest line
 * for each of its turns, every key still equal to its turn's key in the voice server's store and unaffected by live
 * deletions), and the `refs` of the turns of a line that lost a key or was invalidated by a deletion, so the night
 * reads those conversations again.
 */
async function heldSummaries(
  open = readStore,
  where = READ_REPLIES,
  snapshot?: SpokenTurn[]
) {
  const files = readRepliesOfRead(SUMMARY_READ, where);
  const lines = files.flat().filter(isSummaryLine);
  if (lines.length === 0) {
    return { current: [], stale: new Set<string>() };
  }
  const validationStamp =
    snapshot === undefined && (open === openStore || open === readStore)
      ? readSummaryValidationStamp(where, files)
      : undefined;
  if (validationStamp !== undefined) {
    const cached = matchesHeldCache(where, validationStamp, lines);
    if (cached !== undefined) {
      return cached;
    }
  }
  const turns =
    snapshot ??
    (listening()
      ? await withCaughtUpStore(
          (store) => readSpokenTurns(store, new Map()),
          open
        ).catch(() => undefined)
      : undefined);
  if (!turns) {
    return { current: storedSummariesOf(lines), stale: new Set<string>() };
  }
  const d = deletionsNow();
  const twins =
    d.refs.size + d.cuts.size === 0
      ? new Map<string, string>()
      : await withStore(
          (store) =>
            readTwinDeletions(
              store,
              turns.map((t) => t.jobId),
              d
            ),
          open
        );
  const result = heldSummariesOf(lines, turns, d, twins);
  if (validationStamp !== undefined) {
    storeHeldCache({ lines, validationStamp, value: result, where });
  }
  return result;
}

/** Whether a turn's copy in the other recording was deleted after `lineAt`; any turn may be while the store rebuilds. */
const storedTwinCheckOf = (lines: SummaryLine[], d: Deletions) => {
  try {
    const twins = turnsWithDeletedTwin(
      lines.flatMap((l) =>
        l.messages.flatMap((k) => parseTurnRef(turnRefOf(k))?.jobId ?? [])
      ),
      d
    );
    return (key: string, lineAt: string) => lineAt < (twins.get(key) ?? "");
  } catch {
    return () => true;
  }
};

/** Stored display while voice is off or rebuilding: newest non-overlapping lines, still honoring turn deletions/cuts. */
function storedSummariesOf(lines: SummaryLine[]) {
  const d = deletionsNow();
  const isTwinDeleted = storedTwinCheckOf(lines, d);
  const claimed = new Set<string>();
  return lines
    .toSorted((a, b) => b.at.localeCompare(a.at))
    .flatMap((line) => {
      const hidden = line.messages.some(
        (k) =>
          isGone(turnRefOf(k), d) ||
          isCut(turnRefOf(k), d) ||
          isTwinDeleted(refKeyOf(turnRefOf(k)), line.at)
      );
      if (hidden || line.messages.some((k) => claimed.has(k))) {
        return [];
      }
      for (const k of line.messages) {
        claimed.add(k);
      }
      const held = heldOf(line, () => undefined);
      const authors = new Set(
        line.messages
          .map((k) => k.slice(k.indexOf(" ") + 1))
          .filter((author) => author && author !== OWNER)
      );
      held.speakers = [...authors].map((name) => ({ id: null, name }));
      return [held];
    })
    .toSorted((a, b) => a.at.localeCompare(b.at));
}

const linkNextParts = (
  current: readonly HeldSummary[],
  order: ReadonlyMap<string, number>,
  talkId: Int32Array
): void => {
  const startOf = (h: HeldSummary): number => order.get(h.keys[0] ?? "") ?? 0;
  const talkOfSummary = (h: HeldSummary): number | undefined => {
    const idx = order.get(h.keys[0] ?? "");
    return idx === undefined ? undefined : talkId[idx];
  };
  for (const h of current) {
    const last = order.get(h.keys.at(-1) ?? "") ?? 0;
    const talk = talkOfSummary(h);
    h.next = current
      .filter((o) => talkOfSummary(o) === talk && startOf(o) > last)
      .toSorted((a, b) => startOf(a) - startOf(b))[0]?.ref;
  }
};

/** Stored summary validity against one complete voice snapshot. */
function heldSummariesOf(
  lines: SummaryLine[],
  turns: SpokenTurn[],
  d: Deletions,
  twins: TwinDeletions
) {
  const hasDeletedUnit = [...d.refs.keys()].some((r) => r.startsWith("unit_"));
  const order = new Map<string, number>();
  for (const [i, t] of turns.entries()) {
    order.set(turnKey(t), i);
  }
  const talkId = talkIdsOf(turns);
  const talkTainted = talkTaintedOf(turns, talkId, d, hasDeletedUnit, twins);
  // One choice for showing and for asking: a line counts when every one of its keys is still its turn's key in
  // the voice server's store and no live deletion/cut (or tainted earlier part) invalidates it; the newest such line
  // wins over any older line sharing a turn.
  const sorted = lines.toSorted((a, b) => b.at.localeCompare(a.at));
  const ctx = { d, hasDeletedUnit, order, talkId, talkTainted, turns, twins };
  const validSet = new Set(sorted.filter((l) => isSummaryValid(l, ctx)));
  const claimed = new Set<string>();
  const current: HeldSummary[] = [];
  for (const line of validSet) {
    if (!line.messages.some((k) => claimed.has(k))) {
      current.push(heldOf(line, (k) => turns[order.get(k) ?? -1]));
    }
    for (const k of line.messages) {
      claimed.add(k);
    }
  }
  const stale = new Set<string>();
  for (const line of sorted) {
    if (!(validSet.has(line) || line.messages.some((k) => claimed.has(k)))) {
      for (const k of line.messages) {
        stale.add(turnRefOf(k));
      }
    }
  }
  linkNextParts(current, order, talkId);
  return {
    current: current.toSorted((a, b) => a.at.localeCompare(b.at)),
    stale,
  };
}

/** The summaries that show now, oldest first. */
export const currentSummaries = async (
  open = readStore,
  where = READ_REPLIES
) => (await heldSummaries(open, where)).current;

/** The summary shown for a part, by the keys of its turns (the one choice that decides both what shows and what is pending). */
export const summaryOfKeys = (current: HeldSummary[]) => {
  const byKeys = new Map(current.map((h) => [h.keys.join("\n"), h]));
  return (keys: string[]) => byKeys.get(keys.join("\n"));
};

/** What `fetch` opens a summary by: its part. */
export const summaryRefOf = (h: HeldSummary) =>
  `person:me/conversation/${h.ref}`;

/** A summary's text as search ranks and indexes it: its subjects, then the summary. */
export const summaryTextOf = (h: HeldSummary) =>
  `${h.subjects.map((s) => s.label).join("; ")}\n${h.summary}`;

/** A summary as a listing line (`read_day`, `search`): when, its subjects, the start of it and what opens it. */
export const summaryLine = (h: HeldSummary) =>
  `- ${localDate(h.at)} ${time(h.at)} ${h.subjects.map((s) => s.label).join("; ")}: ${clip(h.summary, 300)} (\`fetch ${summaryRefOf(h)}\`)`;

/** What the night would do: the conversations it examined as their parts, for `pendingOf`. */
export type ConversationSummaryWork = Awaited<
  ReturnType<typeof readConversationSummaryWork>
>;

/**
 * The parts of every finished spoken conversation the night examines, whatever its length (the voice naming reads short
 * ones too): those with a turn the voice server first brought in the last 7 days (`from`, a day: every one from then), and those
 * of a line that lost a key. Only these fetch words. `counts`: the summaries pending in the long ones (`isSummarised`),
 * before the night's cap (what a run costs).
 */
export async function readConversationSummaryWork(
  now: Date,
  people: Pick<People, "nameOf" | "resolve" | "truth">,
  o: { from?: string } = {},
  where = READ_REPLIES,
  open = readStore
) {
  if (!listening()) {
    return {
      counts: { conversations: 0, parts: 0 },
      parts: [] as SpokenPart[][],
      readAt: now.toISOString(),
    };
  }
  // Before the words are read: one night asks from this read for as long as its calls take.
  const readAt = clock().toISOString();
  const turns = await withCaughtUpStore(
    (store) => readSpokenTurns(store, voiceNames(people.truth)),
    open
  );
  const { current, stale } = await heldSummaries(open, where, turns);
  const since = o.from
    ? dayStart(o.from).toISOString()
    : new Date(now.getTime() - SEEN_WITHIN).toISOString();
  const examined = spokenConversationsOf(turns, now).filter((c) =>
    c.some(
      (t) =>
        (o.from ? t.at : (t.seen ?? "")) >= since ||
        stale.has(turnRef(t.jobId, t.turnIndex, t.at))
    )
  );
  const parts: SpokenPart[][] = [];
  for (const group of chunks(examined, 8)) {
    parts.push(
      ...(await Promise.all(group.map((c) => readSpokenParts(c, people))))
    );
  }
  const found = parts.filter((p) => p.length > 0);
  const held = summaryOfKeys(current);
  const summarised = found.filter(isSummarised);
  return {
    counts: {
      conversations: summarised.length,
      parts: summarised.flat().filter((p) => !held(p.keys)).length,
    },
    parts: found,
    readAt,
  };
}

/**
 * The lines of the read part `person:me/conversation/<ref>`: the summary that starts at the turn `ref`, each subject
 * with what opens it, the quotes found on their line in the voice server's words (the others are dropped), the doubts and the
 * next part. Null when no summary shows for it.
 */
export async function conversationSummaryPart(
  ref: string,
  open = readStore,
  where = READ_REPLIES
) {
  const held = (await currentSummaries(open, where)).find((h) => h.ref === ref);
  if (!held) {
    return null;
  }
  const opens = (n: number) => `fetch ${turnRefOf(held.keys[n] as string)}`;
  let quotes: string[];
  try {
    const turns = held.keys.map((k) => parseTurnRef(turnRefOf(k)));
    const jobs = await transcripts(
      turns.flatMap((t) => (t ? [{ jobId: t.jobId }] : []))
    );
    const texts = turns.map((t) =>
      t ? redact(jobs.get(t.jobId)?.[t.turnIndex]?.text ?? "") : ""
    );
    quotes = held.quotes.flatMap((q) => {
      const found = locate(q.quote, texts, q.line);
      return found && found.line === q.line
        ? [`- "${found.verbatim}" (\`${opens(q.line)}\`)`]
        : [];
    });
  } catch (e) {
    quotes = [`(quotes not checked: ${(e as Error).message})`];
  }
  return [
    `Conversation of ${localDate(held.at)} ${time(held.at)}, written from its ${held.keys.length} lines (recorded in person):`,
    held.summary,
    "",
    "Subjects (each opens the words around it):",
    ...(held.subjects.length > 0
      ? held.subjects.map((s) => `- ${s.label} (\`${opens(s.line)}\`)`)
      : ["(none)"]),
    ...(quotes.length > 0
      ? ["", "Quotes, checked against their lines:", ...quotes]
      : []),
    ...(held.doubts.length > 0
      ? ["", "Doubts about who spoke:", ...held.doubts.map((d) => `- ${d}`)]
      : []),
    ...(held.next
      ? [
          "",
          "Next reads (`fetch <ref>`):",
          `- person:me/conversation/${held.next}: the next part of this conversation`,
        ]
      : []),
  ];
}
