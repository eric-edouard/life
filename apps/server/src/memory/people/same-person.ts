import type { Truth } from "../identity/read-truth";
import { nameKey } from "../identity/unit-names";
import { latestInUseOf } from "../refs/ref-kinds";
import type { People } from "./people-types";

// The likely matches the folds leave (life#727): a guess Life uses and someone else going by its whole name, or someone
// he knows whom Life already knows by the guess's name, never joined by a fact. Asked as one card ("Are these the same
// person?"), never decided by Life; worked out when the open requests are read, never stored.

const REF = /^same:(person:[^~]+)~(person:[^~]+)$/;
/** A card's ref, bound to both people, so a tap answers only the pair he saw. */
export const samePersonRefOf = (guess: string, other: string) =>
  `same:${guess}~${other}`;
/** The guess and the other person a card's ref names; none for another ref. */
export const samePersonPairOf = (ref: string) => {
  const [, guess = "", other = ""] = REF.exec(ref) ?? [];
  return { guess, other };
};

/** A chat's handle (a network's id, a bridge's sender, a phone, an address), not a name: what his "Different" is written against. */
const HANDLE = /^[@+_\d]|@/;
const SPACES = /\s+/;
/** A whole name: two words or more, as written ("Jean-Pierre" is one). */
const isWholeName = (n: string) => n.trim().split(SPACES).length > 1;
const LOWER = /^\p{Ll}/u;
/** A guess's description, not a name: it starts in lower case ("the shop plumber"); its name field holds one when the messages gave no name. */
const isDescription = (n: string) => LOWER.test(n.trim());
/**
 * Each unconfirmed inferred person in use (`!isKnownToHim`, including confident ones at or above `INFERRED_SURE_AT`),
 * not folded, not an organization, with a handle, and someone else going by its whole name: his directory (a name or
 * an alias), his Contacts, or another such person (one card for the two, asked of the one with handles, the smaller id
 * when both have); or, by any name, someone he knows (`isKnownToHim`) whom its name reads as by his word or by another
 * of Life's readings linked to them (`readingNow`), the account's other name (`called`). Also two unfolded,
 * non-ambiguous Contacts cards sharing a whole name and no handle. A pair his word settled is never asked again:
 * `same-person` folded it, or a `not-this-person` on a handle that reads as one of them names the other.
 */
