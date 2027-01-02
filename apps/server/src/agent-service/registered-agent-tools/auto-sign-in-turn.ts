import { z } from "zod";

import type {
  AssignmentRow,
  TurnRow,
} from "../../agent-service-reads/agent-service-read";
import {
  assignmentOf,
  eventRefOf,
  turnOf,
} from "../../agent-service-reads/agent-service-read";
import { readAssignmentPower } from "../../agent-service-reads/assignment-power";
import { isHisOwn } from "../../agent-service-reads/wake-policy";
import { isAutoSignInOn } from "../../core/settings";
import { text } from "../../host/connector/connector-http";
import { callAutoSignIn } from "../../host/site-sign-in/signed-in-site-call";
import { signInNeedOf } from "../../memory/asks/needs";
import { agentQuestionVersionOf } from "../../memory/needs-owner/owner-request-model";
import type { OwnerRequestSubmission } from "../../memory/owner-requests/request-submission";
import { readSubmittedRequestById } from "../../memory/owner-requests/submitted-requests";
import { activeTurnOf } from "../agent-turns/active-turns";
import { admissionOf } from "../runtimes/agent-tool-port-requests";
import { activeTurnCredentialOf } from "../runtimes/session-tool-credentials";
import type { AgentService } from "../store/agent-service-writes";

// Turn provenance check for unattended 1Password sign-in (`plan/2027-01-02-life-signs-in-by-itself.md` Decision 3):
// evaluated when a worker submits a new read-only `signin` card, and again before typing.

/** Why turn `turn` on assignment `s` may not trigger automatic sign-in now, or undefined when every requirement holds. */
export async function autoSignInTurnProblemNow(
  agentService: AgentService,
  s: Pick<
    AssignmentRow,
    "agent_id" | "closed_at" | "id" | "matter_id" | "opened_by"
  >,
  turn: Pick<TurnRow, "id"> | null | undefined
): Promise<string | undefined> {
  if (!turn) {
    return "no active worker turn.";
  }
  const active = activeTurnOf(agentService.db, turn.id);
  if (active === undefined) {
    return "the turn is not tracked in this process.";
  }
  const liveTurn = turnOf(agentService.db, turn.id);
  if (!liveTurn || liveTurn.ended_at !== null) {
    return "the turn is no longer running.";
  }
  if (liveTurn.assignment_id !== s.id || liveTurn.agent_id !== s.agent_id) {
    return "the turn does not belong to this assignment.";
  }
  const liveAssignment = assignmentOf(agentService.db, s.id);
  if (!liveAssignment || liveAssignment.closed_at !== null) {
    return "this assignment is closed.";
  }
  const cred = activeTurnCredentialOf(agentService.db, turn.id);
  if (cred?.power !== "full") {
    return "automatic sign-in requires a full-power turn credential.";
  }
  if (
    (await readAssignmentPower(agentService.db, liveAssignment, [])) !== "full"
  ) {
    return "automatic sign-in requires a full-power assignment.";
  }
  if ((active.steeredFacts?.size ?? 0) > 0) {
    return "another assignment's wake was steered into this turn.";
  }
  const rows = agentService.db
    .query<
      { name: string | null; payload: string | null; ref: string },
      [string, number]
    >(
      `select i.ref, e.name, e.payload
       from turn_input i
       left join event e
         on e.assignment_id = ?1 and ${eventRefOf("e")} = i.ref
       where i.turn_id = ?2 and i.source = 'event'`
    )
    .all(s.id, turn.id);
  if (rows.length === 0) {
    if (liveTurn.cause !== "deadline") {
      return `a wake with no event may sign in automatically only on a deadline wake (this wake's cause is ${liveTurn.cause}).`;
    }
    if (liveAssignment.opened_by !== "owner") {
      return "a deadline wake may sign in automatically only on work the owner opened.";
    }
    return undefined;
  }
  for (const row of rows) {
    if (row.name === null || row.payload === null) {
      return "an event handed to this turn could not be verified.";
    }
    if (!isHisOwn({ name: row.name, payload: row.payload })) {
      return "a non-owner event reached this turn.";
    }
  }
  return undefined;
}

/** Whether a worker's submitted request is a brand-new read-only `signin` card eligible for automatic sign-in. */
export function isNewReadOnlySignInAsk(ask: OwnerRequestSubmission): boolean {
  if ("keep" in ask || "withdraw" in ask || "typed" in ask) {
    return false;
  }
  if (ask.revises !== undefined) {
    return false;
  }
  const need = signInNeedOf(ask.needs);
  return need !== undefined && need.interactive !== true;
}

const AutoSignInCheckBody = z
  .object({
    assignmentId: z.string().min(1),
    turnId: z.number().int().positive(),
  })
  .strict();

/**
 * Loopback route (`POST /auto-sign-in/check`, behind `localKey()`) called by the gateway right before automatic
 * sign-in types a password, so live in-process turn provenance (`activeTurnOf`, `steeredFacts`, `turn_input`,
 * credential and assignment power) is re-checked across processes.
 */
export async function autoSignInCheckFetch(
  agentService: AgentService,
  req: Request
): Promise<Response> {
  const denied = await admissionOf()(req);
  if (denied) {
    return denied;
  }
  if (req.method !== "POST") {
    return text("method not allowed", 405);
  }
  const parsed = AutoSignInCheckBody.safeParse(
    await req.json().catch(() => null)
  );
  if (!parsed.success) {
    return text("not an auto sign-in check", 400);
  }
  const assignment = assignmentOf(agentService.db, parsed.data.assignmentId);
  if (!assignment) {
    return Response.json({ ok: false, why: "assignment not found." });
  }
  const why = await autoSignInTurnProblemNow(agentService, assignment, {
    id: parsed.data.turnId,
  });
  return why === undefined
    ? Response.json({ ok: true })
    : Response.json({ ok: false, why });
}

/**
 * Attempts one automatic 1Password sign-in after a worker submits a new read-only `signin` card.
 * Never throws: any refusal, mismatch, or gateway error leaves the card open for the owner.
 */
export async function maybeAutoSignInAfterSubmit(
  agentService: AgentService,
  s: AssignmentRow,
  turn: Pick<TurnRow, "id"> | null | undefined,
  ask: OwnerRequestSubmission,
  submitted: Record<string, unknown>,
  runAuto: typeof callAutoSignIn = callAutoSignIn
): Promise<Record<string, unknown>> {
  if (
    !isAutoSignInOn() ||
    !isNewReadOnlySignInAsk(ask) ||
    submitted.alreadyAsked === true ||
    typeof submitted.id !== "string" ||
    !turn
  ) {
    return submitted;
  }
  if ((await autoSignInTurnProblemNow(agentService, s, turn)) !== undefined) {
    return submitted;
  }
  const stored = readSubmittedRequestById(submitted.id);
  if (stored === undefined || stored.answer !== undefined) {
    return submitted;
  }
  const cardVersion = agentQuestionVersionOf(stored);
  try {
    const result = await runAuto({
      assignmentId: s.id,
      cardVersion,
      ref: submitted.id,
      turnId: turn.id,
    });
    if (result.outcome === "signedIn") {
      return { ...submitted, signedIn: true };
    }
    if (result.outcome === "codeNeeded" || result.outcome === "captchaNeeded") {
      return { ...submitted, waitingForOwner: result.outcome };
    }
    return submitted;
  } catch {
    return submitted;
  }
}
