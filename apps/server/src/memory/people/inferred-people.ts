import { rowsOf } from "../../core/jsonl";
import { ContactPerson } from "../../records/contact-person";
import { InferredPerson } from "../../records/inferred-person";
import { Unresolved } from "../../records/unresolved";
import { CONTACT_PEOPLE, INFERRED, UNRESOLVED } from "../store/memory-paths";

export const readUnresolved = () => rowsOf(UNRESOLVED, Unresolved);

export const readInferred = () => rowsOf(INFERRED, InferredPerson);

/** The lines of the people his Contacts name, as appended (`contactsNow` folds them). */
export const readContactLines = () => rowsOf(CONTACT_PEOPLE, ContactPerson);
