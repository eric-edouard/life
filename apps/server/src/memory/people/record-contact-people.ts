import { appendJsonl } from "../../core/jsonl";
import { ContactPerson } from "../../records/contact-person";
import { CONTACT_PEOPLE } from "../store/memory-paths";

/** Appends the night's new contact people, in one write (the run holds the lock). */
export const recordContactPeople = (lines: ContactPerson[]) =>
  appendJsonl(CONTACT_PEOPLE, ContactPerson, lines);
