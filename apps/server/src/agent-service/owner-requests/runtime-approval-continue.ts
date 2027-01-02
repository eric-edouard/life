import { z } from "zod";

import { assignmentOf } from "../../agent-service-reads/agent-service-read";
import { clock } from "../../core/clock";
import { text } from "../../host/connector/connector-http";
import { markRuntimeApprovalContinued } from "../../memory/needs-owner/submit-owner-request";
import { mainSessionFetch } from "../main-session/main-session-requests";
import { admissionOf } from "../runtimes/agent-tool-port-requests";
import type { AgentService } from "../store/agent-service-writes";
import { queue } from "../store/agent-service-writes";

const Body = z.strictObject({
  id: z.string().min(1),
});

/**
 * Resumes work after an expired or restart-cut runtime approval card (`RUNTIME_APPROVAL_CONTINUE_PATH`),
 * called over loopback from the connector or Windows local page with the local key. Idempotent.
 */
export async function runtimeApprovalContinueFetch(
  agentService: AgentService,
  req: Request
) {
  const refused = await admissionOf()(req);
  if (refused) {
    return refused;
  }
  if (req.method !== "POST") {
    return text("POST only", 405);
  }
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return text("invalid request id", 400);
  }
  const { alreadyContinued, runtimeApproval } =
    await markRuntimeApprovalContinued(parsed.data.id);
  if (alreadyContinued) {
    return Response.json({ alreadyContinued: true, done: true });
  }
  if (runtimeApproval.source === "worker" && runtimeApproval.assignmentId) {
    const existing = assignmentOf(
      agentService.db,
      runtimeApproval.assignmentId
    );
    if (existing && !existing.closed_at) {
      queue(agentService.db, "runtime_approval.continued", [
        {
          assignment: runtimeApproval.assignmentId,
          eventId: `runtime-approval-continue:${parsed.data.id}`,
          payload: {
            at: clock().toISOString(),
            cardId: parsed.data.id,
            requestId: runtimeApproval.requestId,
          },
        },
      ]);
    }
    return Response.json({ done: true, resumed: "worker" });
  }
  // Ask Life turn: forward a fresh resume ask to the main session in the background.
  const resumeReq = new Request(req.url, {
    body: JSON.stringify({
      answerKey: `continue:${parsed.data.id}`,
      text: "Continue where you left off.",
    }),
    headers: req.headers,
    method: "POST",
  });
  void mainSessionFetch(agentService, resumeReq).catch(() => undefined);
  return Response.json({ done: true, resumed: "ask_life" });
}
