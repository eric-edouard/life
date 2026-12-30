import { daysBefore } from "../../core/clock";
import type { InferredPerson } from "../../records/inferred-person";
import {
  peopleOutsideDirectoryOf,
  unfoldedOf,
} from "../../records/inferred-person";
import type { Observation } from "../../records/observation";
import type { DirectoryParty } from "../../records/people-file";
import { ME } from "../../records/people-file";
import type { Unresolved } from "../../records/unresolved";
import { deletionsNow, readCorrections } from "../corrections/corrections";
import { isDeleted, isGone } from "../corrections/deletions";
import type { PictureIndex } from "../identity/party";
import { partyOf, pictureChoicesOf, readPictureIndex } from "../identity/party";
import { directoryPartiesOf, loadTruth, OWNER } from "../identity/read-truth";
import { namesOne, relationWordOf } from "../identity/relation-words";
import type { Tie } from "../identity/ties";
import { holdsName, nameKey } from "../identity/unit-names";
import {
  guessTestOf,
  knownTestOf,
  latestInUseOf,
  organizationTestOf,
} from "../refs/ref-kinds";
import { readIndex } from "../store/read-index";
import { readAgentReports } from "../units/agent-source";
import { dayUnitId } from "../units/unit-ids";
import type { HandleFrom } from "../units/units";
import { PERSON, UNKNOWN } from "../units/units";
import type { ContactNow } from "./contact-people";
import { contactsNow } from "./contact-people";
import {
  readCloseness,
  readContactLines,
  readInferred,
  readUnresolved,
} from "./inferred-people";
import { readPeopleStamp } from "./people-stamp";
import type { People } from "./people-types";
import {
  authorFrom,
  foldsOf,
  holdersIn,
  lidPhonesNow,
  namedLike,
  nearNames,
  renamed,
  requestOwnerOf,
  voicePersonOf,
  who,
} from "./who";

/**
 * truth/, the people his Contacts name, Life's inferred people and the owner's corrections, read once, with the
 * resolver and the folds over them. Kept in-process until `readPeopleStamp()` moves.
 */
let keptPeople:
  | { promise: ReturnType<typeof readPeopleUncached>; stamp: string }
  | undefined;

