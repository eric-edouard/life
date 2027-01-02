import { wholeWordOf } from "../../core/clip-words";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { CONTACT_PREFIX } from "../../records/contact-person";
import type { Correction } from "../../records/correction";
import { isSameBirthday } from "../../records/fields";
import type { InferredPerson } from "../../records/inferred-person";
import {
  INFERRED_PREFIX,
  INFERRED_USE_AT,
} from "../../records/inferred-person";
import type { Observation } from "../../records/observation";
import type { DirectoryParty } from "../../records/people-file";
import { firstNameOf } from "../../records/people-file";
import type { Unit } from "../../records/unit";
import { contactKeyOf } from "../../sources/contacts/contacts";
import { OWNER, phonesAndEmailsOf } from "../identity/read-truth";
import { nameKey } from "../identity/unit-names";
import { enabledSources, sourceOf } from "../units/sources";
import type { HandleFrom } from "../units/units";
import { UNKNOWN } from "../units/units";
import type { ContactNow } from "./contact-people";
import type { Reading } from "./name-reading";
import { isSameNameOrHandle, readingOf } from "./name-reading";

// Who a name, handle or person ref is now: truth/, the people his Contacts name, the people Life inferred and the
// owner's corrections, in that order of trust under his word. Every reader and step resolves people through here.

const WHO = /^(person|unknown):/;

/** A speaker as a reader sees it: the readable name when there is one (else `nameOf`'s, so an id never reaches a model as a word), else the id without its `person:` prefix. */
export const who = (
  x: { speaker: string; speakerName?: string },
  nameOf?: (ref: string) => string
) => x.speakerName ?? nameOf?.(x.speaker) ?? x.speaker.replace(WHO, "");

const tierOf = (ref: string) => {
  if (ref.startsWith(`person:${INFERRED_PREFIX}`)) {
    return 2;
  }
  return ref.startsWith(`person:${CONTACT_PREFIX}`) ? 1 : 0;
};

/** The ref a loop of folds reads as: the best tier (truth/, then his Contacts, then a guess), then the smallest. */
const bestOf = (loop: string[]) =>
  loop.toSorted((a, b) => tierOf(a) - tierOf(b) || a.localeCompare(b))[0] ?? "";

/**
 * Who a name as written and a person ref are now: `resolve` is what a name as written reads as (`readingOf`), folded; `canon` folds a
 * ref, his `same-person` over what each inferred id's name as written reads as now, so every id a name as written was ever given is
 * the one person it reads as. A contact person folds too: into whoever its whole name is in truth/, else by a handle
 * it shares with someone, else by its name (`namesTheSame`); and a guess made for one of its handles is the contact
 * person. A card whose whole name and whose handles say more than one person folds into no one (an ambiguous card: his to say).
 * A WhatsApp `@lid` reads as the phone its bridge maps it to (`lidPhones`), so a guess made for it is that phone's person.
 */
