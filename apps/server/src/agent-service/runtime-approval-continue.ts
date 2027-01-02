import { z } from "zod";

import { assignmentOf } from "../agent-service-reads/agent-service-read";
import { RUNTIME_APPROVAL_CONTINUED } from "../agent-service-reads/wake-policy";
import { clock } from "../core/clock";
import { Refused } from "../core/refused";
import { text } from "../host/connector/connector-http";
import { markRuntimeApprovalContinued } from "../memory/needs-owner/submit-owner-request";
import { mainSessionFetch } from "./main-session/main-session-requests";
import { admissionOf } from "./runtimes/agent-tool-port-requests";
import type { AgentService } from "./store/agent-service-writes";
import { queue } from "./store/agent-service-writes";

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
  let marked: Awaited<ReturnType<typeof markRuntimeApprovalContinued>>;
  try {
    marked = await markRuntimeApprovalContinued(parsed.data.id);
  } catch (error) {
    if (error instanceof Refused) {
      return text(error.message, 400);
    }
    throw error;
  }
  const { alreadyContinued, runtimeApproval } = marked;
  if (alreadyContinued) {
    return Response.json({ alreadyContinued: true, done: true });
  }
  if (
    runtimeApproval.source === "worker" &&
    runtimeApproval.assignmentId !== undefined &&
    runtimeApproval.assignmentId !== ""
  ) {
    const existing = assignmentOf(
      agentService.db,
      runtimeApproval.assignmentId
    );
    if (
      existing !== null &&
      existing !== undefined &&
      (existing.closed_at === null || existing.closed_at === "")
    ) {
      queue(agentService.db, RUNTIME_APPROVAL_CONTINUED, [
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
  // Ask Life turn: forward a valid MainSessionAsk with fresh headers (never copying old content-length).
  const auth = req.headers.get("authorization");
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (auth !== null) {
    headers.authorization = auth;
  }
  const resumeReq = new Request(req.url, {
    body: JSON.stringify({
      key: `continue:${parsed.data.id}`,
      words: "Continue where you left off.",
    }),
    headers,
    method: "POST",
  });
  const res = await mainSessionFetch(agentService, resumeReq);
  if (!res.ok) {
    return text(
      `Could not resume Ask Life (${res.status}): ${await res.text().catch(() => "")}`.trim(),
      502
    );
  }
  return Response.json({ done: true, resumed: "ask_life" });
}