export function samePersonPairsOf(
  people: Pick<
    People,
    | "ambiguousCards"
    | "canon"
    | "contacts"
    | "corrections"
    | "inferred"
    | "isKnownToHim"
    | "isOrganization"
    | "readingNow"
    | "relationOf"
    | "resolve"
  > & { truth: Pick<Truth, "people"> }
) {
  const { canon } = people;
  const guesses = new Map(
    [...latestInUseOf(people.inferred)].filter(
      ([ref]) =>
        canon(ref) === ref &&
        !people.isKnownToHim(ref) &&
        !people.isOrganization(ref)
    )
  );
  const ambiguous = new Set(people.ambiguousCards.map((a) => a.card));
  const contactCards = new Map<string, (typeof people.contacts)[number]>(
    people.contacts
      .map((c): [string, (typeof people.contacts)[number]] => [
        `person:${c.id}`,
        c,
      ])
      .filter(
        ([ref]) =>
          canon(ref) === ref &&
          !ambiguous.has(ref) &&
          !people.isOrganization(ref)
      )
  );
  // Its handles that still read as it: one he refused for it reads as no one, and is never asked about again.
  const handlesOf = (ref: string) => {
    const g = guesses.get(ref);
    if (g) {
      return g.namesAndHandles.filter(
        (h) =>
          HANDLE.test(h) &&
          nameKey(h) !== nameKey(g.name) &&
          people.resolve(h) === ref
      );
    }
    const c = contactCards.get(ref);
    if (c) {
      return c.handles.filter(
        (h) => HANDLE.test(h) && people.resolve(h) === ref
      );
    }
    return [];
  };
  /** What someone is to him, with a guess's handle, so two of one name read apart. */
  const lineOf = (ref: string) =>
    [people.relationOf(ref), handlesOf(ref)[0]].filter(Boolean).join(", ");
  const byName = Map.groupBy(
    [
      ...people.truth.people.flatMap((p) =>
        [p.name, ...p.aliases].map((n) => ({ n, ref: `person:${p.id}` }))
      ),
      ...people.contacts.map((c) => ({ n: c.name, ref: `person:${c.id}` })),
      ...[...guesses].flatMap(([ref, g]) =>
        isDescription(g.name) ? [] : [{ n: g.name, ref }]
      ),
    ].filter(({ n }) => isWholeName(n)),
    ({ n }) => nameKey(n)
  );
  // His "Different", either way round: a handle refused for one that reads as the other now.
  const refused = new Set(
    people.corrections.flatMap((c) => {
      const reads =
        c.kind === "not-this-person" ? people.resolve(c.nameOrHandle) : null;
      const to = c.kind === "not-this-person" ? canon(c.person) : "";
      return typeof reads === "string" && reads !== ""
        ? [`${reads}|${to}`, `${to}|${reads}`]
        : [];
    })
  );
  const isAskedOf = (first: string, second: string) => {
    if (handlesOf(first).length === 0) {
      return false;
    }
    // An inferred guess always folds into a known person/contact, never the reverse.
    if (guesses.has(first) && !guesses.has(second)) {
      return true;
    }
    if (!guesses.has(first) && guesses.has(second)) {
      return false;
    }
    return !(handlesOf(second).length > 0 && second < first);
  };
  const pairs = new Map<
    string,
    {
      /** The guess's name Life knows the other by, when that is what joins them; null: the same whole name. */
      called: string | null;
      guess: string;
      handles: string[];
      lines: [string, string];
      other: string;
    }
  >();
  /** Who a guess may be: someone going by its whole name, or someone his word or a linked reading knows by its name (`called`). */
  const othersOf = (g: { name: string }) => {
    if (isDescription(g.name)) {
      return [];
    }
    // A name alone is weak: his directory or his Contacts going by a first name asks nothing, nor a name two of his
    // people share that a guess links to one of them; only his word or a reading linked to one person does.
    const reads = people.readingNow(g.name);
    const isLinked =
      reads?.by === "his word" || (reads?.by === "guess" && !reads.isShared);
    return [
      ...(isWholeName(g.name) ? (byName.get(nameKey(g.name)) ?? []) : []).map(
        ({ ref }) => ({ called: null, ref })
      ),
      ...(reads && isLinked && people.isKnownToHim(reads.ref)
        ? [{ called: g.name, ref: reads.ref }]
        : []),
    ];
  };
  const addPair = (first: string, second: string, called: string | null) => {
    const other = canon(second);
    const both = [first, other].sort().join("|");
    // Of two records with handles, the card asks of the one with handles, the smaller id when both have.
    const [asked, them] = isAskedOf(first, other)
      ? [first, other]
      : [other, first];
    if (
      other !== first &&
      !pairs.has(both) &&
      !people.isOrganization(other) &&
      !refused.has(`${first}|${other}`) &&
      handlesOf(asked).length > 0
    ) {
      pairs.set(both, {
        called,
        guess: asked,
        handles: handlesOf(asked),
        lines: [lineOf(asked), lineOf(them)],
        other: them,
      });
    }
  };
  for (const [guess, g] of guesses) {
    for (const { called, ref } of othersOf(g)) {
      addPair(guess, ref, called);
    }
  }
  for (const [cardRef, c] of contactCards) {
    if (!isWholeName(c.name) || isDescription(c.name)) {
      continue;
    }
    for (const { ref } of byName.get(nameKey(c.name)) ?? []) {
      const other = canon(ref);
      if (contactCards.has(other)) {
        addPair(cardRef, other, null);
      }
    }
  }
  return [...pairs.values()];
}

const shown = (name: string, line: string) =>
  line ? `${name} (${line})` : name;

/** Each pair as its card asks it: the guess's handles, the other as who it may be, each with its line so the two read apart, what joins them (the kind's context, or the name Life knows the other by), the ref bound to both, and both refs for what rides on it. */
export const samePersonAsksOf = (
  people: Pick<People, "nameOf" | "partyOf">,
  pairs: ReturnType<typeof samePersonPairsOf>
) =>
  pairs.map((p) => ({
    about: p.handles,
    ...(typeof p.called === "string" &&
      p.called !== "" && {
        context: `Life knows ${people.nameOf(p.other)} by the name “${p.called}” too; no handle joins them.`,
      }),
    likelyPeople: [people.partyOf(p.other)],
    /** The kept lines about either of them, each once. */
    linesOf: <L>(byRef: ReadonlyMap<string, L[]>) => [
      ...new Set([p.guess, p.other].flatMap((r) => byRef.get(r) ?? [])),
    ],
    question: `Is ${shown(people.nameOf(p.guess), p.lines[0])} the same person as ${shown(people.nameOf(p.other), p.lines[1])}?`,
    ref: samePersonRefOf(p.guess, p.other),
    refs: [p.guess, p.other],
  }));
