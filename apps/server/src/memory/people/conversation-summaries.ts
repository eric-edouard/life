import { z } from "zod";
import { DAY } from "../../core/clock";
import type { Engine } from "../../core/engine";
import { readChangeStamp } from "../../core/file-stamp";
import { newestWithin } from "../../core/lists";
import { CONVERSATION_ENDS_AFTER } from "../../core/quiet";
import { redact } from "../../core/redact";
import { isPromptFamily } from "../../models/prompt-parts";
import type { ReadReply } from "../../records/read-reply";
import { SUMMARY_READ } from "../../records/read-reply";
import { readSpokenTurns } from "../../sources/voice-server/voice-server-conversations";
import {
  openStore,
  readStore,
  storeFiles,
  withCaughtUpStore,
} from "../../sources/voice-server/voice-store";
import { parseTurnRef, turnRef } from "../../sources/voice-server/voice-turns";
import { deletionsNow } from "../corrections/corrections";
import type { Deletions } from "../corrections/deletions";
import { deletedAtOf, isCut, isGone } from "../corrections/deletions";
import { OWNER } from "../identity/read-truth";
import type { Step } from "../runs/run";
import { begin, chunks, readsOf } from "../runs/run";
import { CORRECTIONS, READ_REPLIES } from "../store/memory-paths";
import { dayStart, localDate, time } from "../time/zone-store";
import { locate } from "../units/quote-check";
import { listening } from "../units/sources";
import { voiceUnitId } from "../units/unit-ids";
import { transcripts } from "../units/unit-words";
import { clip } from "../units/units";
import { turnKey, turnRefOf, voiceNames } from "../units/voice-units";
import { exchangesOf } from "./exchanges";
import type { People } from "./read-people";
import { READS, readReplies } from "./read-replies";
import type { SpokenPart, SpokenTurn } from "./spoken-conversations";
import {
  isSummarised,
  readSpokenParts,
  spokenConversationsOf,
} from "./spoken-conversations";
import type { Asked } from "./store-reply";
import { makeReplies } from "./store-reply";

// The conversation summaries (docs/glossary.md): one per long conversation recorded in person, written by a model
// from every line, stored by `memory/people/read-replies.ts` as one more read. What is pending and what shows is derived from
// the stored lines and the voice server's turns (their keys, `turnKey`); the night asks.

/** The most calls a night makes, all its passes together: a first build takes several nights, the newest first. */
export const NIGHT_CALLS = 40;
/** The night examines the conversations with a turn the voice server first brought in this long ago. */
const SEEN_WITHIN = 7 * DAY;

/** The size asked for a part of `chars` characters: 200 words per 15,000 characters, at least 300. */
export const maxWordsOf = (chars: number) =>
  Math.max(300, Math.round((chars / 15_000) * 200));

type SummaryLine = Extract<ReadReply, { read: typeof SUMMARY_READ }>;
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

/** Whether a stored summary line is still valid given the voice store's live turns and the owner's live deletions. */
function isSummaryValid(
  line: SummaryLine,
  turns: readonly SpokenTurn[],
  order: ReadonlyMap<string, number>,
  talkOf: ReadonlyMap<string, number>,
  talkTainted: ReadonlyMap<number, { at: string; idx: number }[]>,
  d: Deletions
) {
  if (!line.messages.every((k) => order.has(k))) {
    return false;
  }
  if (d.refs.size === 0 && d.cuts.size === 0) {
    return true;
  }
  for (const k of line.messages) {
    const ref = turnRefOf(k);
    const turn = turns[order.get(k) ?? -1];
    const unit = turn
      ? voiceUnitId(turn.conversation, localDate(turn.at))
      : undefined;
    if (isGone(ref, d) || (unit !== undefined && isGone(unit, d))) {
      return false;
    }
    if (isCut(ref, d)) {
      const cutAt = deletedAtOf(ref, d);
      if (cutAt === undefined || line.at < cutAt) {
        return false;
      }
    }
  }
  const firstKey = line.messages[0] as string;
  const firstIdx = order.get(firstKey) ?? 0;
  const talk = talkOf.get(firstKey);
  const earlier = talk === undefined ? undefined : talkTainted.get(talk);
  return !earlier?.some((t) => t.idx < firstIdx && line.at < t.at);
}

