import { appendJsonl } from "../../core/jsonl";
import { Published } from "../../records/publication";
import { PUBLICATIONS } from "../store/memory-paths";

/** Appends what a units write read (`coverage.ts`): the days and the sources, no content. */
export const recordPublication = (line: Published) =>
  appendJsonl(PUBLICATIONS, Published, [line]);
