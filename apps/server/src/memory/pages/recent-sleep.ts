import { clock, DAY } from "../../core/clock";
import type { SourceEvent } from "../../records/source";
import { deletionsNow } from "../corrections/corrections";
import type { Deletions } from "../corrections/deletions";
import { isCut, isGone, messageRefOf } from "../corrections/deletions";
import { isSourceHidden } from "../corrections/hidden-sources";
import { localTime } from "../time/zone-store";
import {
  deletedReadOf,
  enabledSources,
  hasReader,
  quietly,
  sourceOf,
} from "../units/sources";
import { dayUnitId } from "../units/unit-ids";

/** The last day's measured sleep, independent of when the narrative was rebuilt. A sample end is not a wake signal. */
export async function readRecentSleep(now = clock()) {
  const sources = enabledSources()
    .filter(hasReader)
    .filter((s) => s.kind === "physical" && !isSourceHidden(s.name));
  if (sources.length === 0) {
    return "";
  }
  const since = now.getTime() - DAY;
  const rows = (
    await Promise.all(
      sources.map((source) =>
        quietly(
          source.name,
          () =>
            deletedReadOf(source.name, source.read)(new Date(since - DAY), now),
          []
        )
      )
    )
  ).flat();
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
      sourceOf(e.source).kind !== "physical" ||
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
