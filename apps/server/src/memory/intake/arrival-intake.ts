import { daysBefore } from "../../core/clock";
import { firstNameOf, ownerIn } from "../../records/people-file";
import { readStore, withStore } from "../../voice-server/voice-store";
import type { Truth } from "../identity/read-truth";
import { closedConversations } from "../observations/extract";
import { dayStart } from "../time/zone-store";
import { voiceUnits } from "../units/gather";
import { readKeptConversations } from "../units/read-units";
import { voiceUnitId } from "../units/unit-ids";
import { applyRules } from "../units/unit-rules";
import type { Built } from "../units/units";
import { turnsByDayOf } from "../units/voice-units";
import type { RecentVoice } from "./voice-naming-on-arrival";

// Stage 0 deterministic arrival intake helpers shared by watch, archive, cli,
// voice naming on arrival, and the matter observer.

/** Names as a group line may address the owner: full name, first word, called name, and aliases. */
export const ownerNamesOf = (truth: Truth) => {
  const owner = ownerIn(truth.people);
  return [
    owner.name,
    firstNameOf(owner.name),
    ...(typeof owner.called === "string" && owner.called !== ""
      ? [owner.called]
      : []),
    ...owner.aliases,
  ];
};

/**
 * Closed voice units of yesterday and today that the owner spoke in (never dropped):
 * read by `matter-arrival.ts`.
 */
export function readableVoiceOf(
  voice: { built: Built[]; closed: ReadonlySet<string> },
  day: string
) {
  const his = new Set(
    voice.built.filter((b) => b.unit.stats.fromMe > 0).map((b) => b.unit.key)
  );
  return voice.built.filter(
    (b) =>
      b.unit.date >= daysBefore(day, 1) &&
      (typeof b.unit.drop !== "string" || b.unit.drop === "") &&
      voice.closed.has(b.unit.key) &&
      his.has(b.unit.key)
  );
}

/**
 * The voice units of yesterday and today as gather builds them (code rules applied, chapter units left out),
 * the conversations the voice server has closed, and each unit's turns, all from one read-only read of the
 * watcher's store so closure, speakers, and turns agree.
 */
export const readRecentVoice = (
  day: string,
  truth: Truth
): Promise<RecentVoice> =>
  withStore(async (store) => {
    const v = await voiceUnits(store, dayStart(daysBefore(day, 1)), truth);
    return {
      built: applyRules(v.built, readKeptConversations()),
      closed: closedConversations(v.conversations),
      turns: new Map(
        v.conversations.flatMap((c) =>
          [...turnsByDayOf(c)].map(([date, turns]) => [
            voiceUnitId(c.id, date),
            turns,
          ])
        )
      ),
    };
  }, readStore);

export { HOME_ARRIVAL, readHomeArrival } from "./arrival-home";
export type { RecentVoice } from "./voice-naming-on-arrival";
export { nameVoicesOnArrival } from "./voice-naming-on-arrival";
