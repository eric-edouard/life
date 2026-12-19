import { z } from "zod";

import { isoDateTime, MadeBy, PersonRef, slug } from "./fields";

/** Inferred people below this confidence are remembered but not linked to; the next day that sees them asks again. */
export const INFERRED_USE_AT = 0.5;

/** Inferred people at or above this confidence are taken as who Life says, never asked about (his decision of 20 Nov 2026). */
export const INFERRED_SURE_AT = 0.85;

/** Whether a guess is settled and never asked about: Life is sure of it, or it is an organization (his OK of 20 Nov 2026). */
export const isSettledGuess = (
  r: Pick<InferredPerson, "confidence" | "isOrganization">
) => r.confidence >= INFERRED_SURE_AT || r.isOrganization === true;

/** The people outside the directory (inferred, or named by his Contacts) not folded into another (`foldsOf`): one id per person. */
export const unfoldedOf = <P extends { id: string }>(
  people: P[],
  canon: (ref: string) => string
) => people.filter((p) => canon(`person:${p.id}`) === `person:${p.id}`);

export /** What a person outside the directory goes by: handles (a phone, an email, a network's id) or names, at least one. */
const NamesOrHandles = z.array(z.string().min(1)).min(1);

/** The id prefix of people Life inferred; truth ids never start with it, so the two never collide. */
export const INFERRED_PREFIX = "inf_";

/**
 * memory/people-inferred.jsonl: who Life thinks an unknown handle or name is, from the messages and observations
 * around it. Model-owned and append-only (the latest record for a name or handle wins); used automatically below truth/ and
 * the owner's corrections, and never written into truth/.
 */
export const InferredPerson = z
  .object({
    area: slug.nullable(),
    at: isoDateTime,
    confidence: z.number().min(0).max(1),
    /** Quotes from the messages the guess rests on, each in a unit: code checked every quote is in it. */
    evidence: z
      .array(z.object({ quote: z.string().min(1), unit: z.string() }).strict())
      .min(1),
    id: z.string().regex(/^inf_[a-z0-9-]+$/),
    /** A business, a bot or a notification sender (never asked about, `isSettledGuess`); absent on guesses made before v9, asked once more (`answeredBy`). */
    isOrganization: z.boolean().optional(),
    madeBy: MadeBy,
    /** A name when the messages give one, else a short description ("the plumber changing the shop sink"). */
    name: z.string().min(1),
    /** Handles (phone, WhatsApp id, a network's id) or names this person goes by. */
    namesAndHandles: NamesOrHandles,
    /**
     * The person it is, anyone on the call's map (truth/, his Contacts or an earlier guess), when the call judged it is
     * them (used as them from INFERRED_USE_AT, `foldsOf`); null when it judged no one there is.
     */
    person: PersonRef.nullable().optional(),
    project: slug.nullable(),
    relation: z.string().min(1),
    schemaVersion: z.literal(1),
  })
  .strict();

export type InferredPerson = z.infer<typeof InferredPerson>;

/** Someone outside the directory, as every listing of people needs them: a contact person, or one Life inferred. */
export interface PersonOutsideDirectory {
  /** A guess's confidence; a contact person has none. */
  confidence?: number;
  id: string;
  kind: "contact" | "inferred";
  name: string;
  namesAndHandles: string[];
  relation: string;
}

/** What Life says of someone it knows only from his Contacts: a card names them, nothing tells what they are to him. */
export const IN_CONTACTS = "in his Contacts";

/** Everyone outside the directory, folded or not (`unfoldedOf` for one id per person): the contact people, then the inferred. */
export const peopleOutsideDirectoryOf = (
  contacts: { handles: string[]; id: string; name: string }[],
  inferred: InferredPerson[]
): PersonOutsideDirectory[] => [
  ...contacts.map((c) => ({
    id: c.id,
    kind: "contact" as const,
    name: c.name,
    namesAndHandles: c.handles,
    relation: IN_CONTACTS,
  })),
  ...inferred.map((p) => ({
    confidence: p.confidence,
    id: p.id,
    kind: "inferred" as const,
    name: p.name,
    namesAndHandles: p.namesAndHandles,
    relation: p.relation,
  })),
];
