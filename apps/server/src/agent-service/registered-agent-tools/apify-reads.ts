import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import { readRun } from "../../apify/backend";
import { notDone } from "../../core/refused";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { assignmentRequestsOf } from "../owner-requests/owner-request-asks";
import type { AgentService } from "../store/agent-service-writes";

// The agent tool server's Apify read (his word of 22 Nov 2026), free: a run his yes started on one of the agent's own cards. No registered agent tool starts a run: only his pick of a card's `runs` option does
// (`runApifyByHisWord`), so his credits are never spent without him.

/** The run his answer to `card` started, as Apify holds it now: its status, what it cost so far, its first items. Only a card of the agent's own. */
export async function readApifyRun(
  { db }: AgentService,
  s: Pick<AssignmentRow, "agent_id">,
  card: string
) {
  const d = assignmentRequestsOf(db, s, agentQuestionsNow()).find(
    (x) => x.id === card
  );
  if (!d) {
    throw notDone(`${card} is not one of your requests.`);
  }
  if (!d.ran?.runId) {
    throw notDone(
      `${card} started no run${d.ran?.error ? `: ${d.ran.error}` : " (he has not picked its `runs` option)"}.`
    );
  }
  return { runId: d.ran.runId, ...(await readRun(d.ran.runId)) };
}
