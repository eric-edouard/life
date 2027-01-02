import { isTimeZone } from "@life/server/src/core/time-zone";

export const DEFAULT_TIME_ZONE = "UTC";

let ownerZone = DEFAULT_TIME_ZONE;

export const ownerTimeZone = () => ownerZone;

export const setOwnerTimeZone = (zone: string | null | undefined) => {
  ownerZone =
    zone !== null && zone !== undefined && zone !== "" && isTimeZone(zone)
      ? zone
      : DEFAULT_TIME_ZONE;
};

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
