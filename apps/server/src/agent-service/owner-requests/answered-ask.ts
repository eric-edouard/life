import { assignmentOf } from "../../agent-service-reads/agent-service-read";
import { Refused } from "../../core/refused";
import { readForwardedOwnerAsk } from "../assignments/forwarded-ask";
import type { AgentService } from "../store/agent-service-writes";
import { owedNow } from "../store/handed-results";

/**
 * Why told ask `ask` is not one of his that `assignment` still works on; none when it is. The card's asker only names
 * the ask (`answersAsk`): this alone makes it count, when the card is asked and again at each look of the gate. It must
 * be his own words from his Life thread, handed to this very assignment, still kept, and its result still owed.
 */
export function answeredAskProblemOf(
  service: AgentService,
  assignment: string,
  ask: string
): string | undefined {
  const s = assignmentOf(service.db, assignment);
  if (!s || s.closed_at !== null) {
    return `the work ${ask} belongs to has ended`;
  }
  try {
    if (readForwardedOwnerAsk(service, s, ask).entry === undefined) {
      return `ask ${ask} has no words of his in his Life thread`;
    }
  } catch (error) {
    if (error instanceof Refused) {
      return `${ask} is not an ask of his handed to this work`;
    }
    throw error;
  }
  return owedNow(service.db, s.id).some((r) => r.record.ask === ask)
    ? undefined
    : `ask ${ask} is finished: its result was already reported`;
}
