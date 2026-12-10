import { isTimeZone } from "@life/server/src/core/time-zone";

// Days, months (spending) and clock times are the owner's: the zone the
// iPhone named in its latest heartbeat (`refreshOwnerTimeZone`), UTC until it has named one.
export const DEFAULT_TIME_ZONE = "UTC";
let ownerZone = DEFAULT_TIME_ZONE;
export const ownerTimeZone = () => ownerZone;
export const setOwnerTimeZone = (zone: string | null | undefined) => {
  ownerZone = zone && isTimeZone(zone) ? zone : DEFAULT_TIME_ZONE;
};

// The build server errors name (`storeServerError`): BUILD_SHA's commit, set at start (index.ts).
let build = "dev";
export const serverBuild = () => build;
export const setServerBuild = (sha: string | undefined) => {
  build = sha?.slice(0, 7) ?? "dev";
};

// The owner's local date ("2026-10-11") and hour at `at`.
export function ownerClock(at: Date) {
  const zone = ownerTimeZone();
  return {
    date: at.toLocaleDateString("en-CA", { timeZone: zone }),
    hour: Number(
      at.toLocaleString("en-GB", {
        hour: "2-digit",
        hourCycle: "h23",
        timeZone: zone,
      })
    ),
  };
}
