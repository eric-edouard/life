import { peopleOutsideDirectoryOf } from "../records/observation";
import { ME } from "../records/truth";
import { readAgentReports } from "./agent-source";
import { contactsNow } from "./contact-people";
import { readCorrections } from "./corrections";
import {
  readContactLines,
  readInferred,
  readUnresolved,
} from "./inferred-people";
import {
  type PictureIndex,
  partyOf,
  pictureChoicesOf,
  readPictureIndex,
} from "./party";
import { directoryPartiesOf, loadTruth } from "./read-truth";
import {
  guessTestOf,
  knownTestOf,
  latestInUseOf,
  organizationTestOf,
} from "./ref-kinds";
import { dayUnitId } from "./unit-ids";
import { nameKey } from "./unit-names";
import { type HandleFrom, UNKNOWN } from "./units";
import {
  decisionOwnerOf,
  foldsOf,
  lidPhonesNow,
  nameable,
  nearNames,
  who,
} from "./who";

/**
 * truth/, the people his Contacts name, Life's inferred people and the owner's corrections, read once, with the
 * resolver and the folds over them.
 */
export async function readPeople() {
  const [truth, inferred, corrections] = await Promise.all([
    loadTruth(),
    readInferred(),
    readCorrections(),
  ]);
  const contacts = contactsNow(readContactLines());
  const lidPhones = lidPhonesNow();
  const parties = directoryPartiesOf(truth);
  // The pictures, read once for every party and picture choice this read gives.
  let pictureIndex: PictureIndex | undefined;
  const readPicturesOnce = () => {
    pictureIndex ??= readPictureIndex();
    return pictureIndex;
  };
  const choicesOf = pictureChoicesOf(parties, readPicturesOnce);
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
  const isOrganizationNow = organizationTestOf(truth.organizations, latest, {
    canon,
    corrections,
  });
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
  return {
    /** The Contacts cards Life cannot place: their whole name and their handles say more than one person (`foldsOf`). */
    ambiguousCards,
    /** Who a name could be, as he knows them (`nearNames` over `nameable`): their refs as they read today. */
    candidatesFor: (name: string): string[] =>
      nearNames(
        name,
        nameable({ canon, outsideDirectory, truth }).filter((p) => p.id !== ME)
      ).map((p) => refOf(`person:${p.id}`)),
    canon,
    /** The people his Contacts name (`contact-people.ts`), for the folds. */
    contacts,
    corrections,
    inferred,
    /** Whether a person ref, as it reads today, is only a guess (`guessTestOf`). */
    isGuess: (ref: string) => isGuessNow(refOf(ref)),
    /** Whether a person ref, as it reads today, is someone he knows (`knownTestOf`). */
    isKnownToHim: (ref: string) => isKnownNow(refOf(ref)),
    /** Whether a person ref, as it reads today, is an organization (`organizationTestOf`): personal steps skip it. */
    isOrganization,
    /** An episode's person ref as a reader sees it: the readable name of who it is today, else the bare id. */
    nameOf,
    /** A readable name for each person (inferred ones too), project and area ref. */
    names,
    /** Everyone outside the directory (`peopleOutsideDirectoryOf`), folded or not: what every listing of people reads. */
    outsideDirectory,
    /** Whose a Contacts card is (`decisionOwnerOf`). */
    ownerOfCard: decisionOwnerOf({ canon, contacts, resolve }),
    /** A ref as every app is shown it (`partyOf`), over the pictures read once. */
    partyOf: partyOf(
      { isOrganization, nameOf, refOf, relationOf },
      parties,
      readPicturesOnce
    ),
    /** The pictures he can pick from for a ref as it reads today (`pictureChoicesOf`), from the index `partyOf` reads. */
    pictureChoicesOf: (ref: string) => choicesOf(refOf(ref)),
    /** What a name as written reads as now (`resolve`), with which source said so and whether the name is shared. */
    readingNow,
    /** Who an episode's person ref is as of today: a name since resolved, a person since folded into another. */
    refOf,
    /** What a person is to him, in one line (his directory's relation, his Contacts, or Life's guess); null when nothing says. */
    relationOf,
    resolve,
    truth,
  };
}

/**
 * The unresolved names that are people: `unresolved.jsonl` less the name that opens an agent's own report, which is that
 * agent (the unit's own agent, in an agent unit; the same name anywhere else stays). Reads disk; rewrites nothing, and
 * is not a test of whether a name is an agent's anywhere.
 */
export async function readUnresolvedPeople() {
  const agentOf = new Map(
    readAgentReports(new Date(0)).map((r) => [dayUnitId(r.event), r.agent])
  );
  return (await readUnresolved()).filter((u) => {
    const agent = agentOf.get(u.unit);
    return !agent || nameKey(agent) !== nameKey(u.nameAsWritten);
  });
}
