import { daysBefore } from "../../core/clock";
import { collectHistorical } from "../../memory/historical-collection";
import { importFolder } from "../../memory/intake/imports";
import { reindex } from "../../memory/search/index-writer";
import { dayNow } from "../../memory/time/zone-store";
import { DAYS } from "../../memory/units/gather";
import { spendGuard } from "../health/spending";

/** Imports one memory export, collecting only its days older than the nightly window. Caller owns the memory lock. */
export const importData = async (
  dir: string,
  source: Parameters<typeof importFolder>[1],
  onLeft?: Parameters<typeof importFolder>[3]
) => {
  const result = await importFolder(
    dir,
    source,
    async (engine) => {
      await spendGuard(engine);
    },
    onLeft
  );
  if (result.failed > 0 || ("unjudged" in result && result.unjudged > 0)) {
    return result;
  }
  const cutoff = daysBefore(dayNow(), DAYS);
  if (result.units?.from && daysBefore(result.units.from, 1) <= cutoff) {
    const collection = await collectHistorical({
      from: daysBefore(result.units.from, 1),
      to: [daysBefore(result.units.to ?? cutoff, -1), cutoff].sort()[0],
    });
    return { ...result, collection, failed: collection.failed };
  }
  await reindex();
  return result;
};
