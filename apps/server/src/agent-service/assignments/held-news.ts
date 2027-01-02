import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import {
  readIsHeld,
  requestedWakeOf,
  wakingEventsOf,
} from "../../agent-service-reads/requested-work";
import { hasUnhandedEvent } from "../../agent-service-reads/turn-event-reads";
import { MATTER_WOKE } from "../../host/matters/matter-waits";
import type { AgentService } from "../store/agent-service-writes";
import { isUnaskedReplyAssignmentOf } from "./reply-assignment";

/**
 * Whether assignment `s` holds news of its matter no turn was handed, as an unknown sender's message a full-power turn
 * may not be told (`steerRunningTurns`). It stays open for its next turn: the matter is already marked delivered, so
 * closing it would lose the news.
 */
export const isHoldingNews = (
  db: AgentService["db"],
  s: AssignmentRow
): boolean => {
  if (isUnaskedReplyAssignmentOf(s)) {
    return false;
  }
  const news = wakingEventsOf(
    requestedWakeOf(db, s).events,
    readIsHeld()(s)
  ).filter((e) => e.name === MATTER_WOKE);
  return hasUnhandedEvent(
    db,
    news.map((e) => e.rowid)
  );
};
