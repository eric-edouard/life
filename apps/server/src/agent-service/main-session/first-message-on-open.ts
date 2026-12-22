import { isThreadQuietSince } from "../../agent-service-reads/thread-reads";
import { clock } from "../../core/clock";
import {
  isPreparedCurrent,
  readFirstMessageRecords,
  readPreparedFirstMessage,
} from "../../host/life-thread/first-message";
import { readPeople } from "../../memory/people/read-people";
import { dayStart } from "../../memory/time/zone-store";
import type { AgentService } from "../store/agent-service-writes";
import { writing } from "../store/agent-service-writes";
import { insertFirstMessageEntry } from "../store/thread-writes";

/**
 * He opened the app: Life's first message, when one waits, becomes the thread's newest entry. Only while it holds
 * (`isPreparedCurrent`), every record it names still reads as the call saw it, and today he has asked nothing and Life
 * has not spoken first. The last checks and the write are one transaction, so two openings say it once. No push. Whether
 * Life spoke.
 */
export async function speakFirstOnOpen(
  { db }: Pick<AgentService, "db">,
  now = clock()
): Promise<boolean> {
  const prepared = readPreparedFirstMessage();
  const today = (p: { day: string }) => dayStart(p.day).toISOString();
  if (
    !prepared?.message ||
    !isPreparedCurrent(prepared, now) ||
    !isThreadQuietSince(db, today(prepared))
  ) {
    return false;
  }
  const { shown } = await readFirstMessageRecords(await readPeople(), now);
  const { message, refs } = prepared;
  if (Object.entries(refs).some(([ref, was]) => shown.get(ref) !== was)) {
    return false;
  }
  return writing(db, () => {
    if (
      !isPreparedCurrent(prepared, now) ||
      !isThreadQuietSince(db, today(prepared))
    ) {
      return false;
    }
    insertFirstMessageEntry(db, {
      answer: message,
      at: now.toISOString(),
      refs: Object.keys(refs),
    });
    return true;
  });
}
