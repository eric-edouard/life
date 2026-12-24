import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { writeWhole } from "../../core/files";
import { digest } from "../../core/hash";
import { appendJsonl, parseLenientJsonlLines } from "../../core/jsonl";
import { withSyncLock } from "../../core/lock";
import { errorOf } from "../../core/log-line";
import { LIFE_STATE_DIR } from "../../core/paths";
import type { EventFilter } from "../../records/registered-agent";
import { deletionsNow } from "../corrections/corrections";
import type { Deletions } from "../corrections/deletions";
import { isDeleted, sourceRefOf } from "../corrections/deletions";
import {
  hiddenSourcesNow,
  isSourceHidden,
} from "../corrections/hidden-sources";
import type { MatterBatchItem } from "../matters/matter-candidates";
import { unitsOf } from "../matters/matter-candidates";
import { sourceOfChannel } from "../matters/matter-subject";
import { begin, readsOf } from "../runs/run";

// Meaning waits (docs/glossary.md, "meaning wait"): the attention observer spots lines that match an open wait's
// words in any language, checks every hit against what was shown, and saves refs/ids only (never words) before the
// arrival is marked read. The agent service picks them up (`agent-service/wakes/meaning-hits-poll.ts`) and trims the file.

export const MEANING_WAITS_PROMPT = "memory-meaning-waits.v1";
export const MEANING_HITS_PATH = join(
  LIFE_STATE_DIR,
  "watch",
  "meaning-hits.jsonl"
);
const lockPathOf = (path: string) => `${path}.lock`;

/** An open meaning wait passed into the arrival observer from `agent-service-reads/meaning-wait-reads.ts`. */
export interface MeaningWait {
  /** Exact filter keys paired with `meaning` (`person`, `chat`, `channels`, ...); both must hold. */
  filter: EventFilter;
  /** The open assignment holding the wait (`asg_…`), or `asg_…:<n>` when one assignment holds several. */
  id: string;
  meaning: string;
  /** Digest of `meaning`, stored in `meaning-hits.jsonl` so the file holds no words. */
  meaningKey: string;
  /** Display name of `filter.person` when resolved, shown to the observer so it doesn't hit on someone else. */
  person?: string;
  /** Only lines at or after this instant can hit. */
  since: string;
}

/** A validated hit persisted to `meaning-hits.jsonl`: refs, ids, timestamps, and digest only, never message words. */
export const MeaningHit = z.strictObject({
  at: z.string(),
  channel: z.string(),
  chat: z.string().optional(),
  eventId: z.string().optional(),
  meaningKey: z.string(),
  people: z.array(z.string()).optional(),
  ref: z.string(),
  sender: z.string().optional(),
  waitId: z.string(),
});
export type MeaningHit = z.infer<typeof MeaningHit>;

const RawHit = z.strictObject({
  id: z.string().min(1),
  ref: z.string().min(1),
});
const MeaningOnlyReply = z.strictObject({
  hits: z.array(z.unknown()),
});

export type MeaningAsk = (input: unknown) => Promise<unknown>;
export type FilterMatchFn = (
  filter: EventFilter,
  item: MatterBatchItem
) => boolean;

export const meaningKeyOf = (meaning: string): string =>
  digest("sha256", meaning, 16);

/** An assignment's id from a wait id (`asg_…` or `asg_…:<n>`). */
export const assignmentIdOfWait = (waitId: string): string => {
  const colon = waitId.indexOf(":");
  return colon === -1 ? waitId : waitId.slice(0, colon);
};

/** The event id a queued meaning hit uses: message's own id for messages (dedupes with word poll), ref for voice. */
export const meaningEventIdOf = (
  h: Pick<MeaningHit, "channel" | "eventId" | "ref">
): string => (h.channel === "voice" ? h.ref : (h.eventId ?? h.ref));

/** Stable dedup key for trimming one hit line from `meaning-hits.jsonl`. */
export const meaningHitLineKeyOf = (
  h: Pick<MeaningHit, "meaningKey" | "ref" | "waitId">
): string => `${h.waitId}\0${h.meaningKey}\0${h.ref}`;

/** The minimal wait view shown to the observer prompt. */
export const shownMeaningWaitsOf = (waits: readonly MeaningWait[]) =>
  waits.map(({ id, meaning, person, since }) => ({
    id,
    meaning,
    ...(person === undefined ? {} : { person }),
    since,
  }));

/** Whether `filter` carries any exact constraint beside `meaning`. */
export const hasExactKeysBesideMeaning = (f: EventFilter): boolean =>
  Object.entries(f).some(
    ([k, v]: [string, unknown]) => k !== "meaning" && v !== undefined
  );

const rawEventIdOf = (ref: string): string | undefined => {
  const pipe = ref.lastIndexOf("|");
  return pipe === -1 ? undefined : ref.slice(pipe + 1);
};

export const isMeaningRefAllowed = (
  ref: { channel: string; ref: string; unitId?: string },
  d: Deletions = deletionsNow(),
  hidden: readonly string[] = hiddenSourcesNow()
): boolean =>
  !isSourceHidden(sourceOfChannel(ref.channel), hidden) &&
  !isDeleted(
    {
      channel: ref.channel,
      id: ref.ref,
      ref: ref.ref,
      ...(ref.unitId !== undefined && ref.unitId !== ""
        ? { unit: ref.unitId }
        : {}),
    },
    d
  );

/**
 * Checks raw `{ id, ref }` hits returned by the observer or hits-only call: wait and ref must have been shown,
 * `item.at >= wait.since`, neither deleted nor hidden, and any exact keys beside `meaning` must hold via `matchesFilter`.
 */
