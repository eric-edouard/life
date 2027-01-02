import { clock, iso } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { Zone } from "../../records/zone";
import { ZONES } from "../store/memory-paths";
import { cutAt, readZones, zoneAt, zoneNow } from "./zone-store";

/**
 * Records `tz`, where he is now (`readZoneHere`), when it is not the last one recorded: launchd's tick calls it, every
 * 30 minutes, holding the lock. What happened before it was noticed keeps its zone.
 */
export function noteZone(tz: string | undefined, now = clock()) {
  return Promise.try(() => {
    const was = zoneNow();
    if (
      typeof tz === "string" &&
      tz !== "" &&
      typeof was === "string" &&
      was !== "" &&
      tz !== was
    ) {
      const effective = zoneAt(now.toISOString());
      const from = cutAt(now, effective, tz).getTime();
      // Neutralize an older future cut in place. A past instant never gains a new zone.
      const pending = new Set(
        readZones()
          .filter((z) => z.from > now.getTime())
          .map((z) => z.from)
      );
      pending.delete(from);
      noteZones([
        ...[...pending].map((at) => ({
          from: iso(at),
          tz: at < from ? effective : tz,
        })),
        { from: iso(from), tz },
      ]);
    }
  });
}

/** The one writer of past and present zone runs; callers hold the memory lock. */
export function noteZones(
  runs: { from: string; source?: Zone["source"]; tz: string }[],
  path = ZONES
) {
  appendJsonl(
    path,
    Zone,
    runs.map((r) => ({ ...r, schemaVersion: 1 as const }))
  );
}
