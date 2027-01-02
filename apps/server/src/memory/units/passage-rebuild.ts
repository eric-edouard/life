import { filesIn } from "../../core/files";
import { thrownErrorOf } from "../../core/thrown-error";
import { UNITS } from "../store/memory-paths";
import { dayNow, dayRanges } from "../time/zone-store";
import type { Window } from "../time/zone-time";
import { isDay, monthsOf } from "../time/zone-time";
import { readEvidence, readHistoricalZones } from "./historical-zones";
import { preparePassages } from "./passage-writer";
import type { Tables } from "./sources";
import { tables } from "./sources";

/** Explicit model-free passage rebuilding, one month per transaction; repeating completed months is safe. */
export async function rebuildPassages(
  requested: { from?: string; to?: string } = {},
  read: {
    sources: () => Partial<Tables["SEARCHED"]>;
    zones?: (window: Window) => { deferred: string[] };
  } = {
    sources: () => ({ ...tables().SEARCHED, ...tables().SEARCHED_MAIL }),
  }
) {
  // The evidence of the zones is the same for every month: read it once.
  let evidence: ReturnType<typeof readEvidence> | undefined;
  const zonesOf =
    read.zones ??
    ((window: Window) =>
      readHistoricalZones(window, () => {
        evidence ??= readEvidence();
        return evidence;
      }));
  const from = requested.from ?? (await filesIn(UNITS)).sort()[0]?.slice(0, 10);
  const to = requested.to ?? dayNow();
  if (typeof from !== "string" || from === "") {
    return { failed: 0, messages: 0, months: 0 };
  }
  if (!(isDay(from) && isDay(to) && from <= to && to <= dayNow())) {
    throw new Error(
      "passages needs an ordered --from/--to range ending no later than today"
    );
  }
  let months = 0;
  let messages = 0;
  for (const window of monthsOf({ from, to })) {
    const readers = read.sources();
    const ranges = dayRanges(window.from, window.to);
    try {
      const events = Object.values(readers).flatMap((sourceRead) =>
        ranges.flatMap(
          (range) =>
            sourceRead?.(new Date(range.from ?? 0), new Date(range.to)) ?? []
        )
      );
      const publish = preparePassages(events, window, [], readers);
      const zones = zonesOf(publish.window);
      publish(new Set(zones.deferred));
      messages += events.length;
      months += 1;
    } catch (error) {
      return {
        error: thrownErrorOf(error).message,
        failed: 1,
        messages,
        months,
        retry: window.from,
      };
    }
  }
  return { failed: 0, messages, months };
}
