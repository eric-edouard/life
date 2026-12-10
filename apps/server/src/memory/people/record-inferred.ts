import { appendJsonl } from "../../core/jsonl";
import { InferredPerson } from "../../records/inferred-person";
import { INFERRED } from "../store/memory-paths";

/** Appends who the episode step read the day's unknown people to be, in one write (the run holds the lock). */
export const recordInferred = (rows: InferredPerson[]) =>
  appendJsonl(INFERRED, InferredPerson, rows);
