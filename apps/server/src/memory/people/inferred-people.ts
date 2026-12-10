import { rowsOf } from "../../core/jsonl";
import { Closeness } from "../../records/closeness-line";
import { ContactPerson } from "../../records/contact-person";
import { InferredPerson } from "../../records/inferred-person";
import { Unresolved } from "../../records/unresolved";
import { latestBy } from "../store/appended-reads";
import {
  CLOSENESS,
  CONTACT_PEOPLE,
  INFERRED,
  UNRESOLVED,
} from "../store/memory-paths";

export const readUnresolved = () => rowsOf(UNRESOLVED, Unresolved);

export const readInferred = () => rowsOf(INFERRED, InferredPerson);

/** The lines of the people his Contacts name, as appended (`contactsNow` folds them). */
export const readContactLines = () => rowsOf(CONTACT_PEOPLE, ContactPerson);

/** Each person's latest closeness judgment (`closeness.jsonl`). */
export const readCloseness = () =>
  latestBy(rowsOf(CLOSENESS, Closeness), (c) => c.person);
