import { z } from "zod";

import { digest } from "../core/digest";
import { Birthday, isoDateTime } from "./fields";
import { NamesOrHandles } from "./inferred-person";

/** The id prefix of the people his Contacts name (`ContactPerson`); truth ids never start with it either. */
export const CONTACT_PREFIX = "con_";

/**
 * memory/people-contacts.jsonl: a card of his Contacts whose handle appears in his messages, as Contacts name it. Written
 * by code (the night's `writeContactPeople`), append-only: a card's latest line gives its name, and its handles only
 * grow. Who it is does not rest on the card any more: a card he deletes keeps its person (his answer, 12 Nov 2026).
 * Used below truth/ and above Life's own guesses (`readingOf`): his Contacts are his word on who a number is.
 */
export const ContactPerson = z
  .object({
    at: isoDateTime,
    /** The card's birthday when Contacts held one; a line without it is a card whose birthday Life did not hold. */
    birthday: Birthday.optional(),
    /** The card's own id in Contacts; the person's id is derived from it (`contactIdOf`), never from a name. */
    card: z.string().min(1),
    /** The card's phones and emails, as written. */
    handles: NamesOrHandles,
    name: z.string().min(1),
    schemaVersion: z.literal(1),
  })
  .strict();

export type ContactPerson = z.infer<typeof ContactPerson>;

/** A contact person's id: the prefix and a digest of its card's id. */
export const contactIdOf = (card: string) =>
  `${CONTACT_PREFIX}${digest("sha1", card, 12)}`;
