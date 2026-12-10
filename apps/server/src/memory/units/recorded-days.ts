import { z } from "zod";
import { clock, daysBefore } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { isoDateTime } from "../../records/fields";
import { voiceServerMissing } from "../../sources/voice-server/voice-server-call";
import type { Recorded } from "../../sources/voice-server/voice-server-recorded";
import { readRecorded } from "../../sources/voice-server/voice-server-recorded";
import { RECORDED_DAYS } from "../store/memory-paths";
import { dayStart, localDate } from "../time/zone-store";
import { prevMonthOf } from "./changed-periods";

// The recorded days (docs/glossary.md): the local days the pendant recorded on, with or without speech, as the voice server
// says (`GET /recorded`), kept in Life's state (`RECORDED_DAYS`, never his data) so no read asks the voice server: coverage's
// evidence for a pendant day Life holds nothing of. The voice server is the truth: the night asks it from the month before
// the last night's (late audio lands there), keeps the closed months before it as stored, and rewrites the file whole.

const Stored = z
  .object({
    /** When the voice server was asked. */
    built: isoDateTime,
    days: z.array(z.string()),
    /** Since when the voice server can tell; null when it holds no recording. */
    since: isoDateTime.nullable(),
  })
  .strict();
export type RecordedDays = z.infer<typeof Stored>;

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

/**
 * Asks the voice server for the stretches from the open months on (the month before the stored `built` day's, or all it
 * holds without a file) and rewrites the file whole, the closed months' days kept. Without the voice server nothing is
 * written; when it does not answer, it is logged, `failed` says so and the last file stands.
 */
export async function writeRecordedDays(
  ask?: Parameters<typeof readRecorded>[2]
) {
  if (voiceServerMissing()) {
    return { days: 0, failed: 0 };
  }
  try {
    const built = clock().toISOString();
    const was = readRecordedDays();
    const open = was
      ? `${prevMonthOf(localDate(was.built).slice(0, 7))}-01`
      : undefined;
    const { since, stretches } = await readRecorded(
      built,
      open ? { from: dayStart(open).toISOString() } : {},
      ask
    );
    const days = [
      ...(open ? (was?.days ?? []).filter((d) => d < open) : []),
      ...recordedDaysOf(stretches).filter((d) => !open || d >= open),
    ];
    writeJson(RECORDED_DAYS, Stored.parse({ built, days, since }));
    return { days: days.length, failed: 0 };
  } catch (e) {
    log("run.error", {
      ...errorOf(e),
      step: "memory.recorded-days",
    });
    return { days: 0, failed: 1 };
  }
}

/** The recorded days, or null when the voice server was never asked (no file, or one in another shape). */
export const readRecordedDays = () =>
  Stored.safeParse(readJson(RECORDED_DAYS)).data ?? null;