export function foldsOf(
  people: DirectoryParty[],
  inferred: InferredPerson[],
  corrections: Correction[],
  contacts: ContactNow[],
  lidPhones?: ReadonlyMap<string, string>
) {
  const reading = readingOf(people, inferred, corrections, contacts, lidPhones);
  const read = (nameOrHandle: string, from?: HandleFrom) =>
    reading(nameOrHandle, from)?.ref ?? null;
  // His word that a handle is not someone: a card holding that handle is not them by its name either.
  const isRuledOut = (c: ContactNow, ref: string) =>
    corrections.some(
      (x) =>
        x.kind === "not-this-person" &&
        x.person === ref &&
        c.handles.some((s) => isSameNameOrHandle(s, x.nameOrHandle))
    );
  const into = new Map<string, string>();
  for (const r of inferred) {
    const self = `person:${r.id}`;
    const targets = [
      ...new Set(
        r.namesAndHandles
          .map((x) => read(x))
          .filter((x): x is string => Boolean(x))
      ),
    ];
    const others = targets.filter((x) => x !== self);
    if (others.length > 0) {
      const winner = bestOf(others);
      into.set(self, winner);
      if (r.confidence >= INFERRED_USE_AT && others.length > 1) {
        for (const target of others) {
          if (
            target !== winner &&
            target.startsWith(`person:${INFERRED_PREFIX}`) &&
            !into.has(target)
          ) {
            into.set(target, winner);
          }
        }
      }
    }
  }
  // A card whose whole name and whose handles say more than one person, to settle once the folds are known.
  const torn: { card: string; people: string[] }[] = [];
  for (const c of contacts) {
    const self = `person:${c.id}`;
    const says = saidBy(c, self, read, people, isRuledOut);
    if (says.people.length > 1) {
      torn.push({ card: self, people: says.people });
    } else {
      const target = says.people[0] ?? says.maybe;
      if (target !== undefined && target !== "") {
        into.set(self, target);
      }
    }
  }
  for (const c of corrections) {
    if (c.kind === "same-person") {
      into.set(c.from, c.to);
    }
  }
  const canon = (ref: string) => {
    const path: string[] = [];
    let r = ref;
    while (!path.includes(r)) {
      const next = into.get(r);
      if (next === undefined) {
        break;
      }
      path.push(r);
      r = next;
    }
    // A loop reads as its best ref: truth/, then his Contacts, then a guess, then the smallest id.
    return into.has(r) ? bestOf(path.slice(path.indexOf(r))) : r;
  };
  // A card he settled himself (`same-person`) is placed; one whose name and handles are one person after all (a
  // guess folded into them) is theirs; the rest is not Life's to place: no one's until he says (an ambiguous card), and each
  // handle truth/ knows still reads as its own person.
  const ambiguousCards = torn.flatMap((t) => {
    if (canon(t.card) !== t.card) {
      return [];
    }
    const now = [...new Set(t.people.map(canon))];
    const [only] = now;
    if (now.length === 1 && only !== undefined) {
      into.set(t.card, only);
      return [];
    }
    return [{ card: t.card, people: now }];
  });
  /** What a name as written reads as now, folded, with where that came from; `from` where it was read, when known. */
  const readingNow = (
    nameOrHandle: string,
    from?: HandleFrom,
    inConversation?: string
  ): Reading | null => {
    const r = reading(nameOrHandle, from, inConversation);
    return r && { ...r, ref: canon(r.ref) };
  };
  const resolve = (
    nameOrHandle: string,
    from?: HandleFrom,
    inConversation?: string
  ) => readingNow(nameOrHandle, from, inConversation)?.ref ?? null;
  return { ambiguousCards, canon, readingNow, resolve };
}

/**
 * Who a contact card says it is: `people`, whoever its whole name is in truth/ and whoever each of its handles reads
 * as (every handle, so their order never decides), and whoever has the card's first name and birthday
 * (`isSameFirstNameAndBirthday`), each once; and `maybe`, whoever its name may still be when
 * nothing else says (`namesTheSame`).
 */
function saidBy(
  c: ContactNow,
  self: string,
  read: (nameOrHandle: string, from?: HandleFrom) => string | null,
  people: DirectoryParty[],
  isRuledOut: (c: ContactNow, ref: string) => boolean
) {
  const named = read(c.name);
  const byName =
    typeof named === "string" &&
    named !== "" &&
    named !== self &&
    !isRuledOut(c, named)
      ? named
      : undefined;
  const whole =
    typeof byName === "string" &&
    byName !== "" &&
    isWholeNameOf(c, byName, people)
      ? byName
      : undefined;
  const handled = c.handles.flatMap((nameOrHandle) => {
    const ref = read(nameOrHandle, "contacts");
    return typeof ref === "string" && ref !== "" && ref !== self ? [ref] : [];
  });
  const born = people.flatMap((p) => {
    const ref = `person:${p.id}`;
    return ref !== self &&
      !isRuledOut(c, ref) &&
      isSameFirstNameAndBirthday(c, p)
      ? [ref]
      : [];
  });
  return {
    maybe:
      typeof byName === "string" &&
      byName !== "" &&
      namesTheSame(byName, people)
        ? byName
        : undefined,
    people: [
      ...new Set([
        ...(typeof whole === "string" && whole !== "" ? [whole] : []),
        ...handled,
        ...born,
      ]),
    ],
  };
}

/**
 * Whether a card that is not named, whole, as `ref` and shares no handle with them is still that person, going by one
 * of their names: only when truth/ gives them no phone or email to say otherwise. A card named as an alias ("Paul")
 * of someone whose numbers are known and differ is someone else.
 */