async function readPeopleUncached() {
  const [truth, inferred, corrections] = await Promise.all([
    loadTruth(),
    readInferred(),
    readCorrections(),
  ]);
  const contacts = contactsNow(readContactLines());
  const lidPhones = lidPhonesNow();
  const parties = directoryPartiesOf(truth);
  const { ambiguousCards, canon, readingNow, resolve } = foldsOf(
    parties,
    inferred,
    corrections,
    contacts,
    lidPhones
  );
  const outsideDirectory = peopleOutsideDirectoryOf(contacts, inferred);
  const latest = latestInUseOf(inferred);
  const isGuessNow = guessTestOf(corrections, latest);
  const isKnownNow = knownTestOf(corrections);
  const isOrganizationNow = organizationTestOf(
    truth.organizations,
    latest,
    { canon, corrections },
    readCloseness
  );
  /** Who a ref is as of today: an unresolved one (`unknown:<as written>`) read again, from where it was read when known. */
  const refOf = (ref: string, from?: HandleFrom, inConversation?: string) =>
    ref.startsWith(UNKNOWN)
      ? (resolve(ref.slice(UNKNOWN.length), from, inConversation) ?? ref)
      : canon(ref);
  const names = new Map<string, string>([
    ...[...parties, ...outsideDirectory].map(
      (p) => [`person:${p.id}`, p.name] as const
    ),
    ...truth.projects.map((p) => [`project:${p.id}`, p.name] as const),
    ...truth.areas.map((a) => [`area:${a.id}`, a.name] as const),
  ]);
  /** What each person is to him, one line: truth/'s `relation`, a contact's card, an inferred person's relation. */
  const relations = new Map<string, string>([
    ...outsideDirectory.map((p) => [`person:${p.id}`, p.relation] as const),
    ...parties.flatMap((p) =>
      p.relation ? [[`person:${p.id}`, p.relation] as const] : []
    ),
  ]);
  /** Last: their role now at an organization of his directory ("Founder, Atelier Morel"), the first that names them. */
  const roles = new Map<string, string>();
  for (const o of truth.organizations) {
    for (const p of o.people) {
      if (p.until === undefined && !roles.has(`person:${p.id}`)) {
        roles.set(`person:${p.id}`, `${p.role}, ${o.name}`);
      }
    }
  }
  const relationOf = (ref: string) =>
    relations.get(refOf(ref)) ?? roles.get(refOf(ref)) ?? null;
  const isOrganization = (ref: string) => isOrganizationNow(refOf(ref));
  const nameOf = (ref: string) =>
    names.get(refOf(ref)) ?? who({ speaker: refOf(ref) });
  let candidatePool: ReturnType<typeof nameable> | undefined;
  const candidatesPool = (): ReturnType<typeof nameable> => {
    candidatePool ??= nameable({ canon, outsideDirectory, truth }).filter(
      (p) => p.id !== ME
    );
    return candidatePool;
  };
  const base = {
    /** The Contacts cards Life cannot place: their whole name and their handles say more than one person (`foldsOf`). */
    ambiguousCards,
    /** Who a name could be, as he knows them (`nearNames` over `nameable`): their refs as they read today. */
    candidatesFor: (name: string): string[] =>
      nearNames(name, candidatesPool()).map((p) => refOf(`person:${p.id}`)),
    canon,
    /** The people his Contacts name (`contact-people.ts`), for the folds. */
    contacts,
    corrections,
    inferred,
    /** Everyone whose directory entry or Contacts card holds a phone or mail address (`holdersIn`): `resolve` names one even when several share it. */
    holdersOf: holdersIn(parties, contacts, canon),
    /** Whether a person ref, as it reads today, is only a guess (`guessTestOf`). */
    isGuess: (ref: string) => isGuessNow(refOf(ref)),
    /** Whether a person ref, as it reads today, is someone he knows (`knownTestOf`). */
    isKnownToHim: (ref: string) => isKnownNow(refOf(ref)),
    /** Whether who wrote a message (`speakerOf`, as written in `from`) reads today as someone he knows: never a sender Life can't place. */
    isKnownWriter: (by: string, from?: HandleFrom): boolean => {
      const ref = refOf(by, from);
      return ref.startsWith("person:") && isKnownNow(ref);
    },
    /** Whether a person ref, as it reads today, is an organization (`organizationTestOf`): personal steps skip it. */
    isOrganization,
    /** An episode's person ref as a reader sees it: the readable name of who it is today, else the bare id. */
    nameOf,
    /** A readable name for each person (inferred ones too), project and area ref. */
    names,
    /** Everyone outside the directory (`peopleOutsideDirectoryOf`), folded or not: what every listing of people reads. */
    outsideDirectory,
    /** Whose a Contacts card is (`requestOwnerOf`). */
    ownerOfCard: requestOwnerOf({ canon, contacts, resolve }),
    /** What a name as written reads as now (`resolve`), with which source said so and whether the name is shared. */
    readingNow,
    /** Who an episode's person ref is as of today: a name since resolved, a person since folded into another. */
    refOf,
    /** What a person is to him, in one line (his directory's relation, his Contacts, or Life's guess); null when nothing says. */
    relationOf,
    resolve,
    truth,
  };
  return { base, parties };
}

const stampOfPeople = new WeakMap<object, string>();

/** The `readPeopleStamp()` observed when `people` was read; undefined for synthetic/unstamped objects. */
export const peopleStampOf = (people: People) => stampOfPeople.get(people);

const withPicturesOnce = (
  { base, parties }: Awaited<ReturnType<typeof readPeopleUncached>>,
  stamp: string
): People => {
  // The pictures, read once for every party and picture choice this read gives.
  let pictureIndex: PictureIndex | undefined;
  const readPicturesOnce = () => {
    pictureIndex ??= readPictureIndex();
    return pictureIndex;
  };
  const choicesOf = pictureChoicesOf(parties, readPicturesOnce);
  const people = {
    ...base,
    /** A ref as every app is shown it (`partyOf`), over the pictures read once. */
    partyOf: partyOf(base, parties, readPicturesOnce),
    /** The pictures he can pick from for a ref as it reads today (`pictureChoicesOf`), from the index `partyOf` reads. */
    pictureChoicesOf: (ref: string) => choicesOf(base.refOf(ref)),
  };
  stampOfPeople.set(people, stamp);
  return people;
};

