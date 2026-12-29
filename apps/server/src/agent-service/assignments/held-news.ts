import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import {
  hasUnhandedEvent,
  lastTurns,
} from "../../agent-service-reads/agent-service-read";
import {
  isDeletionWake,
  readIsHeld,
  requestedWakeOf,
  wakingEventsOf,
} from "../../agent-service-reads/requested-work";
import { MATTER_WOKE } from "../../host/matters/matter-waits";
import { hasDeletedSince } from "../../memory/corrections/corrections";
import { STEP_DELETED } from "../../memory/owner-requests/submitted-request-state";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { assignmentRequestsOf } from "../owner-requests/owner-request-asks";
import type { AgentService } from "../store/agent-service-writes";
import { isUnaskedReplyAssignmentOf } from "./reply-assignment";

/**
 * Whether assignment `s` holds news of its matter no turn was handed, as an unknown sender's message a full-power turn
 * may not be told (`steerRunningTurns`). It stays open for its next turn: the matter is already marked delivered, so
 * closing it would lose the news. So does what he deleted from under a draft of its own since its last turn began
 * (`isDeletionWake`), queued or not yet: only the next turn may draw it again.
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
  ).filter((e) => e.name === MATTER_WOKE || isDeletionWake(e));
  if (
    hasUnhandedEvent(
      db,
      news.map((e) => e.rowid)
    )
  ) {
    return true;
  }
  const since = lastTurns(db, s.id, 1)[0]?.started_at;
  return (
    since !== undefined &&
    hasDeletedSince(new Date(since)) &&
    assignmentRequestsOf(
      db,
      s,
      agentQuestionsNow().filter(
        ({ withdrawn: w }) =>
          w?.why === STEP_DELETED && Date.parse(w.at) >= Date.parse(since)
      )
    ).length > 0
  );
};
