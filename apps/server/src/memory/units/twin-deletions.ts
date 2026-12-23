import { existsSync } from "node:fs";

import { readStore, storeFiles } from "../../voice-server/voice-store";
import { computerTwinsOf } from "../../voice-server/voice-turns";
import type { Deletions } from "../corrections/deletions";
import { isCut, isGone } from "../corrections/deletions";
import { localDate } from "../time/zone-store";
import { voiceUnitId } from "./unit-ids";

/**
 * The turns of these recordings (`job:turn`) whose words he deleted in the other recording of the same moment: a call
 * the computer and the Pendant both heard is deleted once, whichever copy he deleted and whichever arrives later. The
 * whole turn goes, even for a cut: its places are the other transcript's. By time alone, so it holds before anyone is
 * recognized.
 */
export function turnsWithDeletedTwin(
  jobIds: string[],
  d: Deletions
): ReadonlySet<string> {
  if (
    jobIds.length === 0 ||
    d.refs.size + d.cuts.size === 0 ||
    !existsSync(storeFiles().file)
  ) {
    return new Set();
  }
  const store = readStore();
  try {
    return new Set(
      computerTwinsOf(store, jobIds)
        .filter((t) => {
          const twin = `${t.twinJob}:${t.twinTurn}`;
          return (
            isGone(twin, d) ||
            isCut(twin, d) ||
            isGone(voiceUnitId(t.twinConversation, localDate(t.twinAt)), d)
          );
        })
        .map((t) => `${t.job}:${t.turn}`)
    );
  } finally {
    store.close();
  }
}
