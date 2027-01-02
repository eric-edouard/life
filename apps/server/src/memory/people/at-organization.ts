import { digest } from "../../core/hash";
import type { Contact } from "../../sources/shared/normalize";
import type { Truth } from "../identity/read-truth";
import { detailRefOf, readCards } from "./details";
import type { People } from "./read-people";

// The likely links of someone in his directory to an organization of his directory that his directory does not hold
// (life#874): their Contacts card names its company, with a job title, the role his Yes writes. Asked as one card ("Is X
// at <organization> as <role>?"), never decided by Life; worked out when the open requests are read and again at his answer,
// never stored.

const REF = /^at:(person:[^~]+)~(person:[^~]+)~/;
/** A card's ref, bound to both and to the role it shows (a digest), so a tap answers only the pair and role he saw. */
export const atOrganizationRefOf = (
  p: Pick<AtOrganization, "organization" | "person" | "role">
) => `at:${p.organization}~${p.person}~${digest("sha1", p.role, 8)}`;
/** The organization and the person a card's ref names; none for another ref. */
export const atOrganizationPairOf = (ref: string) => {
  const [, organization = "", person = ""] = REF.exec(ref) ?? [];
  return { organization, person };
};

export interface AtOrganization {
  /** Why Life asks: the Contacts card's work line, as written. */
  evidence: string;
  organization: string;
  person: string;
  /** Their role as their Contacts card gives it: its job title and department. */
  role: string;
}

/** A Contacts card's work line less its company ("Designer, Acme" → "Designer"); null when it holds only the company. */
const roleOf = ({ company, work }: Contact) =>
  typeof company === "string" &&
  company !== "" &&
  work?.endsWith(`, ${company}`) === true
    ? work.slice(0, -(company.length + 2))
    : null;

/**
 * Each person of his directory and organization of his directory not linked in it (current or past) where one of their
 * Contacts cards (`assignmentRequestsOf`) names it as its company (`detailRefOf`, the one rule) with a role. A pair his No refused
 * (`not-at-organization`) is never asked again. ponytail: no role, no card (`OrganizationPerson.role` is required, the
 * phone's too); an address at one of its `domains` asks nothing until a link may lack a role.
 */
export function atOrganizationPairsOf(
  people: Pick<
    People,
    "canon" | "corrections" | "isOrganization" | "resolve"
  > & { truth: Pick<Truth, "organizations" | "people"> },
  cardsOf: (ref: string) => Contact[]
): AtOrganization[] {
  const { canon, truth } = people;
  const companyOf = detailRefOf(people);
  const asked = new Set([
    ...people.corrections.flatMap((c) =>
      c.kind === "not-at-organization"
        ? [`${canon(c.organization)}|${canon(c.person)}`]
        : []
    ),
    ...truth.organizations.flatMap((o) =>
      o.people.map((m) => `person:${o.id}|person:${m.id}`)
    ),
  ]);
  const pairs = new Map<string, AtOrganization>();
  for (const { id } of truth.people) {
    const person = `person:${id}`;
    for (const card of cardsOf(person)) {
      const organization =
        typeof card.company === "string" && card.company !== ""
          ? companyOf("work", card.company)
          : undefined;
      const role = roleOf(card);
      const key = `${organization}|${person}`;
      if (
        typeof organization === "string" &&
        organization !== "" &&
        typeof role === "string" &&
        role !== "" &&
        !asked.has(key) &&
        !pairs.has(key)
      ) {
        pairs.set(key, {
          evidence: `Their Contacts card says “${card.work}”.`,
          organization,
          person,
          role,
        });
      }
    }
  }
  return [...pairs.values()];
}

/** The pairs as his directory and his Contacts hold them now: what the open requests show and what his answer is checked against. */
export const readAtOrganizationPairs = (
  people: Parameters<typeof atOrganizationPairsOf>[0] &
    Pick<People, "ownerOfCard">
) => atOrganizationPairsOf(people, readCards(people));

/** Each pair as its card asks it: the question with the role his Yes writes, the evidence as its context, the organization as who it may be. */
export const atOrganizationAsksOf = (
  people: Pick<People, "nameOf" | "partyOf">,
  pairs: readonly AtOrganization[]
) =>
  pairs.map((p) => ({
    about: [],
    context: p.evidence,
    likelyPeople: [people.partyOf(p.organization)],
    /** The kept lines about the person: the card is asked only while they matter. */
    linesOf: <L>(byRef: ReadonlyMap<string, L[]>) => byRef.get(p.person) ?? [],
    question: `Is ${people.nameOf(p.person)} at ${people.nameOf(p.organization)} as ${p.role}?`,
    ref: atOrganizationRefOf(p),
    refs: [p.person],
  }));
