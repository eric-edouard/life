import { clock } from "../../core/clock";
import type { MatterNow } from "../../records/matter-event";
import type { EventFilter } from "../../records/registered-agent";
import { deletionsNow } from "../corrections/corrections";
import {
  instructionsNow,
  instructionsOn,
  isDirectOn,
  isLiveOf,
  readInstructions,
} from "../ledger/instructions";
import { matterSubjectOf } from "./matter-filter";
import { readMergedInto, readOpenMatters } from "./matter-index-reads";

// Where his `direct` holds (his word of 7 Dec 2026, "answer this person's messages directly"): on an agent service event, by its
// assignment's matter and its own facts. Read once a tick; its wake skips the settle (`nextWakeOf`) and its matter's
// watch hears each message of its people (`openWatchesOf`).

/**
 * Whether his `direct` holds on an agent service event, read once (a tick's): on its assignment's matter (merged ids followed;
 * `matterSubjectOf`) or the event's own person, people, chat, source or matter. With no `direct` line in force,
 * false at the cost of reading the instruction file.
 */
export function readIsDirect(now = clock()) {
  const all = readInstructions();
  const replaced = new Set(all.flatMap((i) => i.replaces ?? []));
  if (!all.some((i) => i.effect === "direct" && isLiveOf(i, replaced, now))) {
    return () => false;
  }
  const lines = instructionsNow(now).filter(
    (i) => i.effect === "direct" || i.effect === "no-direct"
  );
  const matterNow = readMergedInto(deletionsNow());
  const open = new Map(readOpenMatters().map((m) => [m.id, m]));
  return (matter: string | null | undefined, payload = "{}") => {
    const m = matter ? open.get(matterNow(matter)) : undefined;
    const of = m ? matterSubjectOf(m) : {};
    const e = payloadSubjectOf(payload);
    return isDirectOn(
      instructionsOn(lines, {
        ...of,
        channels: [...(of.channels ?? []), ...e.channels],
        matter: of.matter ?? (e.matter && matterNow(e.matter)),
        people: [...(of.people ?? []), ...e.people],
      })
    );
  };
}

/** One watch trigger expansion rule for both `host/matters/matter-waits.ts` and `agent-service-reads/matter-wake-reads.ts` (#2254 incoming-only default). Pure. */
export const watchTriggersOf = (
  m: Pick<MatterNow, "people" | "watch">,
  isDirect: boolean
): EventFilter[] =>
  [
    ...(m.watch?.triggers ?? []),
    ...(isDirect ? m.people.map((person) => ({ person })) : []),
  ].map((f) => ({ from_me: false, ...f }));

/** Who and where an agent service event is about, from its payload's facts (`person`, `people`, `chat`, `source`, `matter`). Pure. */
function payloadSubjectOf(payload: string) {
  let p: Record<string, unknown> = {};
  try {
    p = JSON.parse(payload) ?? {};
  } catch {
    // Not JSON: about nothing.
  }
  const text = (v: unknown) => (typeof v === "string" ? [v] : []);
  return {
    channels: [...text(p.chat), ...text(p.source)],
    matter: typeof p.matter === "string" ? p.matter : undefined,
    people: [
      ...text(p.person),
      ...(Array.isArray(p.people) ? p.people.flatMap(text) : []),
    ],
  };
}