export async function readPeople() {
  const stamp = readPeopleStamp();
  let entry = keptPeople;
  if (entry?.stamp !== stamp) {
    const promise = readPeopleUncached();
    entry = { promise, stamp };
    keptPeople = entry;
    promise.catch(() => {
      if (keptPeople === entry) {
        keptPeople = undefined;
      }
    });
  }
  return withPicturesOnce(await entry.promise, stamp);
}

/** The night reads people before it writes episodes. Stamp each input just before its own read. */
export const readPeopleWithStamp = async (): Promise<
  People & { peopleStamp: string }
> => {
  const peopleStamp: string = readPeopleStamp();
  return { ...(await readPeople()), peopleStamp };
};

/**
 * The unresolved names that are people: `unresolved.jsonl` less the name that opens an agent's own report, which is that
 * agent (the unit's own agent, in an agent unit; the same name anywhere else stays). Reads disk; rewrites nothing, and
 * is not a test of whether a name is an agent's anywhere.
 */
export async function readUnresolvedPeople() {
  const raw = await readUnresolved();
  const d = deletionsNow();
  const hasDeletions =
    d.refs.size > 0 || d.cuts.size > 0 || d.oldHashes.size > 0;
  let unresolved = raw;
  if (hasDeletions) {
    const surviving = raw.filter(
      (u) =>
        !isGone(u.unit, d) &&
        (u.observation === undefined || !isGone(u.observation, d))
    );
    const obsIds = [
      ...new Set(
        surviving.flatMap((u) =>
          u.observation !== undefined && u.observation !== ""
            ? [u.observation]
            : []
        )
      ),
    ];
    const unitIds = [...new Set(surviving.map((u) => u.unit))];
    const goneFromIndex = readIndex((db) => {
      const goneObs = new Set<string>();
      if (obsIds.length > 0) {
        const obsRows = db
          .query<
            {
              channel: string;
              id: string;
              made_hash: string;
              source_ref: string;
              unit: string;
            },
            [string]
          >(
            `select id, unit, channel, source_ref, made_hash from observation_lines
             where id in (select value from json_each(?))`
          )
          .all(JSON.stringify(obsIds));
        for (const r of obsRows) {
          if (
            isDeleted(
              {
                channel: r.channel,
                id: r.id,
                ref: r.source_ref,
                unit: r.unit,
                unitHash: r.made_hash,
              },
              d
            )
          ) {
            goneObs.add(r.id);
          }
        }
      }
      const oldUnits = new Set<string>();
      if (d.oldHashes.size > 0 && unitIds.length > 0) {
        const hashList = JSON.stringify([...d.oldHashes]);
        const unitList = JSON.stringify(unitIds);
        for (const r of db
          .query<{ id: string }, [string, string]>(
            `select id from unit_lines
             where id in (select value from json_each(?))
               and json_extract(raw_json, '$.hash') in (select value from json_each(?))`
          )
          .all(unitList, hashList)) {
          oldUnits.add(r.id);
        }
        for (const r of db
          .query<{ unit: string }, [string, string]>(
            `select distinct unit from extracted_lines
             where unit in (select value from json_each(?))
               and unit_hash in (select value from json_each(?))`
          )
          .all(unitList, hashList)) {
          oldUnits.add(r.unit);
        }
      }
      return { goneObs, oldUnits };
    });
    unresolved = surviving.filter((u) => {
      if (!goneFromIndex) {
        return true;
      }
      if (u.observation !== undefined) {
        return !goneFromIndex.goneObs.has(u.observation);
      }
      return !goneFromIndex.oldUnits.has(u.unit);
    });
  }
  // An agent unit's day is its report's: reports from the day before the oldest unresolved unit on (zones apart) cover them all.
  const [oldest] = unresolved.map((u) => u.date).sort();
  const agentOf = new Map(
    oldest
      ? readAgentReports(new Date(daysBefore(oldest, 1))).map((r) => [
          dayUnitId(r.event),
          r.agent,
        ])
      : []
  );
  return unresolved.filter((u) => {
    const agent = agentOf.get(u.unit);
    return !agent || nameKey(agent) !== nameKey(u.nameAsWritten);
  });
}