function namesTheSame(ref: string, people: DirectoryParty[]) {
  const person = people.find((p) => `person:${p.id}` === ref);
  return (
    !person ||
    phonesAndEmailsOf(person).every((h) => (contactKeyOf(h) ?? "") === "")
  );
}

/** Whether a card has the first name and the birthday of someone in truth/: proof enough, never one alone. The first word is taken before `nameKey`, which would split "Jean-Pierre". */
const isSameFirstNameAndBirthday = (c: ContactNow, p: DirectoryParty) => {
  const first = (name: string) => nameKey(firstNameOf(name));
  return (
    typeof c.birthday === "string" &&
    c.birthday !== "" &&
    typeof p.birthday === "string" &&
    p.birthday !== "" &&
    first(c.name) !== "" &&
    first(c.name) === first(p.name) &&
    isSameBirthday(c.birthday, p.birthday)
  );
};

/** Whether a card is named, whole, as someone in truth/: his own label for the card. */
const isWholeNameOf = (c: ContactNow, ref: string, people: DirectoryParty[]) =>
  people.some(
    (p) =>
      `person:${p.id}` === ref &&
      nameKey(c.name) !== "" &&
      nameKey(p.name) === nameKey(c.name)
  );

/**
 * Who a voice server's person id is: the id, else the name the voice server gave it (`readVoiceNames`: the directory knows the id of few
 * people), which the caller passes as `name`. The one rule.
 */
export const voicePersonOf = (
  resolve: (s: string) => string | null,
  id: string | null | undefined,
  name: string | null | undefined
) =>
  (typeof id === "string" && id !== "" ? resolve(id) : null) ??
  (typeof name === "string" && name !== "" ? resolve(name) : null);

/**
 * The handle or name a fact's author came from: the one it kept (`speakerFrom`), an unknown author's label, or for a
 * fact from before `speakerFrom`, its 1:1 chat's handle (`chatHandles`); none for the owner.
 */
export function authorFrom(o: Observation, chatOf: Map<string, string>) {
  if (typeof o.speakerFrom === "string" && o.speakerFrom !== "") {
    return o.speakerFrom;
  }
  if (o.speaker.startsWith(UNKNOWN)) {
    return o.speaker.slice(UNKNOWN.length);
  }
  return o.speaker === OWNER ? undefined : chatOf.get(o.unit);
}

