import { digest } from "../../core/digest";
import type { Correction, Cut } from "../../records/correction";
import type { SourceEvent } from "../../records/source";
import { parseTurnRef } from "../../voice-server/voice-turns";

// A deletion (docs/glossary.md): his word that something goes from memory, kept as one line of corrections.jsonl (kind
// `deleted`) and applied by every read of the words it removed: a ref's line is gone whole, a cut's words are blanked, and
// what was read from them is gone too (`isDeleted`). Nothing of the deleted text is ever stored: a cut keeps its places and
// the digest of what was there. `dependentsOf` is the one resolver of what a deletion reaches in the stored layers; the
// steps that write it (the door) hand it what it is shown, so this file reads nothing and nothing imports it back.

type ReadCut = Cut & { batch?: number };

/** Every deletion he recorded, as the reads apply them. */
export interface Deletions {
  /** The cuts of each ref, in the order he recorded them. */
  cuts: ReadonlyMap<string, ReadCut[]>;
  /** The newest deletion timestamp (`Correction.at`) for each deleted or cut ref key (`refKeyOf`). */
  deletedAt?: ReadonlyMap<string, string>;
  /** Each derived read shown the deleted words (`shownKeyOf`), with the instant of that deletion. */
  hidden: ReadonlyMap<string, string>;
  /** A unit's hash as it stood before a deletion of its words: what was read under it is gone, never history. */
  oldHashes: ReadonlySet<string>;
  /** The newest deletion of a unit's or a turn's words that recorded no day (`shownKeyOf.dayRecord`): which days it touched is unknown. */
  undatedAt?: string;
  /** The refs whose line is gone whole (a unit, a fact, an episode, a message, a turn, a file, a matter or its event, a card). */
  refs: ReadonlySet<string>;
  /** The day records (`shownKeyOf.dayRecord`) shown the words of a unit he deleted whole. */
  unitDays?: ReadonlySet<string>;
}

/** No deletion at all: a process's, a test's, or a read of words nothing touched. */
export const NO_DELETIONS: Deletions = {
  cuts: new Map(),
  deletedAt: new Map(),
  hidden: new Map(),
  oldHashes: new Set(),
  refs: new Set(),
};

/**
 * A ref as a deletion knows it: a turn by its recording and index alone (`job:turn`), never its instant, so the same turn
 * is found whatever `at` a reader or his card spelled it with.
 */
export const refKeyOf = (ref: string) => {
  if (ref.startsWith("msg:") || ref.startsWith("file:")) {
    return ref;
  }
  const t = parseTurnRef(ref);
  return t ? `${t.jobId}:${t.turnIndex}` : ref;
};

/**
 * Normalizes a stored source ref with its channel: a non-voice raw message id becomes `msg:<channel>|<ref>`, while
 * already-qualified refs (`msg:…`, `file:…`) and voice turns (`job:turn`) keep their own canonical key.
 */
export function sourceRefOf(channel: string | undefined, ref: string): string {
  if (!ref) {
    return "";
  }
  if (ref.startsWith("msg:") || ref.startsWith("file:")) {
    return ref;
  }
  if (typeof channel === "string" && channel !== "" && channel !== "voice") {
    return messageRefOf(channel, ref);
  }
  const t = parseTurnRef(ref);
  return t ? `${t.jobId}:${t.turnIndex}` : ref;
}

/** Whether he deleted `ref`'s line whole (a turn matched by `refKeyOf`, however either side spelled it). */
export const isGone = (ref: string, d: Deletions) =>
  d.refs.has(ref) || d.refs.has(refKeyOf(ref));

/** The cuts he made on `ref`, in the order he recorded them (a turn matched as `isGone` matches it). */
export const cutsOn = (ref: string, d: Deletions) =>
  d.cuts.get(ref) ?? d.cuts.get(refKeyOf(ref)) ?? [];

/** Whether he cut words inside `ref` (its line stays, some of its words gone): a text built beside it, a clip of it, shows none. */
export const isCut = (ref: string, d: Deletions) => cutsOn(ref, d).length > 0;

/** When `ref` was most recently deleted or cut (`Correction.at`), if recorded. */
export const deletedAtOf = (ref: string, d: Deletions) =>
  d.deletedAt?.get(ref) ?? d.deletedAt?.get(refKeyOf(ref));

const DAY_RECORD = "day-record:";
/** A unit's ref, or a turn's with or without its instant: never a thread entry or screen words, which are numbered alike. */
const UNIT_OR_TURN =
  /^(?:unit_|(?!(?:file|msg|quiet|screen-words|thread):)[^:\s]+:\d+(?:@|$))/u;
