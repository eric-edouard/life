// Proof of concept: not part of Life (README.md). Which of the connector's events a session's filter polls, and what
// a wake says of each.

/** What an event says, facts only: a message's where, who, when and id; a call's, a payment's or an arrival's fields. */
export const factOf = (e: { data: Record<string, unknown>; name: string }) =>
  e.name === "message.received"
    ? `- ${e.data.source} ${e.data.chatName ?? e.data.chat}, from ${e.data.person ?? "?"}, at ${e.data.at}, id ${e.data.id}`
    : `- ${e.name}: ${JSON.stringify(e.data)}`;

/** The event each of these channels polls (the connector's `payment.booked`, `stay.arrived`, `conversation.recorded`). */
const CHANNEL_EVENTS: Record<string, string> = {
  payments: "payment.booked",
  places: "stay.arrived",
  voice: "conversation.recorded",
};
const MAIL = new Set(["gmail", "mail"]);
/** Apps that only hold calls: never `message.received`'s. */
const CALLS_ONLY = new Set(["phone"]);

/**
 * What one filter polls, with the arguments each event takes: each event channel it names (payments, places, voice)
 * polls its event; the apps it names, or none, poll `message.received` (never for `phone`, calls only), and
 * `call.ended` too when it could match a call (no words, not his own, a chat app). As a desk wait: a filter naming a
 * chat or person also wakes on its calls.
 */
export function pollsOf(filter: Record<string, unknown>) {
  const named = filter.channels as string[] | undefined;
  const events = (named ?? []).filter((c) => c in CHANNEL_EVENTS);
  const { channels: _, ...args } = filter;
  const onEvents = events.map((c) => ({
    args,
    name: CHANNEL_EVENTS[c] as string,
  }));
  if (events.length > 0 && events.length === named?.length) {
    return onEvents;
  }
  const channels = named?.filter((c) => !(c in CHANNEL_EVENTS));
  return [...onEvents, ...appPollsOf(channels ? { ...args, channels } : args)];
}

/** What a filter on apps (or every app) polls: `message.received`, and `call.ended` when it could match a call. */
function appPollsOf(filter: Record<string, unknown>) {
  const { channels, from_me, text_matches, ...rest } = filter as {
    channels?: string[];
    from_me?: boolean;
    text_matches?: string;
  };
  const apps = channels?.filter((c) => !MAIL.has(c));
  const call =
    text_matches || from_me || (apps && apps.length === 0)
      ? []
      : [
          {
            args: { ...rest, ...(apps ? { channels: apps } : {}) },
            name: "call.ended",
          },
        ];
  const messageApps = channels?.filter((c) => !CALLS_ONLY.has(c));
  const message =
    messageApps && messageApps.length === 0
      ? []
      : [
          {
            args: messageApps ? { ...filter, channels: messageApps } : filter,
            name: "message.received",
          },
        ];
  return [...message, ...call];
}
