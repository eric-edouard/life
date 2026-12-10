import { appendJsonl } from "../../core/jsonl";
import { Verdict } from "../../records/verdict";
import { VERDICTS } from "../store/memory-paths";

/** Appends the episode step's verdicts on units, in one write. */
export const appendVerdicts = (list: Verdict[]) =>
  appendJsonl(VERDICTS, Verdict, list);