const isUndated = (c: Extract<Correction, { kind: "deleted" }>) =>
  !c.shown.some((key) => key.startsWith(DAY_RECORD)) &&
  [...c.refs, ...c.cuts.map((cut) => cut.ref)].some((r) =>
    UNIT_OR_TURN.test(r)
  );

/** Every deletion among his corrections, as the reads apply them. Pure. */
export function deletionsOf(corrections: readonly Correction[]): Deletions {
  const refs = new Set<string>();
  const oldHashes = new Set<string>();
  const cuts = new Map<string, ReadCut[]>();
  const deletedAt = new Map<string, string>();
  const hidden = new Map<string, string>();
  const unitDays = new Set<string>();
  let undatedAt: string | undefined;
  const markAt = (
    times: Map<string, string>,
    key: string,
    at: string
  ): void => {
    const prev = times.get(key);
    if (prev === undefined || Date.parse(at) > Date.parse(prev)) {
      times.set(key, at);
    }
  };
  for (const [batch, c] of corrections.entries()) {
    if (c.kind !== "deleted") {
      continue;
    }
    for (const ref of c.refs) {
      const key = refKeyOf(ref);
      refs.add(key);
      markAt(deletedAt, key, c.at);
    }
    for (const hash of c.oldHashes) {
      oldHashes.add(hash);
    }
    for (const cut of c.cuts) {
      const ref = refKeyOf(cut.ref);
      cuts.set(ref, [...(cuts.get(ref) ?? []), { ...cut, batch }]);
      markAt(deletedAt, ref, c.at);
    }
    const isUnitDeleted = c.refs.some((r) => r.startsWith("unit_"));
    for (const key of c.shown) {
      markAt(hidden, key, c.at);
      if (isUnitDeleted && key.startsWith(DAY_RECORD)) {
        unitDays.add(key);
      }
    }
    if (
      isUndated(c) &&
      (undatedAt === undefined || Date.parse(c.at) > Date.parse(undatedAt))
    ) {
      undatedAt = c.at;
    }
  }
  return {
    cuts,
    deletedAt,
    hidden,
    oldHashes,
    refs,
    unitDays,
    ...(undatedAt === undefined ? {} : { undatedAt }),
  };
}

/**
 * A cut of the words `from` to `to` in `text`, made when he said they go: their places and the digest of what was there
 * (16 hex), checked again at every read (`blankCuts`).
 */
export const cutOf = (
  ref: string,
  text: string,
  from: number,
  to: number
): Cut => ({
  digest: digest("sha256", text.slice(from, to), 16),
  from,
  ref,
  to,
});

const BLANK = /\S/g;

/**
 * `text` with `cuts` blanked: a space where a word was, its newlines kept, so the places of everything after it hold.
 * Only a cut whose digest is the words at its places applies; one that does not (the text changed since) blanks nothing.
 */
export function blankCuts(text: string, cuts: readonly ReadCut[] = []): string {
  let blanked = text;
  // One request quotes one version. A later request can quote the result.
  let input = text;
  let batch;
  for (const cut of cuts) {
    if (batch !== cut.batch) {
      input = blanked;
      batch = cut.batch;
    }
    if (
      cut.from < cut.to &&
      cut.to <= blanked.length &&
      digest("sha256", input.slice(cut.from, cut.to), 16) === cut.digest
    ) {
      blanked =
        blanked.slice(0, cut.from) +
        blanked.slice(cut.from, cut.to).replace(BLANK, " ") +
        blanked.slice(cut.to);
    }
  }
  return blanked;
}

/** A message's ref as a deletion names it (`msg:<source>|<id>`, `refs.ts`). */
export const messageRefOf = (source: string, id: string) =>
  `msg:${source}|${id}`;

/** A file's ref as a deletion names it (`file:<ref>`, `refs.ts`). */
export const fileRefOf = (ref: string) => `file:${ref}`;

/**
 * The words a read takes of one line: none at all when the line is gone whole, else its cuts blanked. The one way a
 * line's words come in (`words.ts`'s `transcripts`, `sources.ts`'s `deletedReadOf`).
 */
export const deletedWordsOf = (
  ref: string,
  text: string,
  d: Deletions
): string => (isGone(ref, d) ? "" : blankCuts(text, cutsOn(ref, d)));

/**
 * `events` with what he deleted applied: a message whose words are gone whole is dropped, a cut's words blanked. The one
 * way a source's messages come in, the draft paths aside (`draft-ask.ts` and `draft-send.ts`, which must send exactly what he approved).
 */
