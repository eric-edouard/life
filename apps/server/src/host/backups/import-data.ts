import { daysBefore } from "../../core/clock";
import { collectHistorical } from "../../memory/historical-collection";
import { importFolder } from "../../memory/intake/imports";
import { reindex } from "../../memory/search/index-writer";
import { dayNow } from "../../memory/time/zone-store";
import { DAYS } from "../../memory/units/gather";
import { spendGuard } from "../health/spending";

type Imported = Awaited<ReturnType<typeof importFolder>>;

/** The one range of days that holds every given one; none when no day is given. */
export function widestDaysOf(
  ...ranges: (
    | { from?: string | undefined; to?: string | undefined }
    | undefined
  )[]
) {
  const days = ranges
    .flatMap((r) => [r?.from, r?.to])
    .filter((d) => d !== undefined)
    .sort();
  const [from] = days;
  const to = days.at(-1);
  return from === undefined || to === undefined ? undefined : { from, to };
}

/**
 * Imports one memory export, collecting only its days older than the nightly window. Caller owns the memory lock.
 * Nothing is collected until `isRead` says its reading is over: every conversation judged, unless the caller settles for less.
 * `owed` is what earlier runs judged and never collected: collected with it.
 */
export const importData = async (
  dir: string,
  source: Parameters<typeof importFolder>[1],
  onLeft?: Parameters<typeof importFolder>[3],
  isRead: (result: Imported) => boolean = (result) =>
    result.failed === 0 && !("unjudged" in result && result.unjudged > 0),
  owed?: { from: string; to: string }
) => {
  const result = await importFolder(
    dir,
    source,
    async (engine) => {
      await spendGuard(engine);
    },
    onLeft
  );
  if (!isRead(result)) {
    return result;
  }
  const cutoff = daysBefore(dayNow(), DAYS);
  const days = widestDaysOf(result.units, owed);
  if (days && daysBefore(days.from, 1) <= cutoff) {
    const collection = await collectHistorical({
      from: daysBefore(days.from, 1),
      to: [daysBefore(days.to, -1), cutoff].sort()[0],
    });
    return { ...result, collection, failed: collection.failed };
  }
  await reindex();
  return result;
};
