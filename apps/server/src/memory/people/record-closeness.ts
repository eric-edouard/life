import { appendJsonl } from "../../core/jsonl";
import { Closeness } from "../../records/closeness-line";
import { CLOSENESS } from "../store/memory-paths";

/** Appends one closeness call's levels, in one write as the call ends (the run holds the lock), so a stopped run resumes from them. */
export const recordCloseness = (rows: Closeness[]) =>
  appendJsonl(CLOSENESS, Closeness, rows);
