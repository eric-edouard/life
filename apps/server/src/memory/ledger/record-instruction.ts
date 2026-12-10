import type { z } from "zod";
import { clock } from "../../core/clock";
import { newId } from "../../core/hash";
import { appendJsonl } from "../../core/jsonl";
import {
  INSTRUCTIONS,
  InstructionRequest,
  OwnerInstruction,
} from "./instructions";

/** Appends his instruction `r`, stamped now; `until: "now"` stamps that same instant on Life's clock. */
export function recordInstruction(r: z.input<typeof InstructionRequest>) {
  const { until, ...parsed } = InstructionRequest.parse(r);
  const at = clock().toISOString();
  const line: OwnerInstruction = {
    ...parsed,
    at,
    id: newId("ins"),
    schemaVersion: 1,
    ...(until !== undefined && { until: until === "now" ? at : until }),
  };
  appendJsonl(INSTRUCTIONS, OwnerInstruction, [line]);
  return line;
}
