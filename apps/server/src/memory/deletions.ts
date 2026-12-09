import { digest } from "../core/hash";
import type { Correction, Cut } from "../records/observation";
import type { SourceEvent } from "../records/source";
import { parseTurnRef } from "../sources/voice-server/voice-turns";

// A deletion (docs/glossary.md): his word that something goes from memory, kept as one line of corrections.jsonl (kind
// `deleted`) and applied by every read of the words it removed: a ref's line is gone whole, a cut's words are blanked, and
// what was read from them is gone too (`isDeleted`). Nothing of the deleted text is ever stored: a cut keeps its places and
// the digest of what was there. `dependentsOf` is the one resolver of what a deletion reaches in the stored layers; the
// steps that write it (the door) hand it what it is shown, so this file reads nothing and nothing imports it back.

/** Every deletion he recorded, as the reads apply them. */
export interface Deletions {
  /** The cuts of each ref, in the order he recorded them. */
  cuts: ReadonlyMap<string, Cut[]>;
  /** The newest deletion timestamp (`Correction.at`) for each deleted or cut ref key (`refKeyOf`). */
  deletedAt?: ReadonlyMap<string, string>;
  /** Each derived read shown the deleted words (`shownKeyOf`), with the instant of that deletion. */
  hidden: ReadonlyMap<string, string>;
  /** The matter versions a deletion kept (`shownKeyOf.matterVersion`), with the ref keys each reads on without. */
  keptMatterVersions?: ReadonlyMap<string, ReadonlySet<string>>;
  /** A unit's hash as it stood before a deletion of its words: what was read under it is gone, never history. */
  oldHashes: ReadonlySet<string>;
  /** The refs whose line is gone whole (a unit, a fact, an episode, a message, a turn, a file, a matter or its event, a card). */
  refs: ReadonlySet<string>;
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
  const t = parseTurnRef(ref);
  if (t) {
    return `${t.jobId}:${t.turnIndex}`;
  }
  if (ref.startsWith("msg:") || ref.startsWith("file:")) {
    return ref;
  }
  return channel && channel !== "voice" ? messageRefOf(channel, ref) : ref;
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

/** Every deletion among his corrections, as the reads apply them. Pure. */
export function deletionsOf(corrections: readonly Correction[]): Deletions {
  const refs = new Set<string>();
  const oldHashes = new Set<string>();
  const cuts = new Map<string, Cut[]>();
  const deletedAt = new Map<string, string>();
  const hidden = new Map<string, string>();
  const keptMatterVersions = new Map<string, Set<string>>();
  const markAt = (key: string, at: string) => {
    const prev = deletedAt.get(key) ?? "";
    if (at > prev) {
      deletedAt.set(key, at);
    }
  };
  for (const c of corrections) {
    if (c.kind !== "deleted") {
      continue;
    }
    for (const ref of c.refs) {
      const key = refKeyOf(ref);
      refs.add(key);
      markAt(key, c.at);
    }
    for (const hash of c.oldHashes) {
      oldHashes.add(hash);
    }
    for (const cut of c.cuts) {
      const ref = refKeyOf(cut.ref);
      cuts.set(ref, [...(cuts.get(ref) ?? []), cut]);
      markAt(ref, c.at);
    }
    for (const key of c.shown) {
      hidden.set(key, [hidden.get(key) ?? "", c.at].sort().at(-1) as string);
    }
    for (const kept of c.keptMatterVersions ?? []) {
      const dropped = keptMatterVersions.get(kept.key) ?? new Set<string>();
      for (const ref of kept.dropped) {
        dropped.add(refKeyOf(ref));
      }
      keptMatterVersions.set(kept.key, dropped);
    }
  }
  return { cuts, deletedAt, hidden, keptMatterVersions, oldHashes, refs };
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
export function blankCuts(text: string, cuts: readonly Cut[] = []): string {
  let blanked = text;
  for (const cut of cuts) {
    if (
      cut.from < cut.to &&
      cut.to <= blanked.length &&
      digest("sha256", blanked.slice(cut.from, cut.to), 16) === cut.digest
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
          },
        ];
  });
/** The key a derived read is known by in a deletion's `shown`: a persona, a history's month or story, a situation (a person's, a project's, a matter's). */
export const shownKeyOf = {
  history: (ref: string, month: string) => `history:${ref}:${month}`,
  matterSituation: (matter: string) => `matter-situation:${matter}`,
  matterVersion: (matter: string, rev: number) => `matter:${matter}:${rev}`,
  persona: (ref: string) => `persona:${ref}`,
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
  return at !== undefined && built < at;
};

/** What a record read from words rests on: its own id, the channel and line it cites, its unit and the unit's hash then. */
export interface ReadFrom {
  channel?: string;
  id: string;
  ref?: string;
  unit?: string;
  unitHash?: string;
}

/**
 * Whether a record read from those words is gone: he deleted or cut it, the channel-qualified line it cites or its
 * unit, or it was read under a unit hash a deletion changed (its words went, so what was read from them is gone, never
 * history).
 */
export const isDeleted = (r: ReadFrom, d: Deletions) => {
  const ref = r.ref ?? "";
  const qualified =
    r.channel && ref !== "" ? sourceRefOf(r.channel, ref) : undefined;
  return (
    isGone(r.id, d) ||
    (ref !== "" && (isGone(ref, d) || isCut(ref, d))) ||
    (qualified !== undefined &&
      (isGone(qualified, d) || isCut(qualified, d))) ||
    (r.unit !== undefined && r.unit !== "" && isGone(r.unit, d)) ||
    (r.unitHash !== undefined && d.oldHashes.has(r.unitHash))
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
  /** The derived reads shown units: a persona, a history's month, a situation, and the units (or, for a project's or a matter's situation, the refs it cites) each was shown. */
  shown: { id: string; units: string[] }[];
  /** The to-do items' ledger keys. */
  todoItems: string[];
  /** The units and the refs inside them (messages, turns). */
  units: { id: string; refs: string[] }[];
}

/** What a deletion reaches, by layer: what the door then hides, withdraws, reads again or removes from his list. */
export interface Dependents {
  /** The cards to withdraw. */
  cards: string[];
  /** The facts read from the deleted words. */
  facts: string[];
  /** The matters holding a deleted step. */
  matters: string[];
  /** The derived reads shown them, which are redone before they show again. */
  shown: string[];
  /** The to-do items to remove from his list (`changeTodoItem`). */
  todoItems: string[];
  /** The units holding the deleted words, read again. */
  units: string[];
}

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
    (u) => asked.has(u.id) || u.refs.some((r) => asked.has(refKeyOf(r)))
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

/**
 * The digest of a plan's exact set: its refs, its cuts' places and digests, bound targets, each reached matter
 * version's fate and matter log event taken (`matters`: kept with what it drops, hidden, or a `mev_` id), and
 * `withSources`.
 */
export const deletionDigestOf = (p: {
  copies?: readonly { id: string }[];
  cuts: readonly Cut[];
  matters?: readonly string[];
  named: readonly { id: string }[];
  reaches?: {
    cards?: readonly string[];
    todoItems?: readonly string[];
    units?: readonly string[];
  };
  withSources: boolean;
}) =>
  digest(
    "sha256",
    JSON.stringify({
      cards: (p.reaches?.cards ?? []).toSorted(),
      copies: (p.copies ?? []).map((c) => c.id).sort(),
      cuts: p.cuts.map((c) => [c.ref, c.from, c.to, c.digest]).sort(),
      // Absent while no matter version is reached: a plan's digest without one stays as it was.
      ...(p.matters?.length && { matters: p.matters.toSorted() }),
      refs: p.named.map((n) => n.id).sort(),
      todoItems: (p.reaches?.todoItems ?? []).toSorted(),
      units: (p.reaches?.units ?? []).toSorted(),
      withSources: p.withSources,
    }),
    16
  );
