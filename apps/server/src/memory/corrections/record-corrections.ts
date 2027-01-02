import { clock } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import type { Correction } from "../../records/correction";
import { WritableCorrection } from "../../records/correction";
import { CORRECTIONS } from "../store/memory-paths";

/** Appends corrections already stamped, in one write (a page run's edits of his); throws on one that cannot be written. */
export const recordCorrections = (list: Correction[], file = CORRECTIONS) =>
  appendJsonl(file, WritableCorrection, list);

/** Stamps and checks what the owner said (the CLI's `correct` and the connector's) and appends it; throws when invalid. */
export function recordCorrection(said: unknown) {
  return Promise.try(() => {
    const fields =
      typeof said === "object" && said !== null && !Array.isArray(said)
        ? Object.fromEntries<unknown>(Object.entries(said))
        : {};
    const correction = WritableCorrection.parse({
      ...fields,
      at: clock().toISOString(),
      schemaVersion: 1,
    });
    recordCorrections([correction]);
    return correction;
  });
}
