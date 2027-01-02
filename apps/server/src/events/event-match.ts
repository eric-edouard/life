import { DEFAULT_RADIUS_M, distanceM } from "../core/distance";
import type { People } from "../memory/people/read-people";
import { meant, nameRefusalOf } from "../memory/people/read-people";
import { ownMailAccountsNow } from "../memory/units/sources";
import type { EventFilter } from "../records/registered-agent";
import { accountOf, accountsLineOf } from "../sources/shared/normalize";

// What a wait's filter matches: one shape for every event (`Matchable`) and one matcher (`matcherOf`), shared by the
// connector's polls, the agent service's waits, the matter waits and the cards' done-seen look.

/**
 * An event as a filter sees it: a message, a call or a channel's event, each adapted where it is read. Its rules,
 * written once (`matcherOf`): omitted `from_me` matches both his own and others' (and events with no `fromMe`, like
 * calls or payments); explicit `from_me: false` passes no `fromMe` and `from_me: true` does not; a `chat`, `account`, `isGroup`, `people`, `text`, quantity or `point` an event cannot answer matches nothing (a call has no text, a
 * payment no chat, people or point, a chat no account, mail and the bridged networks no `isGroup`). An event channel's event is matched only by a filter whose `channels` names it. The text is only
 * tested: an event never carries it.
 */
export interface Matchable {
  /** A mail's: the address of his account it reached (`SourceEvent.account`). */
  account?: string;
  /** When it happened, or began: a filter's `after`/`before` window tests it (with `until`); none matches no window. */
  at?: string;
  channel: string;
  chat?: string;
  fromMe?: boolean;
  /** A chat's, when its source tells by its id (`Descriptor.group`): whether it is a group. */
  isGroup?: boolean;
  /** An event channel's: matched only by a filter whose `channels` names it. */
  isNamedOnly?: boolean;
  people?: string[];
  /** Where it happened: a filter's coordinates match it within their radius. */
  point?: { latitude: number; longitude: number };
  quantities?: Record<string, number>;
  text?: string;
  /** When it ended, for an event with a span (a call, a conversation). */
  until?: string;
}

const hasText = (s: string | null | undefined): s is string =>
  typeof s === "string" && s !== "";

/** Who `filter.person` means, as a person id: none when it names no one (or no people are given). */
const wantedOf = (filter: EventFilter, people?: People) =>
  hasText(filter.person) && people
    ? meant(filter.person, people).known
    : undefined;

/** Why a filter can match nothing: it names someone Life doesn't know, or an address that is no account of his (his listed); null when it can. */
export function unknownInFilterOf(
  filter: EventFilter,
  people: People,
  accounts = ownMailAccountsNow
) {
  if (hasText(filter.person) && !hasText(wantedOf(filter, people))) {
    return nameRefusalOf(filter.person, people);
  }
  if (filter.account === undefined) {
    return null;
  }
  const his = accounts();
  return hasText(accountOf(filter.account, his))
    ? null
    : `${filter.account} is no account of his; his accounts: ${accountsLineOf(his)}`;
}

/**
 * Whether an event is one `filter` wants, decided here only (the connector's polls and the agent service's agent waits), by the
 * rules of `Matchable`: by app or channel, chat, his account it reached, group or 1:1, his own or others', who (a message's writer, or who was on a call,
 * whoever placed it), a pattern on its text, a quantity's range, a window (`after`/`before`), and a place: the event's own point within `radius_m`
 * weighs each fix's accuracy). Null when its person is no one Life knows, or its account no account of his (`unknownInFilterOf`).
 */
export function matcherOf(
  filter: EventFilter,
  people?: People,
  accounts = ownMailAccountsNow
) {
  const wanted = wantedOf(filter, people);
  const account =
    filter.account === undefined
      ? undefined
      : accountOf(filter.account, accounts());
  if (
    (hasText(filter.person) && !hasText(wanted)) ||
    (filter.account !== undefined && !hasText(account))
  ) {
    return null;
  }
  // A meaning filter is matched by the attention observer alone, never by exact polls.
  if (filter.meaning !== undefined) {
    return () => false;
  }
  const text = hasText(filter.text_matches)
    ? new RegExp(filter.text_matches, "i")
    : undefined;
  const { above, below, quantity } = filter;
  return (x: Matchable) =>
    (filter.from_me === undefined || (x.fromMe ?? false) === filter.from_me) &&
    isWhere(x, filter, account) &&
    (!hasText(wanted) || (x.people ?? []).includes(`person:${wanted}`)) &&
    // ponytail: a backtracking pattern stalls the agent service's message poll for every agent (200 characters and a compile check bound its size, not its match time; the author is his own agent or paired app). A linear-time engine at this one call if it ever bites.
    (!text || (x.text !== undefined && text.test(x.text))) &&
    (!hasText(quantity) || isInRange(x.quantities?.[quantity], above, below)) &&
    isInWindow(x, filter) &&
    isNear(x.point, filter);
}

/** Whether an event is where `f` looks: its app or channel, its chat, the account of his it reached (`account`), group or 1:1. */
const isWhere = (x: Matchable, f: EventFilter, account?: string) =>
  (f.channels ? f.channels.includes(x.channel) : x.isNamedOnly !== true) &&
  (!hasText(f.chat) || x.chat === f.chat) &&
  (!hasText(account) || x.account === account) &&
  (f.is_group === undefined || x.isGroup === f.is_group);

/** Whether an event overlaps the filter's window: still going at `after`, begun before `before`; true when it names none, false when the event has no instant. */
const isInWindow = (x: Matchable, { after, before }: EventFilter) =>
  (after === undefined && before === undefined) ||
  (x.at !== undefined &&
    (after === undefined || Date.parse(x.until ?? x.at) >= Date.parse(after)) &&
    (before === undefined || Date.parse(x.at) < Date.parse(before)));

/** Whether a point lies within `radius_m` of the filter's coordinates; true when it names none. */
const isNear = (
  point: Matchable["point"],
  { latitude, longitude, radius_m = DEFAULT_RADIUS_M }: EventFilter
) =>
  latitude === undefined ||
  longitude === undefined ||
  (point !== undefined &&
    distanceM({ latitude, longitude }, point) <= radius_m);

/** Whether a quantity is known and lies strictly between `above` and `below` (each optional). */
const isInRange = (n: number | undefined, above?: number, below?: number) =>
  n !== undefined &&
  (above === undefined || n > above) &&
  (below === undefined || n < below);
