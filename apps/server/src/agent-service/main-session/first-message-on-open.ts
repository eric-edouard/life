import {
  hasOwnerDaySubscriber,
  OWNER_DAY_CURSOR,
  ownerDayAt,
} from "../../agent-service-reads/owner-day";
import {
  hasSpokenFirstSince,
  ownerAsksSince,
} from "../../agent-service-reads/thread-reads";
import { clock } from "../../core/clock";
import {
  isPreparedCurrent,
  readFirstMessageToSay,
} from "../../host/life-thread/first-message";
import type { AgentService } from "../store/agent-service-writes";
import { saveCursor, writing } from "../store/agent-service-writes";
import { insertFirstMessageEntry } from "../store/thread-notice-writes";

/**
 * He opened the app: Life's first message, when one waits and still stands (`readFirstMessageToSay`), becomes the
 * thread's newest entry, once in his day (`ownerDayAt`, which every opening keeps) and never after an ask it was prepared
 * before. The last checks and the write are one transaction, so two openings say it once. No push. Whether Life spoke.
 */
export async function speakFirstOnOpen(
  { db }: Pick<AgentService, "db">,
  now = clock()
): Promise<boolean> {
  const day = writing(db, () => {
    const d = ownerDayAt(db, now);
    if (d) {
      saveCursor(db, OWNER_DAY_CURSOR, JSON.stringify(d));
    }
    return d;
  });
  if (hasOwnerDaySubscriber(db)) {
    return false;
  }
  const prepared = day && (await readFirstMessageToSay(now));
  if (!prepared) {
    return false;
  }
  return writing(db, () => {
    if (
      !isPreparedCurrent(prepared, now) ||
      hasSpokenFirstSince(db, day.began) ||
      // He asked since it was prepared: maybe for the very thing it offers. The read also holds older asks.
      ownerAsksSince(db, prepared.built).some((e) => e.at >= prepared.built)
    ) {
      return false;
    }
    insertFirstMessageEntry(db, {
      answer: prepared.message,
      at: now.toISOString(),
      refs: Object.keys(prepared.refs),
    });
    return true;
  });
}