export function checkMeaningHits(
  raw: unknown,
  waits: readonly MeaningWait[],
  items: readonly MatterBatchItem[],
  opts: {
    d?: Deletions;
    hidden?: readonly string[];
    matchesFilter?: FilterMatchFn;
  } = {}
): MeaningHit[] {
  if (!Array.isArray(raw) || waits.length === 0 || items.length === 0) {
    return [];
  }
  const d = opts.d ?? deletionsNow();
  const hidden = opts.hidden ?? hiddenSourcesNow();
  const waitById = new Map(waits.map((w) => [w.id, w]));
  const itemByRef = new Map<string, MatterBatchItem>();
  for (const item of items) {
    itemByRef.set(item.ref, item);
    const canonical = sourceRefOf(item.channel, item.ref);
    if (canonical) {
      itemByRef.set(canonical, item);
    }
  }
  const seen = new Set<string>();
  const hits: MeaningHit[] = [];
  for (const entry of raw) {
    const parsed = RawHit.safeParse(entry);
    if (!parsed.success) {
      continue;
    }
    const wait = waitById.get(parsed.data.id);
    const item = itemByRef.get(parsed.data.ref);
    if (!wait || !item) {
      continue;
    }
    if (Date.parse(item.at) < Date.parse(wait.since)) {
      continue;
    }
    if (!isMeaningRefAllowed(item, d, hidden)) {
      continue;
    }
    if (
      hasExactKeysBesideMeaning(wait.filter) &&
      (!opts.matchesFilter || !opts.matchesFilter(wait.filter, item))
    ) {
      continue;
    }
    const key = `${wait.id}\0${wait.meaningKey}\0${item.ref}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    const eventId = rawEventIdOf(item.ref);
    hits.push({
      at: item.at,
      channel: item.channel,
      ...(item.chat !== undefined && item.chat !== ""
        ? { chat: item.chat }
        : {}),
      ...(eventId !== undefined && eventId !== "" ? { eventId } : {}),
      meaningKey: wait.meaningKey,
      ...(item.people.length > 0 ? { people: item.people } : {}),
      ref: item.ref,
      ...(item.sender !== undefined && item.sender !== ""
        ? { sender: item.sender }
        : {}),
      waitId: wait.id,
    });
  }
  return hits;
}

const parseHits = (path: string): MeaningHit[] =>
  existsSync(path)
    ? parseLenientJsonlLines(
        readFileSync(path, "utf8").split("\n").filter(Boolean),
        MeaningHit
      )
    : [];

/** Appends validated hits synchronously under the hits lock, before the caller marks items seen. */
export function appendMeaningHits(
  hits: readonly MeaningHit[],
  path = MEANING_HITS_PATH
): void {
  if (hits.length > 0) {
    withSyncLock(lockPathOf(path), () =>
      appendJsonl(path, MeaningHit, [...hits])
    );
  }
}

/** Reads every valid hit currently stored (partial trailing lines ignored). */
export const readMeaningHits = (path = MEANING_HITS_PATH): MeaningHit[] =>
  withSyncLock(lockPathOf(path), () => parseHits(path));

/** Rewrites the hits file keeping only lines for which `keep` returns true. */
export function trimMeaningHits(
  keep: (hit: MeaningHit) => boolean,
  path = MEANING_HITS_PATH
): void {
  if (!existsSync(path)) {
    return;
  }
  withSyncLock(lockPathOf(path), () => {
    const kept = parseHits(path).filter(keep);
    writeWhole(
      path,
      kept.length === 0
        ? ""
        : `${kept.map((h) => JSON.stringify(h)).join("\n")}\n`
    );
  });
}

/** Runs a hits-only call over skipped items (voice without owner speech, automated mail, groups not naming him). */
export async function observeMeaningOnly(
  items: readonly MatterBatchItem[],
  waits: readonly MeaningWait[],
  opts: {
    ask?: MeaningAsk;
    matchesFilter?: FilterMatchFn;
    now: Date;
  }
): Promise<{ hits: MeaningHit[]; ok: boolean }> {
  if (items.length === 0 || waits.length === 0) {
    return { hits: [], ok: true };
  }
  const input = {
    items: items.map(({ at, channel, chat, ref, text }) => ({
      at,
      channel,
      ...(chat !== undefined && chat !== "" ? { chat } : {}),
      ref,
      text,
    })),
    meaningWaits: shownMeaningWaitsOf(waits),
    now: opts.now.toISOString(),
  };
  let raw: unknown;
  if (opts.ask) {
    raw = await opts.ask(input);
  } else {
    const step = await begin("meaning-waits", "fast", {
      items: items.length,
      units: unitsOf(items),
      waits: waits.length,
    });
    try {
      raw = await step.ask({
        dir: step.dir,
        input,
        prompt: MEANING_WAITS_PROMPT,
        reads: readsOf(
          items.map((i) => ({
            source: sourceOfChannel(i.channel),
            unit: i.unitId ?? i.ref,
          }))
        ),
      });
      step.end({ ok: 1 });
    } catch (error) {
      step.end({ error: errorOf(error).error });
      throw error;
    }
  }
  const parsed = MeaningOnlyReply.safeParse(raw);
  if (!parsed.success) {
    return { hits: [], ok: false };
  }
  return {
    hits: checkMeaningHits(parsed.data.hits, waits, items, {
      matchesFilter: opts.matchesFilter,
    }),
    ok: true,
  };
}
