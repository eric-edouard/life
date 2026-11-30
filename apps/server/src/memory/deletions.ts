import { digest } from "../core/hash";
import type { Correction, Cut, Observation } from "../records/observation";
import type { SourceEvent } from "../records/source";
import { unitVersionKey } from "../records/unit";
import { parseTurnRef } from "../sources/voice-server";

// A deletion (docs/glossary.md): his word that something goes from memory, kept as one line of corrections.jsonl (kind
// `deleted`) and applied by every read of the words it removed: a ref's line is gone whole, a cut's words are blanked, and
// what was read from them is gone too (`isObservationDeleted`). Nothing of the deleted text is ever stored: a cut keeps its places and
// the digest of what was there. `dependentsOf` is the one resolver of what a deletion reaches in the stored layers; the
// steps that write it (the door) hand it what it is shown, so this file reads nothing and nothing imports it back.

/** Every deletion he recorded, as the reads apply them. */
export interface Deletions {
  /** The cuts of each ref, in the order he recorded them. */
  cuts: ReadonlyMap<string, Cut[]>;
  /** Each derived read shown the deleted words (`shownKeyOf`), with the instant of that deletion. */
  hidden: ReadonlyMap<string, string>;
  /** Deleted unit versions (unit and hash). Older deletions supply only a hash. */
  oldHashes: ReadonlySet<string>;
  /** The refs whose line is gone whole (a unit, a fact, an episode, a message, a turn, a file, a matter, a card). */
  refs: ReadonlySet<string>;
}

/** No deletion at all: a process's, a test's, or a read of words nothing touched. */
export const NO_DELETIONS: Deletions = {
  cuts: new Map(),
  hidden: new Map(),
  oldHashes: new Set(),
  refs: new Set(),
};

/** The same source line in a correction, unit or fact: a message includes its source, a turn its job and index. */
export const refKeyOf = (ref: string, source?: string) => {
  if (source && source !== "voice") {
    const prefix = `msg:${source}|`;
    return ref.startsWith(prefix) ? ref : prefix + ref;
  }
  const t = parseTurnRef(ref);
  return t ? `${t.jobId}:${t.turnIndex}` : ref;
};

export const isGone = (ref: string, d: Deletions, source?: string) =>
  d.refs.has(ref) || d.refs.has(refKeyOf(ref, source));

export function cutsOn(ref: string, d: Deletions, source?: string) {
  const key = refKeyOf(ref, source);
  const cuts = d.cuts.get(key) ?? [];
  const raw = key !== ref && d.cuts.get(ref);
  return raw ? [...cuts, ...raw] : cuts;
}

/** Whether he cut words inside `ref` (its line stays, some of its words gone): a text built beside it, a clip of it, shows none. */
export const isCut = (ref: string, d: Deletions, source?: string) =>
  cutsOn(ref, d, source).length > 0;

/** Every deletion among his corrections, as the reads apply them. Pure. */
export function deletionsOf(corrections: readonly Correction[]): Deletions {
  const refs = new Set<string>();
  const oldHashes = new Set<string>();
  const cuts = new Map<string, Cut[]>();
  const hidden = new Map<string, string>();
  for (const c of corrections) {
    if (c.kind !== "deleted") {
      continue;
    }
    for (const ref of c.refs) {
      refs.add(refKeyOf(ref));
    }
    for (const hash of c.oldHashes) {
      oldHashes.add(
        typeof hash === "string" ? hash : unitVersionKey(hash.unit, hash.hash)
      );
    }
    for (const cut of c.cuts) {
      const ref = refKeyOf(cut.ref);
      cuts.set(ref, [...(cuts.get(ref) ?? []), cut]);
    }
    for (const key of c.shown) {
      hidden.set(key, [hidden.get(key) ?? "", c.at].sort().at(-1) as string);
    }
  }
  return { cuts, hidden, oldHashes, refs };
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
 * way a source's messages come in, the send paths aside (`draft-send.ts`, which must send exactly what he approved).
 */
export const deletedEventsOf = (
  name: string,
  events: SourceEvent[],
  d: Deletions
) =>
  events.flatMap((e) =>
    isGone(e.id, d, name)
      ? []
      : [{ ...e, text: blankCuts(e.text, cutsOn(e.id, d, name)) }]
  );

/** The key a derived read is known by in a deletion's `shown`: a persona, a history's month or story, a situation (a person's, a project's, a matter's). */
export const shownKeyOf = {
  history: (ref: string, month: string) => `history:${ref}:${month}`,
  matterSituation: (matter: string) => `matter-situation:${matter}`,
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

/** Older corrections recorded only the hash, so they still hide the content they removed. */
export const isDeletedUnitVersion = (
  unit: string,
  hash: string,
  d: Deletions
) => d.oldHashes.has(hash) || d.oldHashes.has(unitVersionKey(unit, hash));

/** A fact read from a removed or cut line, or from a deleted version of its unit, is gone even from history. */
export function isObservationDeleted(o: Observation, d: Deletions) {
  const { channel, ref } = o.source ?? {};
  return (
    isGone(o.id, d) ||
    isGone(o.unit, d) ||
    (ref !== undefined &&
      (isGone(ref, d, channel) || isCut(ref, d, channel))) ||
    (o.madeBy !== undefined &&
      isDeletedUnitVersion(o.unit, o.madeBy.unitHash, d))
  );
}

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
  const asked = new Set(refs.map((ref) => refKeyOf(ref)));
  const units = layers.units.filter(
    (u) => asked.has(u.id) || u.refs.some((r) => asked.has(r))
  );
  const unitIds = new Set(units.map((u) => u.id));
  const facts = layers.observations.filter(
    (o) => asked.has(o.id) || asked.has(o.source) || unitIds.has(o.unit)
  );
  const steps = new Set([...asked, ...facts.map((o) => o.id)]);
  // A matter he names is reached by its own id; another by a step of it.
  const matters = layers.matters.filter(
    (m) => asked.has(m.id) || m.steps.some((s) => steps.has(s))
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
          (c.subject !== undefined && steps.has(c.subject)) ||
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