/**
 * What each observation is about today: the subjects it was filed with, plus the names Life could not map when it was
 * read and can now, folded (`canon` and `resolve`, `readPeople`'s); `unmapped` when it still names someone Life cannot map.
 * The pages and the search index both go by this.
 */
export function aboutNow(
  observations: Observation[],
  unresolved: Unresolved[],
  people: DirectoryParty[],
  inferred: InferredPerson[],
  contacts: ContactNow[],
  { canon, resolve }: Pick<People, "canon" | "resolve">,
  chatOf = new Map<string, string>()
) {
  const found = unresolved.flatMap((u) =>
    u.observation
      ? [{ observation: u.observation, ref: resolve(u.nameAsWritten) }]
      : []
  );
  const named = Map.groupBy(found, (n) => n.observation);
  const namesOf = new Map<string, string[]>([
    ...peopleOutsideDirectoryOf(contacts, inferred).map(
      (p): [string, string[]] => [`person:${p.id}`, [p.name]]
    ),
    ...people.map((p): [string, string[]] => [
      `person:${p.id}`,
      [p.name, ...p.aliases],
    ]),
  ]);
  // Who wrote each fact, then and now: resolved today from where they came from. The one place an author is decided.
  const authors = observations.map((o) => {
    const was = canon(o.speaker);
    const unknown = was.startsWith(UNKNOWN);
    const from = authorFrom(o, chatOf);
    // A voice keeps the voice server's id, which the directory may not know: then, for an unknown one, the name the voice server gave it.
    const now =
      voicePersonOf(
        (x) => resolve(x, o.source.channel),
        from,
        unknown ? was.slice(UNKNOWN.length) : null
      ) || was;
    return { now, unit: o.unit, unknown, was };
  });
  // A person an author was filed as is someone else in every fact of the unit, whoever wrote it, when every author
  // filed as them now is that one person: never the owner, nor someone who still writes in the unit as themself.
  const moves = new Map<string, Map<string, string>>();
  for (const [key, group] of Map.groupBy(
    authors.filter((a) => !a.unknown && a.was !== OWNER),
    (a) => `${a.unit}|${a.was}`
  )) {
    const now = new Set(group.map((a) => a.now));
    const [first] = group;
    if (first && now.size === 1 && !now.has(first.was)) {
      const unit = key.slice(0, key.indexOf("|"));
      moves.set(unit, (moves.get(unit) ?? new Map()).set(first.was, first.now));
    }
  }
  return observations.map((o, k) => {
    const a = authors[k] as (typeof authors)[number];
    const moved = moves.get(o.unit) ?? new Map<string, string>();
    const resolvedNow = a.unknown && a.now !== a.was;
    const subjects = [
      ...new Set([
        ...o.subjects.map(canon).map((e) => moved.get(e) ?? e),
        ...(named.get(o.id) ?? []).flatMap((n) => (n.ref ? [n.ref] : [])),
        ...(resolvedNow ? [a.now] : []),
      ]),
    ].sort();
    return {
      ...o,
      // Who it is about changed since it was written (a move, a fold, a name resolved since): a page it lands on
      // has not read it (`pages.ts` offers it once).
      refiled: subjects.join(",") !== o.subjects.toSorted().join(","),
      speaker: a.now,
      // A chat title named an unknown author; once they resolve, their name is the directory's.
      speakerName: resolvedNow ? undefined : o.speakerName,
      subjects,
      // ponytail: a sentence written before tokens names people; a move swaps their names in it as it is read (never
      // stored). Tokenized sentences (extract v6) will make this a no-op for new facts.
      text: [...moved].reduce(
        (t, [was, now]) =>
          renamed(t, namesOf.get(was) ?? [], namesOf.get(now)?.[0] ?? now),
        o.text
      ),
      unmapped: !!named.get(o.id)?.some((n) => !n.ref),
    };
  });
}

/** An observation as readers get it (`aboutNow`). */
export type Shown = ReturnType<typeof aboutNow>[number];

export type { People } from "./people-types";

/**
 * The refusal for a name no one goes by, in one line, with who it could be (`candidatesFor`) by whole name and id:
 * either resolves, a part of a name never does; an address, where to find its mail.
 */
