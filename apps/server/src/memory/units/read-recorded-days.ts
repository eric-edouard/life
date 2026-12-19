import { z } from "zod";

import { daysBefore } from "../../core/clock";
import { readJson } from "../../core/files";
import { isoDateTime } from "../../records/fields";
import type { Recorded } from "../../sources/voice-server/voice-server-recorded";
import { RECORDED_DAYS } from "../store/memory-paths";
import { localDate } from "../time/zone-store";

// The recorded days (docs/glossary.md): the local days the pendant recorded on, with or without speech, as the voice server
// says (`GET /recorded`), kept in Life's state (`RECORDED_DAYS`, never his data) so no read asks the voice server: coverage's
// evidence for a pendant day Life holds nothing of. The night writes them (`recorded-days-writer.ts`).

export const RecordedDaysFile = z
  .object({
    /** When the voice server was asked. */
    built: isoDateTime,
    days: z.array(z.string()),
    /** Since when the voice server can tell; null when it holds no recording. */
    since: isoDateTime.nullable(),
  })
  .strict();
export type RecordedDays = z.infer<typeof RecordedDaysFile>;

/** The local days the stretches touch, sorted: one over midnight gives both days. */
export function recordedDaysOf(stretches: Recorded["stretches"]) {
  const days = new Set<string>();
  for (const s of stretches) {
    const last = localDate(s.endAt);
    for (
      let day = localDate(s.startAt);
      day <= last;
      day = daysBefore(day, -1)
    ) {
      days.add(day);
    }
  }
  return [...days].sort();
}

/** The recorded days, or null when the voice server was never asked (no file, or one in another shape). */
export const readRecordedDays = () =>
  RecordedDaysFile.safeParse(readJson(RECORDED_DAYS)).data ?? null;