/** Maps each spoken conversation id to the `(orderIndex, deletedAt)` pairs of its deleted or cut turns. */
function talkTaintedOf(
  turns: readonly SpokenTurn[],
  talkOf: ReadonlyMap<string, number>,
  d: Deletions
) {
  const tainted = new Map<number, { at: string; idx: number }[]>();
  if (d.refs.size === 0 && d.cuts.size === 0) {
    return tainted;
  }
  for (let idx = 0; idx < turns.length; idx += 1) {
    const t = turns[idx] as SpokenTurn;
    const ref = turnRef(t.jobId, t.turnIndex, t.at);
    const unit = voiceUnitId(t.conversation, localDate(t.at));
    if (!(isGone(ref, d) || isCut(ref, d) || isGone(unit, d))) {
      continue;
    }
    const talk = talkOf.get(turnKey(t));
    if (talk === undefined) {
      continue;
    }
    const at = deletedAtOf(ref, d) ?? deletedAtOf(unit, d) ?? "\uffff";
    tainted.set(talk, [...(tainted.get(talk) ?? []), { at, idx }]);
  }
  return tainted;
}

let heldCache:
  | {
      key: string;
      value: { current: HeldSummary[]; stale: Set<string> };
    }
  | undefined;

/** What can change a stored summary's validity, even without a new summary reply. */
export const readSummaryValidationStamp = (): string => {
  const voiceFile = storeFiles().file;
  return `${listening()}/${readChangeStamp([voiceFile, `${voiceFile}-wal`, CORRECTIONS])}`;
};

function heldCacheKeyOf(open: typeof openStore, where: string) {
  if (open !== openStore && open !== readStore) {
    return;
  }
  return `${where}\n${readChangeStamp([where])}/${readSummaryValidationStamp()}`;
}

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
  const cacheKey = snapshot ? undefined : heldCacheKeyOf(open, where);
  const lines = readReplies(where)
    .flat()
    .filter(
      (l): l is SummaryLine =>
        l.read === SUMMARY_READ && isPromptFamily(l.madeBy.prompt, PROMPT)
    );
  if (lines.length === 0) {
    return { current: [], stale: new Set<string>() };
  }
  const turns =
    snapshot ??
    (listening()
      ? await withCaughtUpStore(
          (store) =>
            cacheKey && heldCache?.key === cacheKey
              ? []
              : readSpokenTurns(store, new Map()),
          open
        ).catch(() => undefined)
      : undefined);
  if (!turns) {
    return { current: storedSummariesOf(lines), stale: new Set<string>() };
  }
  if (cacheKey && heldCache?.key === cacheKey) {
    return heldCache.value;
  }
  const result = heldSummariesOf(lines, turns);
  if (cacheKey) {
    heldCache = { key: cacheKey, value: result };
  }
  return result;
}

