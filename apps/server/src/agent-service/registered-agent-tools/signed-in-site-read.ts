import type {
  AssignmentRow,
  TurnRow,
} from "../../agent-service-reads/agent-service-read";
import { readAssignmentPower } from "../../agent-service-reads/assignment-power";
import { notDone } from "../../core/refused";
import type { SiteAct } from "../../host/site-sign-in/signed-in-page";
import { callSignedInSite } from "../../host/site-sign-in/signed-in-site-call";
import { isSignedInBy } from "../../memory/owner-requests/requests-for-owner";
import { isPendingOrHeld } from "../../memory/owner-requests/submitted-request-state";
import { readSubmittedRequestById } from "../../memory/owner-requests/submitted-requests";
import { assignmentRequestsOf } from "../owner-requests/owner-request-asks";
import type { AgentService } from "../store/agent-service-writes";

// A worker's use of the site he signed into for its card (the Vault plan): only inside a live Life turn on the card's
// own assignment, open and at full power now, and only while his answer to the card is its `signsIn` option. Interactive
// actions (`actOnSignedInSiteInTurn`) also require the stored card's `signin` need to declare `interactive: true`. The
// browser stays in the gateway (`readSignedInSite`), which checks the card again; the worker gets what the page shows or
// a saved file, never a password, a code, a cookie or the browser. With no card, a site he chose to stay signed in to
// (`readKeptSite`), by the same turn at full power; the gateway checks that use on its own.

/** The turn a call came in: its agent and assignment, none outside a Life turn. */
type TurnOf = Pick<TurnRow, "agent_id" | "assignment_id"> | null | undefined;

/** What the worker asked: read its card's page as it is, `open` a page or `save` a file of the site; with no card, of a site he is kept signed in to. */
interface SiteReadArgs {
  checkKept?: string | undefined;
  account?: string | undefined;
  open?: string | undefined;
  requestId?: string | undefined;
  save?: string | undefined;
}

/** One bounded interactive action on an interactive sign-in card's browser. */
interface SiteActArgs {
  act: SiteAct;
  requestId: string;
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

/** Checks turn, assignment ownership, and signed-in answer; returns the stored card. */
const signedInCardOf = async (
  db: AgentService["db"],
  s: AssignmentRow,
  turn: TurnOf,
  requestId: string
) => {
  const problem = await turnProblemOf(db, s, turn);
  if (problem !== undefined) {
    throw notDone(problem);
  }
  const asked = readSubmittedRequestById(requestId);
  const [card] = assignmentRequestsOf(db, s, asked ? [asked] : []);
  if (card === undefined) {
    throw notDone(`${requestId} is not one of this assignment's requests.`);
  }
  if (card.answer === undefined && !isPendingOrHeld(card)) {
    throw notDone(
      `${requestId} is closed without a sign-in. Stop waiting and report that access was not granted.`
    );
  }
  if (card.answer === undefined) {
    throw notDone(
      `${requestId} is not answered with its sign-in: wait for the owner to finish this card. Do not start another sign-in.`
    );
  }
  if (!isSignedInBy(card.answer, card.options)) {
    throw notDone(
      `${requestId} is not answered with its sign-in: the owner declined or undid access. Stop using this session.`
    );
  }
  return card;
};

/** Uses the site he signed into for card `requestId` of assignment `s`, or with none a sign-in he keeps, on turn `turn`. */
const readSignedInSiteInTurn = async (
  { db }: AgentService,
  s: AssignmentRow,
  turn: TurnOf,
  { account, checkKept, open, requestId, save }: SiteReadArgs,
  call: (
    use: Parameters<typeof callSignedInSite>[0]
  ) => Promise<Record<string, unknown>> = callSignedInSite
): Promise<Record<string, unknown>> => {
  if (
    checkKept !== undefined &&
    (requestId !== undefined ||
      account !== undefined ||
      open !== undefined ||
      save !== undefined)
  )
    throw notDone("Give checkKept alone.");
  if (open !== undefined && save !== undefined) {
    throw notDone("open or save, not both.");
  }
  if (requestId === undefined) {
    const problem = await turnProblemOf(db, s, turn);
    if (problem !== undefined) {
      throw notDone(problem);
    }
    if (checkKept !== undefined)
      return await call({ assignment: s.id, checkKept });
    if (open === undefined && save === undefined) {
      throw notDone("without `requestId`, give `open` or `save`.");
    }
    return await call({ account, assignment: s.id, open, save });
  }
  await signedInCardOf(db, s, turn, requestId);
  return await call({ open, ref: requestId, save });
};

/** Runs one bounded interactive action on the site he signed into for an `interactive: true` card. */
const actOnSignedInSiteInTurn = async (
  { db }: AgentService,
  s: AssignmentRow,
  turn: TurnOf,
  { act, requestId }: SiteActArgs,
  call: (
    use: Parameters<typeof callSignedInSite>[0]
  ) => Promise<Record<string, unknown>> = callSignedInSite
): Promise<Record<string, unknown>> => {
  const card = await signedInCardOf(db, s, turn, requestId);
  const isInteractive =
    card.needs?.some((n) => n.kind === "signin" && n.interactive === true) ===
    true;
  if (!isInteractive) {
    throw notDone(
      `${requestId} is a read-only sign-in card: acting requires an interactive sign-in card.`
    );
  }
  return await call({ act, ref: requestId });
};

export type { SiteActArgs, SiteReadArgs };
export { actOnSignedInSiteInTurn, readSignedInSiteInTurn };