export const nameRefusalOf = (
  name: string,
  people: Pick<People, "candidatesFor" | "nameOf">
) => {
  const near = people
    .candidatesFor(name)
    .map((ref) => `${people.nameOf(ref)} (${ref.replace(PERSON, "")})`);
  const mail = name.includes("@") ? "; for mail, `search` it" : "";
  return `No one goes by ${name}${near.length > 0 ? `; near it: ${near.join(", ")}` : ""}${mail}`;
};

/**
 * Everyone a name can mean: the people in his directory, and those his Contacts name or Life inferred (not folded into
 * another), going by their names and handles too.
 */
export function nameable({
  outsideDirectory,
  canon,
  truth,
}: Pick<People, "outsideDirectory" | "canon" | "truth">) {
  return [
    ...directoryPartiesOf(truth),
    ...new Map(
      unfoldedOf(outsideDirectory, canon).map((p) => [
        p.id,
        { ...p, aliases: p.namesAndHandles },
      ])
    ).values(),
  ];
}

/**
 * Who a name means: who it resolves to (handles, his corrections, names), else the first person going by it; a name
 * nothing resolves means no one (never a part of a name). `same`: everyone going by it, the one meant first (listed
 * even when it goes by another name, a handle or one he said is them).
 */
export function meant(
  name: string,
  people: Pick<People, "outsideDirectory" | "canon" | "resolve" | "truth">
) {
  const all = nameable(people);
  // A person ref (`person:<id>`, as stored watches and filters write it) is that person, folded: never read as a name.
  if (PERSON.test(name)) {
    const id = people.canon(name).replace(PERSON, "");
    const one = all.find((p) => p.id === id);
    return { all, known: one?.id, same: one ? [one] : [] };
  }
  const resolved = people.resolve(name)?.replace(PERSON, "");
  const one = all.find((p) => p.id === resolved);
  const same = namedLike(name, all).filter((p) => p.id !== resolved);
  return {
    all,
    known: resolved ?? same[0]?.id,
    same: one ? [one, ...same] : same,
  };
}

/** `meant`'s answer, but a part read by id (`byId`) takes the person with exactly that id before any name or alias. */
export function personFor(
  name: string,
  meaning: ReturnType<typeof meant>,
  byId?: boolean
) {
  const exact = byId ? meaning.all.find((p) => p.id === name) : undefined;
  return exact ? { ...meaning, known: exact.id, same: [] } : meaning;
}

/**
 * Who a mention means, with the proof: `name`, the person its whole `who` resolves to (`people.resolve`, so a fold or a
 * name given since moves it); else `relation_word`, when its `who` is a relation's word ("my father") and exactly one
 * of its speaker's `ties` is that relation and the word names one person by its nature (`one`, `memory/identity/relation-words.ts`; "my brother" or "my friend" never) (two fathers, or none, mean no one). Either way its words must be on its
 * line; else no one. "Paul's sister" is not "Paul": a part of a name never counts.
 */
export function placementOf(
  mention: { by: string; line: string; who: string },
  people: Pick<People, "resolve">,
  ties: Tie[]
) {
  if (!holdsName(mention.line, [mention.who])) {
    return null;
  }
  const ref = people.resolve(mention.who);
  if (ref) {
    return { proof: "name" as const, ref };
  }
  const word = relationWordOf(mention.who);
  const speaker = mention.by === OWNER ? OWNER : people.resolve(mention.by);
  if (!(word && namesOne(word))) {
    return null;
  }
  const of = new Set(
    ties.filter((t) => t.by === speaker && t.word === word).map((t) => t.of)
  );
  const [only] = of;
  return of.size === 1 && only
    ? { proof: "relation_word" as const, ref: only }
    : null;
}

export { readMentions } from "./mentions";
export { readPlacesVisited } from "./places";
export { samePersonPairOf } from "./same-person";
export { voicePersonOf } from "./who";

export {
  EXCHANGE_BATCH_CHARS,
  EXCHANGE_ENDS_AFTER,
  batchLines,
  charsOf,
  exchangesOf,
} from "./exchanges";

export type { NetworkIdentity } from "./network-identity";
export { withNetworkIdentities, withNetworkIdentity } from "./network-identity";
export { readPeopleStamp } from "./people-stamp";
export type { StoredWriting, WakingSender } from "./read-waking-sender";
export { withWakingSenders } from "./read-waking-sender";
