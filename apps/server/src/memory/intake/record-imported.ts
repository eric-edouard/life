import { appendJsonl } from "../../core/jsonl";
import { Imported } from "../../records/imported";
import { IMPORTED } from "../store/memory-paths";

/** Appends one import call's judged records, in one write as the call ends (the run holds the lock): a stopped run resumes from them. */
export const recordImported = (rows: Imported[]) =>
  appendJsonl(IMPORTED, Imported, rows);
