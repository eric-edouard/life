import type { EventFilter } from "../records/registered-agent";
import { type EventChannel, isWatchable } from "./event-channels";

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

/** Why filter `f`'s `watch` cannot be read, or null: a watched channel without one, one beside any other channel (it could never match there), or one that is no address or absolute path. */
function watchRefusalOf(
  f: EventFilter,
  named: string[],
  channels: EventChannel[]
) {
  const watched = channels.filter((c) => c.isWatched).map((c) => c.name);
  const isOnWatched = named.some((n) => watched.includes(n));
  if (f.watch === undefined) {
    return isOnWatched ? "`pages` needs `watch`: the page or file" : null;
  }
  if (!isOnWatched || named.some((n) => !watched.includes(n))) {
    return `\`watch\` needs \`channels\` naming only ${watched.map((n) => `\`${n}\``).join(" or ")}`;
  }
  return isWatchable(f.watch)
    ? null
    : "`watch` is an http(s) address or a file's absolute path";
}

/** Whether `f` holds a key only a message answers. */
const hasMessageKeys = (f: EventFilter) =>
  Boolean(f.person || f.chat || f.from_me);

/** Why a wait may not hold filter `f`, or null: a channel unknown, off or unreadable, or keys its channels cannot answer (a message's on event channels only, a quantity or a place none of them holds, a `watch` beside any channel but a watched one, or missing on one). */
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
    return "`person`, `chat` and `from_me` are a message's: a filter on event channels only takes `text_matches`, `quantity`, a place and `watch`";
  }
  const keys =
    watchRefusalOf(f, named, channels) ?? placeRefusalOf(f, named, channels);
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
