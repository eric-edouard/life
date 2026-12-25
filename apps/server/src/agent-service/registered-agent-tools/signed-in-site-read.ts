import type {
  AssignmentRow,
  TurnRow,
} from "../../agent-service-reads/agent-service-read";
import { readAssignmentPower } from "../../agent-service-reads/assignment-power";
import { notDone } from "../../core/refused";
import { callSignedInSite } from "../../host/site-sign-in/signed-in-site-call";
import { isSignedInBy } from "../../memory/owner-requests/requests-for-owner";
import { readSubmittedRequestById } from "../../memory/owner-requests/submitted-requests";
import { assignmentRequestsOf } from "../owner-requests/owner-request-asks";
import type { AgentService } from "../store/agent-service-writes";

// A worker's use of the site he signed into for its card (the Vault plan, PR C): only inside a live Life turn on the
// card's own assignment, open and at full power now, and only while his answer to the card is its `signsIn` option. The
// browser stays in the gateway (`readSignedInSite`), which checks the card again; the worker gets what the page shows or a
// saved file, never a password, a code, a cookie or the browser.

/** The turn a call came in: its agent and assignment, none outside a Life turn. */
type TurnOf = Pick<TurnRow, "agent_id" | "assignment_id"> | null | undefined;

/** What the worker asked: read the page as it is, `open` a page of the card's site, or `save` a file of it. */
interface SiteReadArgs {
  open?: string | undefined;
  requestId: string;
  save?: string | undefined;
}

/** Why turn `turn` on assignment `s` may not use a signed-in site, or undefined. */
const turnProblemOf = async (
  db: AgentService["db"],
  s: Pick<
    AssignmentRow,
    "agent_id" | "closed_at" | "id" | "matter_id" | "opened_by"
  >,
  turn: TurnOf
): Promise<string | undefined> => {
  if (
    turn === undefined ||
    turn === null ||
    turn.assignment_id !== s.id ||
    turn.agent_id !== s.agent_id
  ) {
    return "a signed-in site is used only inside a Life turn on its card's own assignment.";
  }
  if (s.closed_at !== null) {
    return "this assignment is closed.";
  }
  return (await readAssignmentPower(db, s)) === "full"
    ? undefined
    : "this work is read-only: a stranger's words started it.";
};

/** Uses the site he signed into for card `requestId` of assignment `s`, on turn `turn`. */
const readSignedInSiteInTurn = async (
  { db }: AgentService,
  s: AssignmentRow,
  turn: TurnOf,
  { open, requestId, save }: SiteReadArgs,
  call: (
    use: Parameters<typeof callSignedInSite>[0]
  ) => Promise<Record<string, unknown>> = callSignedInSite
): Promise<Record<string, unknown>> => {
  if (open !== undefined && save !== undefined) {
    throw notDone("open or save, not both.");
  }
  const problem = await turnProblemOf(db, s, turn);
  if (problem !== undefined) {
    throw notDone(problem);
  }
  const asked = readSubmittedRequestById(requestId);
  const [card] = assignmentRequestsOf(db, s, asked ? [asked] : []);
  if (card === undefined) {
    throw notDone(`${requestId} is not one of this assignment's requests.`);
  }
  if (card.answer === undefined || !isSignedInBy(card.answer, card.options)) {
    throw notDone(
      `${requestId} is not answered with its sign-in: he has not signed in, or he declined or undid it.`
    );
  }
  return await call({ open, ref: requestId, save });
};

export type { SiteReadArgs };
export { readSignedInSiteInTurn };
