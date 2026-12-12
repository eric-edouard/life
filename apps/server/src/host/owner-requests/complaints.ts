import {
  agentInRole,
  complaintReceiptOf,
  readAgentServiceStore,
} from "../../agent-service-reads/agent-service-read";
import { clock } from "../../core/clock";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import { off } from "../../core/outputs";
import { stageOf } from "../../memory/ledger/complaint-stage";
import { MATTER_OBSERVER_PROMPT } from "../../memory/matters/matter-observer";
import { readInferred } from "../../memory/people/inferred-people";
import type { Complaint } from "../../records/ledger-entry";
import { ask } from "./asks";
import { readOpenRequests } from "./inbox";

// His complaint: his words through Ask Life (the main session's `report_life_problem`), one ask of the agent service in the ledger per
// ask key, answered at once: the agent service (woken by its ledger line, `tickOnWrites`) writes its complaint record row and its receipt
// (its event row, `complaintReceiptOf`) on its next tick. Never a wait on that receipt: it cost his ask 20 s (6 Dec 2026).

/**
 * A recorded complaint is pending until the caretaker has a receipt on its assignment. A stopped
 * caretaker is refused at once, named with how it resumes, so the main session can offer it rather than promise a fix
 * that never comes (his ask of 5 Dec 2026: complaints had waited unseen behind one stopped since 26 Nov).
 */
function complaintReceiptStatusOf(id: string) {
  const r = readAgentServiceStore(
    (db) => {
      const caretaker = agentInRole(db, "caretaker");
      return {
        isReceived: Boolean(complaintReceiptOf(db, id)),
        stoppedId: caretaker?.status === "stopped" ? caretaker.id : undefined,
      };
    },
    { isReceived: false, stoppedId: undefined }
  );
  if (r.state === "unreadable") {
    throw new Error(
      `Not done: ${r.why}. His words are recorded: the caretaker gets them once it can start; a new complaint tries again.`
    );
  }
  if (r.state === "ok" && r.value.isReceived) {
    return { ask: id, reached: "caretaker" as const };
  }
  if (r.state === "ok" && r.value.stoppedId) {
    throw new Error(
      `Not done: the caretaker (${r.value.stoppedId}) is stopped, so nothing will fix it until it resumes. His words are recorded: tell him so and offer to resume it (\`change_registered_agent\`, resume, agent ${r.value.stoppedId}, on his yes).`
    );
  }
  return { ask: id, reached: "pending_caretaker_receipt" as const };
}

/**
 * His complaint through Ask Life (the main session's `report_life_problem`, his words `said` found in his ask): on card `ref` when
 * one was on his screen (read now: null when it left; its cause Life's own, so it shows as being fixed), else on nothing
 * but his words; one per ask `key` (a second call under it is the first). `report`: he asked for the anonymized report to the developer. `{ ask, reached }`: `caretaker`
 * only with a receipt, otherwise `pending_caretaker_receipt`.
 */
export async function complainThroughAskLife(
  said: string,
  ref: string | undefined,
  report: boolean,
  key: string
) {
  const why = off("desk");
  if (why) {
    throw new Error(`Not done: ${why}`);
  }
  const decision = ref
    ? ((await readOpenRequests()).find((c) => c.ref === ref) ?? null)
    : null;
  const asked = ask(
    { at: clock().toISOString(), quote: said, ref: `complaint:${key}` },
    {
      agent: AGENT_SERVICE_ID,
      complaint: {
        decision,
        // The card's own cause as Life reads it now, so it shows as being fixed; none on his words alone.
        ...(decision?.misread ? { cause: decision.misread.cause } : {}),
        ...stageOf(decision, {
          inferred: readInferred(),
          prompts: { "matter-observer": MATTER_OBSERVER_PROMPT },
        }),
        ref: ref ?? "",
        report,
      } satisfies Complaint,
    },
    "connector",
    "his word through Tell Life that Life got something wrong"
  );
  return complaintReceiptStatusOf(asked.id);
}
