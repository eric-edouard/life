import {
  hasSpokenFirstSince,
  ownerAsksSince,
} from "../../agent-service-reads/thread-reads";
import { clock } from "../../core/clock";
import {
  isPreparedCurrent,
  readFirstMessageToSay,
} from "../../host/life-thread/first-message";
import { dayStart } from "../../memory/time/zone-store";
import type { AgentService } from "../store/agent-service-writes";
import { writing } from "../store/agent-service-writes";
import { insertFirstMessageEntry } from "../store/thread-writes";

/**
 * He opened the app: Life's first message, when one waits and still stands (`readFirstMessageToSay`), becomes the
 * thread's newest entry, once a day and never after an ask it was prepared before. The last checks and the write are one transaction, so two openings say it once. No
 * push. Whether Life spoke.
 */
export async function speakFirstOnOpen(
  { db }: Pick<AgentService, "db">,
  now = clock()
): Promise<boolean> {
  const prepared = await readFirstMessageToSay(now);
  if (!prepared) {
    return false;
  }
  return writing(db, () => {
    if (
      !isPreparedCurrent(prepared, now) ||
      hasSpokenFirstSince(db, dayStart(prepared.day).toISOString()) ||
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