/** Words of a text, as `namedIn` reads names out of it. */
const WORD = /[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu;

/**
 * The people and projects `texts` name: each run of one to three words that `resolve` knows (a name, alias or handle)
 * or that is a project's name. What a call involves beyond its people (`involvedOf`); a word that is also a name only
 * adds a directory entry to the call's input.
 */
export function namedIn(
  texts: string[],
  resolve: (nameOrHandle: string) => string | null,
  projects: { name: string; ref: string }[]
) {
  const projectNamed = new Map(projects.map((p) => [nameKey(p.name), p.ref]));
  const found = new Set<string>();
  for (const words of texts.map((t) => t.match(WORD) ?? [])) {
    for (const [i] of words.entries()) {
      for (let n = 1; n <= 3 && i + n <= words.length; n += 1) {
        const s = words.slice(i, i + n).join(" ");
        const ref =
          resolve(s) ?? (nameKey(s) ? projectNamed.get(nameKey(s)) : undefined);
        if (typeof ref === "string" && ref !== "") {
          found.add(ref);
        }
      }
    }
  }
  return found;
}

/** `text` with each whole-word `names` (any case) replaced by `name`. */
export function renamed(text: string, names: string[], name: string) {
  return names
    .filter(Boolean)
    .toSorted((a, b) => b.length - a.length)
    .reduce((t, n) => t.replace(wholeWordOf(n, "giu"), name), text);
}

/**
 * The handle of each 1:1 chat unit, by unit id (its source's `handleOf` its key): who wrote a fact that predates
 * `speakerFrom`, other than the owner. Groups, and sources whose keys hold no handle, have none.
 */
export function chatHandles(units: Unit[]) {
  return new Map(
    units.flatMap((u) => {
      const handle = sourceOf(u.source).handleOf?.(u.key);
      return typeof handle === "string" && handle !== ""
        ? [[u.id, handle] as const]
        : [];
    })
  );
}

/** An episode as the models see its people today: each mapped by `refOf` (an episode keeps the refs it was read with). */
export const episodeNow = <E extends { people: { ref: string }[] }>(
  m: E,
  refOf: (ref: string) => string
): E => ({ ...m, people: m.people.map((p) => ({ ...p, ref: refOf(p.ref) })) });

/** Everyone whose directory entry or Contacts card holds a phone or mail address, folded, each once. */
export const holdersIn =
  (
    parties: Pick<DirectoryParty, "handles" | "id">[],
    contacts: Pick<ContactNow, "handles" | "id">[],
    canon: (ref: string) => string
  ) =>
  (handle: string): string[] => {
    const key = contactKeyOf(handle);
    if (key === undefined) {
      return [];
    }
    const holders = [
      ...parties.map((p) => ({ handles: phonesAndEmailsOf(p), id: p.id })),
      ...contacts,
    ].filter((p) => p.handles.some((h) => contactKeyOf(h) === key));
    return [...new Set(holders.map((p) => canon(`person:${p.id}`)))];
  };

/**
 * Whose a Contacts card is, the one rule (details, pictures): its contact person as the folds place it when Life keeps
 * one (an ambiguous card stays its own until he says), else the one person all of its handles that name someone name;
 * no one when they name several.
 */
export const requestOwnerOf =
  ({
    canon,
    contacts,
    resolve,
  }: {
    canon: (ref: string) => string;
    contacts: { card: string; id: string }[];
    resolve: (nameOrHandle: string, from?: HandleFrom) => string | null;
  }) =>
  (card: { handles: string[]; id: string }) => {
    const kept = contacts.find((c) => c.card === card.id);
    if (kept) {
      return canon(`person:${kept.id}`);
    }
    const named = new Set(
      card.handles.flatMap((h) => resolve(h, "contacts") ?? [])
    );
    return named.size === 1 ? [...named][0] : undefined;
  };

/** Source-provided handle alias maps (`Descriptor.handleAliases`) for enabled sources; a store it cannot read is logged, and no alias resolves. */
export function lidPhonesNow() {
  const aliases = enabledSources().flatMap((s) =>
    s.handleAliases ? [s.handleAliases] : []
  );
  if (aliases.length === 0) {
    return new Map<string, string>();
  }
  try {
    const [onlyAlias] = aliases;
    if (aliases.length === 1 && onlyAlias) {
      return onlyAlias();
    }
    return new Map(aliases.flatMap((read) => [...read()]));
  } catch (e) {
    log("run.error", { ...errorOf(e), step: "people.lid-phones" });
    return new Map<string, string>();
  }
}

/** Who goes by this name (or id): the people in the directory and the ones Life inferred, by name or alias. */
export function namedLike<
  T extends { aliases: string[]; id: string; name: string },
>(name: string, people: T[]) {
  return people.filter(
    (p) =>
      p.id === name ||
      (nameKey(name) !== "" &&
        [p.name, ...p.aliases].some((n) => nameKey(n) === nameKey(name)))
  );
}

/** The letters to add, drop or change to turn `a` into `b`. */
export function editDistance(a: string, b: string) {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) {
      next[j] = Math.min(
        (row[j] ?? 0) + 1,
        (next[j - 1] ?? 0) + 1,
        (row[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
    row = next;
  }
  return row[b.length] ?? 0;
}

/**
 * Who a name no one goes by may mean: the people whose name or alias, or one of its words, is an edit or two from it
 * (one for a name of four letters or fewer), nearest first, five at most. A misheard or misspelled name, never a guess
 * picked for the caller.
 */
export function nearNames<
  T extends { aliases: string[]; id: string; name: string },
>(name: string, people: T[]) {
  const q = nameKey(name);
  const max = q.length <= 4 ? 1 : 2;
  const best = new Map<string, { d: number; p: T }>();
  for (const p of people) {
    for (const n of [p.name, ...p.aliases].map(nameKey)) {
      for (const w of new Set([n, ...n.split(" ")])) {
        const d = editDistance(q, w);
        if (d <= max && d < (best.get(p.id)?.d ?? max + 1)) {
          best.set(p.id, { d, p });
        }
      }
    }
  }
  return [...best.values()]
    .sort((a, b) => a.d - b.d || a.p.name.localeCompare(b.p.name))
    .slice(0, 5)
    .map(({ p }) => p);
}
