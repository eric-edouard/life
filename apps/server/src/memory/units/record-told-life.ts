import { clock } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { TOLD_LIFE, ToldLife } from "./told-life";

/** Appends what he told Life, stamped now. */
export function recordToldLife(said: string, asked?: string) {
  const line: ToldLife = {
    ...(typeof asked === "string" && asked !== "" ? { asked } : {}),
    at: clock().toISOString(),
    said,
    schemaVersion: 1,
  };
  appendJsonl(TOLD_LIFE, ToldLife, [line]);
  return line;
}
