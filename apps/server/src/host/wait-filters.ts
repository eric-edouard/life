import { type EventFilter, hasMessageKeys } from "../records/registered-agent";
import type { EventChannel } from "./event-channels";

// What a wait's filter may hold, checked once for every listener: the desk's `set_wait` and the connector's
// `events/poll` (`channel-events-poll.ts`).

/** Why filter `f`'s place cannot be matched, or null: one coordinate alone, a radius alone, or coordinates on channels whose events hold no point. */
function placeRefusalOf(
  f: EventFilter,
  named: string[],
  channels: EventChannel[]
) {
  if ((f.latitude === undefined) !== (f.longitude === undefined)) {
    return "`latitude` and `longitude` go together";
  }
  if (f.latitude === undefined) {
    return f.radius_m === undefined
      ? null
      : "`radius_m` needs `latitude` and `longitude`";
  }
  return channels.some((c) => named.includes(c.name) && c.hasPoint)
    ? null
    : `no channel named holds a place: coordinates need ${channels
        .filter((c) => c.hasPoint)
        .map((c) => `\`${c.name}\``)
        .join(" or ")}`;
}

/** Why a wait may not hold filter `f`, or null: a channel unknown, off or unreadable, or keys its channels cannot answer (a message's on event channels only, a quantity or a place none of them holds). */
export function filterRefusalOf(
  f: EventFilter,
  { known, on }: { known: string[]; on: string[] },
  channels: EventChannel[]
) {
  const named = f.channels ?? [];
  const unknown = named.find((n) => !known.includes(n));
  if (unknown) {
    return `${unknown} is not a channel; channels: ${known.join(", ")}`;
  }
  const off = named.find((n) => !on.includes(n));
  if (off) {
    return channels.find((c) => c.name === off)?.block() ?? `${off} is off`;
  }
  if (
    named.length > 0 &&
    named.every((n) => channels.some((c) => c.name === n)) &&
    hasMessageKeys(f)
  ) {
    return "`person`, `chat`, `from_me`, `account` and `is_group` are a message's: a filter on event channels only takes `text_matches`, `quantity` and a place";
  }
  const keys = placeRefusalOf(f, named, channels);
  if (keys) {
    return keys;
  }
  if (!f.quantity) {
    return f.above === undefined && f.below === undefined
      ? null
      : "`above` and `below` need a `quantity`";
  }
  if (!f.channels) {
    return "`quantity` needs `channels`";
  }
  const { quantity } = f;
  if (
    !channels.some(
      (c) => named.includes(c.name) && c.quantities.includes(quantity)
    )
  ) {
    return `no channel named holds ${quantity}`;
  }
  return null;
}
