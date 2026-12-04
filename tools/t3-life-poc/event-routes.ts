// Proof of concept: not part of Life (README.md). Which of the connector's events a session's filter polls, and what
// a wake says of each.

/** What an event says, facts only: a message's where, who, when and id; a call's, a payment's or an arrival's fields. */
export const factOf = (e: { data: Record<string, unknown>; name: string }) =>
  e.name === "message.received"
    ? `- ${e.data.source} ${e.data.chatName ?? e.data.chat}, from ${e.data.person ?? "?"}, at ${e.data.at}, id ${e.data.id}`
    : `- ${e.name}: ${JSON.stringify(e.data)}`;

/** The events a filter on these channels alone waits for (the connector's `payment.booked`, `stay.arrived`). */
const CHANNEL_EVENTS: Record<string, string> = {
  payments: "payment.booked",
  places: "stay.arrived",
};
const MAIL = new Set(["gmail", "mail"]);
/** Apps that only hold calls: never `message.received`'s. */
const CALLS_ONLY = new Set(["phone"]);

/**
 * What one filter polls, with the arguments each event takes: a filter on payments or places alone polls their event;
 * any other polls `message.received` (never for `phone`, calls only), and `call.ended` too when it could match a call (no words, not his own, a chat
 * app). As a desk wait: a filter naming a chat or person also wakes on its calls.
 */
export function pollsOf(filter: Record<string, unknown>) {
  const { channels, from_me, text_matches, ...rest } = filter as {
    channels?: string[];
    from_me?: boolean;
    text_matches?: string;
  };
  if (channels?.length && channels.every((c) => c in CHANNEL_EVENTS)) {
    const { channels: _, ...args } = filter;
    return channels.map((c) => ({ args, name: CHANNEL_EVENTS[c] as string }));
  }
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