/** Stored display while voice is off or rebuilding: newest non-overlapping lines, still honoring turn deletions/cuts. */
function storedSummariesOf(lines: SummaryLine[]) {
  const d = deletionsNow();
  const claimed = new Set<string>();
  return lines
    .toSorted((a, b) => b.at.localeCompare(a.at))
    .flatMap((line) => {
      const hidden = line.messages.some(
        (k) => isGone(turnRefOf(k), d) || isCut(turnRefOf(k), d)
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

/** Stored summary validity against one complete voice snapshot. */
function heldSummariesOf(lines: SummaryLine[], turns: SpokenTurn[]) {
  const d = deletionsNow();
  const order = new Map(turns.map((t, i) => [turnKey(t), i]));
  const talkOf = new Map(
    exchangesOf(turns, CONVERSATION_ENDS_AFTER).flatMap((c, n) =>
      c.map((t) => [turnKey(t), n] as const)
    )
  );
  const talkTainted = talkTaintedOf(turns, talkOf, d);
  // One choice for showing and for asking: a line counts when every one of its keys is still its turn's key in
  // the voice server's store and no live deletion/cut (or tainted earlier part) invalidates it; the newest such line
  // wins over any older line sharing a turn.
  const sorted = lines.toSorted((a, b) => b.at.localeCompare(a.at));
  const validSet = new Set(
    sorted.filter((l) =>
      isSummaryValid(l, turns, order, talkOf, talkTainted, d)
    )
  );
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
  // The next part is the one of the same spoken conversation that starts soonest after this one's last turn.
  const startOf = (h: HeldSummary) => order.get(h.keys[0] as string) ?? 0;
  for (const h of current) {
    const [last, talk] = [
      order.get(h.keys.at(-1) as string) ?? 0,
      talkOf.get(h.keys[0] as string),
    ];
    h.next = current
      .filter(
        (o) => talkOf.get(o.keys[0] as string) === talk && startOf(o) > last
      )
      .toSorted((a, b) => startOf(a) - startOf(b))[0]?.ref;
  }
  const result = {
    current: current.toSorted((a, b) => a.at.localeCompare(b.at)),
    stale,
  };
  return result;
}

/** The summaries that show now, oldest first. */
export const currentSummaries = async (
  open = readStore,
  where = READ_REPLIES
) => (await heldSummaries(open, where)).current;

/** The summary shown for a part, by the keys of its turns (the one choice that decides both what shows and what is pending). */
const summaryOfKeys = (current: HeldSummary[]) => {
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
    };
  }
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
      // biome-ignore lint/performance/noAwaitInLoops: a few conversations' words at a time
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
  };
}

/**
 * The calls due now: for each long conversation (`isSummarised`) its first part with no stored summary (a part waits for the one before it,
 * whose summary it is given), except the `skipped` (a part that failed tonight), newest first up to `cap`.
 */
function pendingOf(
  conversations: SpokenPart[][],
  held: ReturnType<typeof summaryOfKeys>,
  cap: number,
  skipped: Set<string>
) {
  const asked: Asked[] = [];
  for (const parts of conversations.filter(isSummarised)) {
    const k = parts.findIndex((p) => !held(p.keys));
    const part = parts[k];
    if (part && !skipped.has(part.ref)) {
      const before = parts[k - 1];
      const previous = before ? held(before.keys)?.summary : undefined;
      asked.push({
        at: part.at,
        call: {
          firstAt: part.at,
          input: {
            day: part.day,
            lines: part.lines,
            people: part.people,
            ...(previous ? { previous } : {}),
            words: maxWordsOf(part.chars),
          },
          keys: part.keys,
          reads: readsOf(part.units.map((unit) => ({ source: "voice", unit }))),
          starts: [0],
        },
        read: SUMMARY_READ,
      });
    }
  }
  return newestWithin(asked, cap, { at: (a) => a.at, size: () => 1 });
}

/**
 * The night's summaries: what is due (`readConversationSummaryWork`), asked and stored, again while a pass stores
 * something (a part waits for the one before it). `cap` bounds the calls of all the passes together, and a part that
 * failed is not asked again that night. A failure costs that call only.
 */
export async function conversationSummaries(
  found: ConversationSummaryWork,
  cap = NIGHT_CALLS,
  where = READ_REPLIES,
  step?: Step,
  open = readStore,
  engine?: Engine
) {
  const run =
    step ??
    (await begin(
      "conversation-summaries",
      "main",
      { prompts: [PROMPT] },
      engine
    ));
  const failed = new Set<string>();
  let [calls, stored] = [0, 0];
  while (true) {
    const work = pendingOf(
      found.parts,
      // biome-ignore lint/performance/noAwaitInLoops: what a pass stored decides the next
      summaryOfKeys(await currentSummaries(open, where)),
      cap - calls,
      failed
    );
    const made = await makeReplies(work, run, where);
    calls += work.length;
    stored += made.stored;
    for (const f of made.failed) {
      failed.add(turnRefOf(f.call.keys[0] as string));
    }
    if (made.stored === 0) {
      break;
    }
  }
  return run.end({ calls, stored });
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