export const deletedEventsOf = (
  name: string,
  events: SourceEvent[],
  d: Deletions
) =>
  events.flatMap((e) => {
    const ref = messageRefOf(name, e.id);
    return isGone(ref, d) || isGone(e.id, d)
      ? []
      : [
          {
            ...e,
            text: blankCuts(e.text, [...cutsOn(ref, d), ...cutsOn(e.id, d)]),
            ...(e.reaction
              ? {
                  reaction: {
                    ...e.reaction,
                    onText:
                      typeof e.reaction.onId === "string" &&
                      e.reaction.onId !== ""
                        ? deletedWordsOf(
                            e.reaction.onId,
                            deletedWordsOf(
                              messageRefOf(name, e.reaction.onId),
                              e.reaction.onText ?? "",
                              d
                            ),
                            d
                          )
                        : undefined,
                  },
                }
              : {}),
          },
        ];
  });
/** The key a derived read is known by in a deletion's `shown`: an episode's words, a situation (a person's or a project's), a communication style, a day's record; add-ons name their own (`personal/`). */
export const shownKeyOf = {
  communicationStyle: (page: string) => `communication-style:${page}`,
  dayRecord: (day: string) => `${DAY_RECORD}${day}`,
  episode: (id: string) => `episode:${id}`,
  projectSituation: (project: string) => `project-situation:${project}`,
  situation: (ref: string) => `situation:${ref}`,
};

/**
 * Whether a derived read was shown words he deleted (`built` is when it was made): it shows again only once it is redone
 * after that deletion, which its readers get by hiding it now (an absent one is due, `isDue`).
 */
export const isHiddenUntilRedone = (
  key: string,
  built: string,
  d: Deletions
) => {
  const at = d.hidden.get(key);
  return at !== undefined && Date.parse(built) < Date.parse(at);
};

/**
 * Whether a text read from words of `days` was made before a deletion that touched one of them, or that recorded no day:
 * for a reader that can't ask which words it reached, so it hides one too many rather than show words he deleted.
 */
export const isMadeBeforeDeletionOn = (
  days: readonly string[],
  built: string,
  d: Deletions
) =>
  (d.undatedAt !== undefined && Date.parse(built) < Date.parse(d.undatedAt)) ||
  days.some((day) => isHiddenUntilRedone(shownKeyOf.dayRecord(day), built, d));

/**
 * Whether a unit he deleted whole may be on one of `days`, whenever a text read from them was made: nights before 2027 read
 * such a unit's words again and stored summaries newer than its deletion.
 */
export const hasDeletedUnitOn = (days: readonly string[], d: Deletions) =>
  days.some((day) => d.unitDays?.has(shownKeyOf.dayRecord(day)) === true);

/** What a record read from words rests on: its own id, the channel and line it cites, its unit and the unit's hash then. */
export interface ReadFrom {
  channel?: string;
  id: string;
  ref?: string | null;
  unit?: string;
  unitHash?: string | null;
}

/**
 * Whether a record read from those words is gone: he deleted or cut it, the channel-qualified line it cites or its
 * unit, or it was read under a unit hash a deletion changed (its words went, so what was read from them is gone, never
 * history).
 */
export const isDeleted = (r: ReadFrom, d: Deletions) => {
  const ref = r.ref ?? "";
  const qualified =
    typeof r.channel === "string" && r.channel !== "" && ref !== ""
      ? sourceRefOf(r.channel, ref)
      : undefined;
  return (
    isGone(r.id, d) ||
    (ref !== "" && (isGone(ref, d) || isCut(ref, d))) ||
    (qualified !== undefined &&
      (isGone(qualified, d) || isCut(qualified, d))) ||
    (r.unit !== undefined && r.unit !== "" && isGone(r.unit, d)) ||
    (r.unitHash !== undefined &&
      r.unitHash !== null &&
      d.oldHashes.has(r.unitHash))
  );
};

/** Whether an observation record is deleted or cut under `d` (by id, source-qualified ref, unit, or old unitHash). */
export const isObservationDeleted = (
  o: {
    id: string;
    madeBy?: { unitHash?: string };
    source?: { channel?: string; ref?: string };
    unit?: string;
  },
  d: Deletions
) =>
  isDeleted(
    {
      channel: o.source?.channel,
      id: o.id,
      ref: o.source?.ref ?? "",
      unit: o.unit,
      unitHash: o.madeBy?.unitHash,
    },
    d
  );

/**
 * The stored layers a deletion is worked out over, as the door reads them: ids and refs only, never a text, so nothing of
 * what is deleted is read here.
 */
