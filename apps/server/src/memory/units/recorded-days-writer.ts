import { clock } from "../../core/clock";
import { writeJson } from "../../core/files";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { voiceServerMissing } from "../../voice-server/voice-server-call";
import { readRecorded } from "../../voice-server/voice-server-recorded";
import { RECORDED_DAYS } from "../store/memory-paths";
import { dayStart, localDate } from "../time/zone-store";
import { prevMonthOf } from "./changed-periods";
import {
  RecordedDaysFile,
  readRecordedDays,
  recordedDaysOf,
} from "./read-recorded-days";

// The night's copy of the recorded days (`read-recorded-days.ts`). The voice server is the truth: the night asks it from
// the month before the last night's (late audio lands there), keeps the closed months before it as stored, and rewrites
// the file whole.

/**
 * Asks the voice server for the stretches from the open months on (the month before the stored `built` day's, or all it
 * holds without a file) and rewrites the file whole, the closed months' days kept. Without the voice server nothing is
 * written; when it does not answer, it is logged, `failed` says so and the last file stands.
 */
export async function writeRecordedDays(
  ask?: Parameters<typeof readRecorded>[2]
) {
  if ((voiceServerMissing() ?? "") !== "") {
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
      typeof open === "string" && open !== ""
        ? { from: dayStart(open).toISOString() }
        : {},
      ask
    );
    const days = [
      ...(typeof open === "string" && open !== ""
        ? (was?.days ?? []).filter((d) => d < open)
        : []),
      ...recordedDaysOf(stretches).filter(
        (d) => typeof open !== "string" || open === "" || d >= open
      ),
    ];
    writeJson(RECORDED_DAYS, RecordedDaysFile.parse({ built, days, since }));
    return { days: days.length, failed: 0 };
  } catch (e) {
    log("run.error", {
      ...errorOf(e),
      step: "memory.recorded-days",
    });
    return { days: 0, failed: 1 };
  }
}
