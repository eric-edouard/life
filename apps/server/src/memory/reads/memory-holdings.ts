import type { Holding } from "../../sources/shared/contract";
import { readIndex } from "../store/read-index";

/**
 * What memory holds from each source: its units' items (messages, turns, notes, commits) and its first day, from one
 * grouped read of the index; null while the index isn't built, so its caller retries soon. Raw on purpose: Your data
 * lists a hidden source with what it holds, so Show stays one tap.
 */
export const readMemoryHoldings = (): Map<string, Holding> | null => {
  const rows = readIndex((db) =>
    db
      .query<{ count: number; earliest: string | null; source: string }, []>(
        "select source, coalesce(sum(items), 0) as count, min(date) as earliest from units group by source"
      )
      .all()
  );
  return rows === null
    ? null
    : new Map(
        rows.map((r) => [
          r.source,
          { count: r.count, earliest: r.earliest, noun: "items" },
        ])
      );
};

export {
  isVoiceTurnDeleted,
  voiceDeletionScopeOf,
} from "../index/voice-deletion-scope";
export { described, readPastEvents } from "./past-events";
export {
  SCREEN_OF,
  isBeforeScreenWindow,
  screenLine,
  screenWindowStart,
  wantedScreen,
} from "./screen-blocks";
export { DAY_SECTIONS } from "./day-format";
export { readInstructionsView } from "./instructions-view";
export { readLearnedSkillsCatalog } from "./learned-skills";
export { openById } from "./open-by-id";
export { paymentDayOf, paymentWordsOf } from "./payments";
export { readPaymentDays } from "./payments-read";
export type { Dated, PartInputs, PersonalParts } from "./person-page-parts";
export {
  ending,
  evidenceRead,
  offersOf,
  orNone,
  paged,
  readOf,
} from "./person-page-parts";
export { area, topicsOf } from "./read-area-page";
export { day } from "./read-day";
export { person } from "./read-person-page";
export { readSourceUse, sourceUseLine, sourceUseText } from "./source-use";

export {
  readSkillIndex,
  readSkillDetail,
  readSkillSelections,
  skillContextOf,
  workerSkillLines,
} from "./skill-guidance";
