import { existsSync } from "node:fs";

import type { Store } from "../../voice-server/voice-store";
import { readStore, storeFiles } from "../../voice-server/voice-store";
import {
  computerTwinsOf,
  readRecordingIds,
  turnRef,
} from "../../voice-server/voice-turns";
import type { Deletions } from "../corrections/deletions";
import { deletedAtOf, isCut, isGone, refKeyOf } from "../corrections/deletions";
import { localDate } from "../time/zone-store";
import { voiceUnitId } from "./unit-ids";

// A call the computer and the Pendant both heard is deleted once: whichever copy he deleted, and whichever arrives later.
// By time alone, so it holds before anyone is recognized.

/** The turns (`job:turn`) he deleted in their other recording, each with when he did. */
export type TwinDeletions = ReadonlyMap<string, string>;

/**
 * `turnsWithDeletedTwin` over an open store. The whole turn goes, even for a cut: its places are the other transcript's.
 */
export function readTwinDeletions(
  store: Store,
  jobIds: string[],
  d: Deletions
): TwinDeletions {
  const deleted = new Map<string, string>();
  if (jobIds.length === 0 || d.refs.size + d.cuts.size === 0) {
    return deleted;
  }
  for (const t of computerTwinsOf(store, jobIds)) {
    const twin = `${t.twinJob}:${t.twinTurn}`;
    const unit = voiceUnitId(t.twinConversation, localDate(t.twinAt));
    // A turn only near the deleted one is its copy when no other turn of this recording's source is.
    if (!(t.isNear && t.hasOtherTwin)) {
      for (const ref of [twin, unit]) {
        if (isGone(ref, d) || isCut(ref, d)) {
          const at = deletedAtOf(ref, d) ?? "\uFFFF";
          const key = `${t.job}:${t.turn}`;
          deleted.set(key, [deleted.get(key) ?? "", at].sort().at(-1) ?? at);
        }
      }
    }
  }
  return deleted;
}

/** The turns of these recordings whose words he deleted in the other recording of the same moment. */
export function turnsWithDeletedTwin(
  jobIds: string[],
  d: Deletions
): TwinDeletions {
  if (
    jobIds.length === 0 ||
    d.refs.size + d.cuts.size === 0 ||
    !existsSync(storeFiles().file)
  ) {
    return new Map();
  }
  const store = readStore();
  try {
    return readTwinDeletions(store, jobIds, d);
  } finally {
    store.close();
  }
}

/** The copies in the other recording of what a deletion names: its turns, and every turn of its conversation-days. */
export function readTwinsOfDeleted(
  refs: readonly string[],
  voiceUnits: readonly { id: string; key: string }[]
): { day: string; ref: string; unit: string }[] {
  const turns = new Set(refs.map(refKeyOf));
  const jobs = [...turns].flatMap((r) => /^([^:]+):\d+$/u.exec(r)?.[1] ?? []);
  if (jobs.length + voiceUnits.length === 0 || !existsSync(storeFiles().file)) {
    return [];
  }
  const units = new Set(voiceUnits.map((u) => u.id));
  const store = readStore();
  try {
    return computerTwinsOf(store, [
      ...jobs,
      ...voiceUnits.flatMap((u) => readRecordingIds(store, u.key)),
    ])
      .filter(
        (t) =>
          !(t.isNear && t.hasOther) &&
          (turns.has(`${t.job}:${t.turn}`) ||
            units.has(voiceUnitId(t.conversation, localDate(t.at))))
      )
      .map((t) => {
        const day = localDate(t.twinAt);
        return {
          day,
          ref: turnRef(t.twinJob, t.twinTurn, t.twinAt),
          unit: voiceUnitId(t.twinConversation, day),
        };
      });
  } finally {
    store.close();
  }
}
