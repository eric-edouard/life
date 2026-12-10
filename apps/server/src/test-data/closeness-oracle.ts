import "./only-in-tests";
import type { Day, Days } from "../memory/people/closeness";
import { directChats } from "../memory/people/closeness";
import { localDate } from "../memory/time/zone-store";
import { isAnsweredCall } from "../memory/units/call-line";
import { kindOf } from "../memory/units/sources";
import type { SourceEvent } from "../records/source";

// The raw-events rule closeness counted by before its stored day cells: the oracle its parity case and rule tests read.

/** The 1:1 chats' and mail threads' days by person (`directChats`): a group is not a measure of closeness. */
export function chatDays(
  events: SourceEvent[],
  resolve: (s: string) => string | null,
  days: Days = new Map()
) {
  for (const [who, list] of directChats(events, resolve)) {
    for (const e of list) {
      if (e.phoneCall && !isAnsweredCall(e)) {
        continue;
      }
      const of = days.get(who) ?? new Map<string, Day>();
      days.set(who, of);
      const day = of.get(localDate(e.at)) ?? {
        chat: { got: 0, sent: 0 },
        mail: { got: 0, sent: 0 },
        voice: false,
      };
      of.set(localDate(e.at), day);
      if (e.phoneCall) {
        day.voice = true;
        continue;
      }
      const d = day[kindOf(e.source) === "mail" ? "mail" : "chat"];
      if (e.fromMe) {
        d.sent += 1;
      } else {
        d.got += 1;
      }
    }
  }
  return days;
}