export interface DeletionLayers {
  /** The cards, with the step each rides on (`subject`) and the refs its links name (`refs`), when it has any. */
  cards: { id: string; subject?: string; refs?: string[] }[];
  /** The matters and their steps. */
  matters: { id: string; steps: string[] }[];
  /** The facts, with the line they cite and their unit. */
  observations: { id: string; source: string; unit: string }[];
  /** The derived reads shown units: a situation or an add-on's read, and the units (or, for a project's or a matter's situation, the refs it cites) each was shown. */
  shown: { id: string; units: string[] }[];
  /** The to-do items' ledger keys. */
  todoItems: string[];
  /** The units and the refs inside them (messages, turns). */
  units: { id: string; refs: string[]; quotes?: string[] }[];
}

/** What a deletion reaches, by layer: what the door then hides, withdraws, reads again or removes from his list. */
export type Dependents = Record<
  "cards" | "facts" | "matters" | "shown" | "todoItems" | "units",
  string[]
>;

/**
 * What deleting `refs` reaches, in the stored layers it is shown: a message or a turn reaches its unit, the unit its facts,
 * a fact its matter and the cards on it; a matter reaches the cards on its steps and the to-do items among them; a to-do
 * item's key is removed from his list, and a derived read shown them is no longer good. A card is withdrawn when he names
 * it, or when a step or a link of it is reached. Pure.
 */
export function dependentsOf(
  refs: readonly string[],
  layers: DeletionLayers
): Dependents {
  const asked = new Set(refs.map(refKeyOf));
  const units = layers.units.filter(
    (u) =>
      asked.has(u.id) ||
      [...u.refs, ...(u.quotes ?? [])].some((r) => asked.has(refKeyOf(r)))
  );
  const unitIds = new Set(units.map((u) => u.id));
  const facts = layers.observations.filter(
    (o) =>
      asked.has(o.id) || asked.has(refKeyOf(o.source)) || unitIds.has(o.unit)
  );
  const steps = new Set([...asked, ...facts.map((o) => o.id)]);
  // A matter he names is reached by its own id; another by a step of it.
  const matters = layers.matters.filter(
    (m) => asked.has(m.id) || m.steps.some((s) => steps.has(refKeyOf(s)))
  );
  // A matter he deleted takes its to-do items with it: his list's steps go as his Drop removes them.
  const removed = new Set([
    ...asked,
    ...matters.filter((m) => asked.has(m.id)).flatMap((m) => m.steps),
  ]);
  return {
    cards: layers.cards
      .filter(
        (c) =>
          asked.has(c.id) ||
          (c.subject !== undefined && steps.has(refKeyOf(c.subject))) ||
          (c.refs ?? []).some((r) => steps.has(refKeyOf(r)))
      )
      .map((c) => c.id),
    facts: facts.map((o) => o.id),
    matters: matters.map((m) => m.id),
    shown: layers.shown
      .filter((s) => s.units.some((u) => steps.has(u) || unitIds.has(u)))
      .map((s) => s.id),
    todoItems: layers.todoItems.filter((t) => removed.has(t)),
    units: [...unitIds],
  };
}

/**
 * Whether a copy of his words outside memory holds what a deletion removes: one of its `texts` holds the deleted words
 * (by the quote check), or one of its `refs` is a deleted ref. Pure; made by `copyMatchOf`.
 */
export type HoldsDeleted = (
  texts: readonly (string | null)[],
  refs: readonly string[]
) => boolean;

/** What a why rests on: a supersession's two observations, or a retired status's `by`. */
export interface WhyOf {
  by?: string | null;
  observation?: string;
  why?: string | null;
}

/** A why is written from the words of the observations it names: none when he deleted either, their ids kept. */
export const whyNow = <T extends WhyOf>(r: T, gone: ReadonlySet<string>): T =>
  typeof r.why === "string" &&
  [r.by, r.observation].some(
    (id) => typeof id === "string" && id !== "" && gone.has(id)
  )
    ? { ...r, why: null }
    : r;

/** Bind the actual write set, including word-only matches deliberately left alone. */
export const deletionDigestOf = (p: {
  refs: readonly string[];
  cuts: readonly Cut[];
  retained?: readonly string[];
  oldHashes?: readonly string[];
  reaches?: Dependents;
}) =>
  digest(
    "sha256",
    JSON.stringify({
      refs: p.refs.toSorted(),
      cuts: p.cuts
        .map((c) => JSON.stringify([c.ref, c.from, c.to, c.digest]))
        .sort(),
      retained: p.retained?.toSorted(),
      hashes: p.oldHashes?.toSorted(),
      reaches:
        p.reaches &&
        Object.entries(p.reaches)
          .map(([kind, ids]) => JSON.stringify([kind, ids.toSorted()]))
          .sort(),
    }),
    16
  );
