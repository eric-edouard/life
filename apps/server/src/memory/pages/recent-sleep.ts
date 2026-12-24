import { clock, DAY } from "../../core/clock";
import type { SourceEvent } from "../../records/source";
import { deletionsNow } from "../corrections/corrections";
import {
  type Deletions,
  isCut,
  isGone,
  messageRefOf,
} from "../corrections/deletions";
import { isSourceHidden } from "../corrections/hidden-sources";
import { localTime } from "../time/zone-store";
import {
  deletedReadOf,
  enabledSources,
  hasReader,
  quietly,
} from "../units/sources";
import { dayUnitId } from "../units/unit-ids";

/** The last day's measured sleep, independent of when the narrative was rebuilt. A sample end is not a wake signal. */
export async function readRecentSleep(now = clock()) {
  const name = "apple-health";
  const source = enabledSources().find((s) => s.name === name);
  if (!source || !hasReader(source) || isSourceHidden(name)) {
    return "";
  }
  const since = now.getTime() - DAY;
  const rows = await quietly(
    name,
    () => deletedReadOf(name, source.read)(new Date(since - DAY), now),
    []
  );
  return recentSleepOf(rows, now, deletionsNow());
}

export function recentSleepOf(
  rows: SourceEvent[],
  now: Date,
  deleted: Deletions
) {
  const since = now.getTime() - DAY;
  const lines = rows.flatMap((e) => {
    if (
      e.source !== "apple-health" ||
      !e.id.endsWith("/sleep") ||
      typeof e.until !== "string" ||
      Date.parse(e.until) < since ||
      Date.parse(e.until) > now.getTime() ||
      [dayUnitId(e), e.id, messageRefOf(e.source, e.id)].some(
        (id) => isGone(id, deleted) || isCut(id, deleted)
      )
    ) {
      return [];
    }
    return [`${localTime(e.at)} to ${localTime(e.until)}: ${e.text}`];
  });
  return lines.length
    ? `Apple Health sleep records (local times, last 24 h, wake unconfirmed): ${lines.join("; ")}`
    : "";
}
