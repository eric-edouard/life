import type { EventFilter } from "../records/registered-agent";
import { hasMessageKeys } from "../records/registered-agent";
import type { EventChannel } from "./event-channels";

// What a wait's filter may hold, checked once for every listener: the agent service's `set_assignment_wake_conditions` and the connector's
// `events/poll` (`channel-events-poll.ts`).

/** Why filter `f`'s place syntax is invalid, or null: one coordinate alone or a radius alone. */
function placeSyntaxRefusalOf(f: EventFilter) {
  if ((f.latitude === undefined) !== (f.longitude === undefined)) {
    return "`latitude` and `longitude` go together";
  }
  if (f.latitude === undefined) {
    return f.radius_m === undefined
      ? null
      : "`radius_m` needs `latitude` and `longitude`";
  }
  return null;
}

/**
 * Why no single named event channel can answer all of `f`'s channel-specific keys together (`place`, `quantity`,
 * `person`), or null. Keeps single-key refusal messages crisp when only one key lacks a channel.
 */
function channelCapabilitiesRefusalOf(
  f: EventFilter,
  named: string[],
  channels: EventChannel[]
) {
  const hasPlace = f.latitude !== undefined;
  const quantity =
    f.quantity !== undefined && f.quantity !== "" ? f.quantity : null;
  if (!hasPlace && quantity === null) {
    return null;
  }
  const namedEvents = channels.filter((c) => named.includes(c.name));
  if (hasPlace && !namedEvents.some((c) => c.hasPoint)) {
    return `no channel named holds a place: coordinates need ${channels
      .filter((c) => c.hasPoint)
      .map((c) => `\`${c.name}\``)
      .join(" or ")}`;
  }
  if (
    quantity !== null &&
    !namedEvents.some((c) => c.quantities.includes(quantity))
  ) {
    return `no channel named holds ${quantity}`;
  }
  const hasPerson = f.person !== undefined && f.person !== "";
  if (
    namedEvents.some(
      (c) =>
        (!hasPlace || c.hasPoint) &&
        (quantity === null || c.quantities.includes(quantity)) &&
        (!hasPerson || c.hasPeople)
    )
  ) {
    return null;
  }
  const needed = [
    ...(hasPlace ? ["a place"] : []),
    ...(quantity !== null ? [quantity] : []),
    ...(hasPerson ? ["`person`"] : []),
  ];
  return `no single channel named holds all of ${needed.join(" and ")}`;
}

/** Why filter `f`'s window can match nothing, or null: it ends before it begins. Every listener checks it, the message poll too. */
export const windowRefusalOf = ({ after, before }: EventFilter) =>
  after !== undefined &&
  after !== "" &&
  before !== undefined &&
  before !== "" &&
  Date.parse(after) >= Date.parse(before)
    ? "`after` must come before `before`"
    : null;

/**
 * Why filter `f`'s keys don't fit the channels it names, or null: on event channels only, a key only a message answers (`hasMessageKeys`), or `person` on none that says who was on its events; a filter on a
 * busy channel (`isBusy`, the lifelog) that names no person, words or window.
 */
function eventKeysRefusalOf(
  f: EventFilter,
  named: string[],
  channels: EventChannel[]
) {
  const events = channels.filter((c) => named.includes(c.name));
  const busy = events.find((c) => c.isBusy);
  if (
    busy &&
    !(
      (f.person !== undefined && f.person !== "") ||
      (f.text_matches !== undefined && f.text_matches !== "") ||
      (f.meaning !== undefined && f.meaning !== "") ||
      (f.after !== undefined && f.after !== "") ||
      (f.before !== undefined && f.before !== "")
    )
  ) {
    return `a filter on \`${busy.name}\` is too wide alone: name \`person\`, \`text_matches\`, \`meaning\` or a window (\`after\`, \`before\`)`;
  }
  if (
    named.length === 0 ||
    !named.every((n) => events.some((c) => c.name === n))
  ) {
    return null;
  }
  if (hasMessageKeys(f)) {
    return "`chat`, `from_me`, `account` and `is_group` are a message's: a filter on event channels only takes `person` (where they say who was on them), `text_matches`, `quantity`, a place, and a window";
  }
  return f.person !== undefined &&
    f.person !== "" &&
    !events.some((c) => c.hasPeople)
    ? `\`person\` needs a channel that says who was on its events: ${channels
        .filter((c) => c.hasPeople)
        .map((c) => `\`${c.name}\``)
        .join(" or ")}`
    : null;
}

/** Why a filter carrying `meaning` uses keys a meaning wait cannot answer, or null. */
export function meaningFilterRefusalOf(f: EventFilter): string | null {
  if (f.meaning === undefined) {
    return null;
  }
  if (f.is_group !== undefined) {
    return "`meaning` cannot be combined with `is_group`; narrow by `chat` or `person`, or use `text_matches` instead";
  }
  if (f.account !== undefined) {
    return "`meaning` cannot be combined with `account`; narrow by `chat` or `person`, or use `text_matches` instead";
  }
  if (
    f.latitude !== undefined ||
    f.longitude !== undefined ||
    f.radius_m !== undefined
  ) {
    return "`meaning` cannot be combined with coordinates; use a separate place filter without `meaning`";
  }
  if (
    f.quantity !== undefined ||
    f.above !== undefined ||
    f.below !== undefined
  ) {
    return "`meaning` cannot be combined with `quantity`, `above` or `below`; use a separate payment filter without `meaning`";
  }
  const unsupported = f.channels?.find(
    (c) => c === "places" || c === "payments" || c === "owner_day"
  );
  return unsupported === undefined
    ? null
    : `\`meaning\` does not work with \`${unsupported}\`; use a separate \`${unsupported}\` filter without \`meaning\``;
}

/** Why a wait may not hold filter `f`, or null: a channel unknown, off or unreadable, or keys its channels cannot answer (`eventKeysRefusalOf`, a quantity or a place none of them holds). */
export function filterRefusalOf(
  f: EventFilter,
  { known, on }: { known: string[]; on: string[] },
  channels: EventChannel[]
) {
  const meaning = meaningFilterRefusalOf(f);
  if (meaning !== null) {
    return meaning;
  }
  const named = f.channels ?? [];
  const unknown = named.find((n) => !known.includes(n));
  if (unknown !== undefined) {
    return `${unknown} is not a channel; channels: ${known.join(", ")}`;
  }
  const off = named.find((n) => !on.includes(n));
  if (off !== undefined) {
    return channels.find((c) => c.name === off)?.block() ?? `${off} is off`;
  }
  const keys =
    windowRefusalOf(f) ??
    eventKeysRefusalOf(f, named, channels) ??
    placeSyntaxRefusalOf(f);
  if (keys !== null) {
    return keys;
  }
  if (
    (f.quantity === undefined || f.quantity === "") &&
    (f.above !== undefined || f.below !== undefined)
  ) {
    return "`above` and `below` need a `quantity`";
  }
  if (f.quantity !== undefined && f.quantity !== "" && !f.channels) {
    return "`quantity` needs `channels`";
  }
  return channelCapabilitiesRefusalOf(f, named, channels);
}
