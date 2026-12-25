import { daysBefore } from "../../core/clock";
import { firstNameOf, ownerIn } from "../../records/people-file";
import { readStore, withStore } from "../../voice-server/voice-store";
import type { VoiceTurn } from "../../voice-server/voice-turns";
import type { Truth } from "../identity/read-truth";
import { closedConversations } from "../observations/extract";
import { dayStart } from "../time/zone-store";
import { voiceUnits } from "../units/gather";
import { readKeptConversations } from "../units/read-units";
import { voiceUnitId } from "../units/unit-ids";
import { applyRules } from "../units/unit-rules";
import type { Built } from "../units/units";
import { turnsByDayOf } from "../units/voice-units";

// Stage 0 deterministic arrival intake helpers shared by watch, archive, cli,
// voice naming on arrival, and the matter observer.

/** Names as a group line may address the owner: full name, first word, called name, and aliases. */
export const ownerNamesOf = (truth: Truth) => {
  const owner = ownerIn(truth.people);
  return [
    owner.name,
    firstNameOf(owner.name),
    ...(owner.called ? [owner.called] : []),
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
      !b.unit.drop &&
      voice.closed.has(b.unit.key) &&
      his.has(b.unit.key)
  );
}

/** What arrival intake reads of voice from one read-only pass over the watcher's store (`readRecentVoice`). */
export interface RecentVoice {
  built: Built[];
  /** The conversations the voice server has closed (`closedConversations`). */
  closed: ReadonlySet<string>;
  /** Each unit's turns, by unit id: who spoke and when, as the same read saw them. */
  turns: ReadonlyMap<string, VoiceTurn[]>;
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
export { nameVoicesOnArrival } from "./voice-naming-on-arrival";
