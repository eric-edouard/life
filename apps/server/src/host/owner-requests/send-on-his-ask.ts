// Send on his ask (the owner's ruling of 21 Dec 2026, "let's make use judgment the default and ship it"): the main
// session's own card, asked on his explicit ask to send it, is answered at once on its one outgoing option through the
// one answer door (`answerWithResult`, `via: "ask"`), so every check of a send still holds. Only the main session's
// caller hands it out (`agentToolCallerOf`); the model judges whether he would expect it to just go, code refuses where
// he said to always ask, and anywhere Life can't tell exactly who it goes to.

import { clock, iso, MIN } from "../../core/clock";
import { isSendable } from "../../memory/asks/draft";
import { effectOf, instructionsNow } from "../../memory/matters/instructions";
import { readMergedInto } from "../../memory/matters/matter-index-reads";
import { recordDeliveredIfPending } from "../../memory/needs-owner/answer-owner-request";
import {
  DELETED_HELD,
  LIVE_VOICE_HELD,
  PARTLY_UNCONFIRMED,
  TURNED_AWAY,
} from "../../memory/owner-requests/owner-request-delivery";
import {
  requestInstructionsOf,
  withDraftPerson,
} from "../../memory/owner-requests/owner-request-problems";
import { hasOptionMarkWhere } from "../../memory/owner-requests/request-submission";
import { draftPersonOf } from "../../memory/owner-requests/requests-for-owner";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import {
  readAll,
  stateOf,
} from "../../memory/owner-requests/submitted-request-state";
import { readSubmittedRequestById } from "../../memory/owner-requests/submitted-requests";
import type { People } from "../../memory/people/read-people";
import { readPeople } from "../../memory/people/read-people";
import { readOpenRequestForOwner } from "../open-requests/open-requests";
import { answerWithResult } from "./answer-result";
import { readOwnerRequestResult } from "./answer-result-view";

/** The answer door's call (`answerWithResult`): who called and how its steps are reported. */
type AnswerCall = Parameters<typeof answerWithResult>[2];

/** Not answered at once: the card stays open for his Send, and the session tells him why. */
const held = (why: string) => ({ answered: false as const, why });

/**
 * Why card `d`, just asked by the main session on his ask, is not sent at once, else its one outgoing option: one plain
 * draft into one chat, a recipient Life knows for sure (a 1:1 chat's or a mail's one person; a group by its chat), and
 * no `ask-before-send` of his deciding over it (`effectOf`, narrower and later wins).
 */
export function sendNowProblemOf(
  d: Omit<SubmittedRequestForOwner, "state">,
  people: Pick<People, "isGuess" | "resolve">
): { why: string } | { option: string } {
  const draft = d.draft ?? undefined;
  if (stateOf(d, clock()) !== "open" || !isSendable(draft)) {
    return { why: "this card has no draft Life can send from this Mac now." };
  }
  if (draft.replacesMessage !== undefined)
    return {
      why: "Every edit needs approval on the card in Life on his phone.",
    };
  if (d.reviewFiles !== undefined && d.reviewFiles.length > 0) {
    return {
      why: "Every proof-bound request needs approval on the card after inspecting its review files.",
    };
  }
  const outgoing = d.options.filter((o) => o.outgoing);
  const [only] = outgoing;
  if (
    outgoing.length !== 1 ||
    only === undefined ||
    hasOptionMarkWhere([only], (rule) => !rule.allowsAutoSend)
  ) {
    return {
      why: "only a card whose one outgoing option just sends its draft is sent at once.",
    };
  }
  if (draft.cc !== undefined) {
    return { why: "a mail to several people waits for his Send." };
  }
  const person = draftPersonOf(people, draft);
  if (draft.people === undefined) {
    if (person === null || person === "") {
      return {
        why: `Life can't tell for sure who "${draft.to}" is: he confirms on the card.`,
      };
    }
    if (people.isGuess(person)) {
      return {
        why: `Life only guesses who "${draft.to}" is: he confirms on the card.`,
      };
    }
  }
  const inForce = requestInstructionsOf(
    withDraftPerson(people, { draft, matter: d.matter })
  );
  if (effectOf(inForce, "send-on-ask", "ask-before-send") === false) {
    return {
      why: "he asked to approve each message here himself (Always ask before sending).",
    };
  }
  return { option: only.id };
}

/**
 * Where the main session's card `id`, asked earlier in its turn, stands: his answer's or its send's outcome (a `not sent:`
 * too), its withdrawal, or only that it is open. What a retry of the same draft reads: nothing is asked or sent for it.
 */
async function readAskedOutcome(id: string) {
  const d = readSubmittedRequestById(id);
  return {
    alreadyAsked: true as const,
    state: d?.state,
    ...(d && (d.answer || d.schedule || (d.voided ?? []).length > 0)
      ? await readOwnerRequestResult(d, id)
      : {}),
    ...(d?.withdrawn
      ? { replacedBy: d.withdrawn.replacedBy, withdrawn: d.withdrawn.why }
      : {}),
    why: `you already asked this exact draft in this turn as ${id}: nothing new was asked or sent. While it is open, \`revises: "${id}"\` replaces it.`,
  };
}

/**
 * A card submit of the main session's, answered: a new card as asked, or, for a draft its turn already asked
 * (`isAlreadyAsked`), that card and where it stands. With `isSend`, a retried card still open and never handed to its
 * network (never tried, or only held at its turn, `TURNED_AWAY`, before `send-started`) is left to `sendCardOnHisAsk`.
 */
export async function withAskedOutcomeOf<
  T extends { id: string; isAlreadyAsked?: true },
>({ isAlreadyAsked, ...asked }: T, isSend = false) {
  if (!isAlreadyAsked) {
    return { asked, isNew: true, isSendable: isSend };
  }
  const outcome = await readAskedOutcome(asked.id);
  const d = readAll().get(asked.id);
  return isSend &&
    outcome.state === "open" &&
    (d?.voided ?? []).every(
      (v) =>
        v.notSent?.error === `not sent: ${TURNED_AWAY}` ||
        v.notSent?.error === `not sent: ${PARTLY_UNCONFIRMED}` ||
        v.notSent?.error === `not sent: ${DELETED_HELD}` ||
        v.notSent?.error === `not sent: ${LIVE_VOICE_HELD}`
    )
    ? { asked, isNew: false, isSendable: true }
    : { asked: { ...asked, ...outcome }, isNew: false, isSendable: false };
}

/**
 * Sends the main session's card `asked` at once on his ask (`via: "ask"`), or says why it waits for his Send instead
 * (`sendNowProblemOf`). The send's own checks then run as on his tap.
 */
export async function sendCardOnHisAsk(
  asked: { id: string },
  call: AnswerCall,
  readPeopleNow: () => Promise<Pick<People, "isGuess" | "resolve">> = readPeople
) {
  const d = readAll().get(asked.id);
  if (!d) {
    return held("the card was not kept.");
  }
  const problem = sendNowProblemOf(d, await readPeopleNow());
  if ("why" in problem) {
    return held(problem.why);
  }
  // The card as the answer door reads it (the open requests'), so the version it checks is the one named, and its `confirm`
  // (a recipient Life only guesses, `withDraftConfirms`) holds it for him too.
  const open = await readOpenRequestForOwner(asked.id);
  if (open.confirm.length > 0) {
    return held(
      `Life only guesses who "${d.draft?.to ?? ""}" is: he confirms on the card.`
    );
  }
  const { cardVersion } = open;
  // Read after the version: an edit of his before it is seen here, one after it fails the answer door's version check.
  if (readAll().get(asked.id)?.handEditedAt !== undefined) {
    return held(
      `he edited ${asked.id} by hand: those words wait for his own Send. If he asked for other words, replace it with \`revises: "${asked.id}"\`.`
    );
  }
  const why = call.heldNow?.();
  if (why !== undefined) {
    return held(
      `${why} If a newer ask of his says to send it, quote that ask whole in \`said\`.`
    );
  }
  // Its outcome (`send`: sent, `not sent:` reopening the card, or `may have gone:`) is the answer door's, as on his tap.
  return {
    answered: true as const,
    ...(await answerWithResult(
      asked.id,
      { cardVersion, options: [problem.option] },
      call,
      "ask"
    )),
  };
}

/** Turn-level facts for a worker's unattended scheduled send (`sendCardOnStandingGrant`). */
export interface StandingSendContext {
  /** Canonical matter id of the worker's assignment. */
  matterId: string | undefined;
  /** Re-evaluated before answering and again at `send-started` (`heldNow`): why this turn is not a clean deadline wake. */
  turnProblemNow: () => string | undefined;
  /** ISO instant when this turn started, to detect any prior standing send under the same grant in this turn from stored lines. */
  turnStartedAt: string | undefined;
}

/** Why a draft is not a plain new text message for an unattended scheduled send; undefined when it is. */
function standingDraftProblemOf(
  draft: NonNullable<SubmittedRequestForOwner["draft"]>
): string | undefined {
  if ((draft.files?.length ?? 0) > 0) {
    return "files are not allowed in unattended scheduled sends: the card waits for his Send.";
  }
  if (draft.cc !== undefined) {
    return "a mail with `cc` is not allowed in unattended scheduled sends: the card waits for his Send.";
  }
  if (draft.replacesMessage !== undefined) {
    return "message edits are not allowed in unattended scheduled sends: the card waits for his Send.";
  }
  if (draft.reaction !== undefined) {
    return "reactions are not allowed in unattended scheduled sends: the card waits for his Send.";
  }
  if (draft.forwards !== undefined) {
    return "forwards are not allowed in unattended scheduled sends: the card waits for his Send.";
  }
  if ((draft.mentions?.length ?? 0) > 0) {
    return "mentions are not allowed in unattended scheduled sends: the card waits for his Send.";
  }
  return undefined;
}

/** Whether any stored card (other than `excludeCardId`) already sent under `grantId` in the turn starting at `turnStartedAt`. */
function hasSentUnderGrantInTurn(
  grantId: string,
  turnStartedAt: string,
  excludeCardId?: string
): boolean {
  const startMs = Date.parse(turnStartedAt);
  for (const card of readAll().values()) {
    if (card.id === excludeCardId) {
      continue;
    }
    const answers = [
      ...(card.answer ? [card.answer] : []),
      ...(card.voided ?? [])
        .filter((v) => v.undone !== undefined)
        .map((v) => v.answer),
    ];
    if (
      answers.some(
        (a) =>
          a.via === "standing" &&
          a.grant === grantId &&
          Date.parse(a.at) >= startMs
      )
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Checks all six standing-send conditions (2a–2f) against live state. Used both before answering and again at
 * `send-started` (`heldNow`). Evaluates `ask-before-send` on its own pair (`send-on-ask` / `ask-before-send`)
 * independently of finding the `send-on-schedule` grant so a newer matter grant never outranks an earlier refusal.
 */
export function standingSendProblemOf(
  d: Omit<SubmittedRequestForOwner, "state">,
  ctx: StandingSendContext,
  people: Pick<People, "isGuess" | "resolve">,
  excludeCardId?: string
): { why: string } | { grant: string; option: string } {
  const now = clock();
  // 2f (includes 2e `ask-before-send` evaluated on its own pair via `effectOf(inForce, "send-on-ask", "ask-before-send")`).
  const base =
    excludeCardId === undefined
      ? sendNowProblemOf(d, people)
      : (() => {
          const draft = d.draft ?? undefined;
          if (!isSendable(draft)) {
            return {
              why: "this card has no draft Life can send from this Mac now.",
            };
          }
          const inForce = requestInstructionsOf(
            withDraftPerson(people, { draft, matter: d.matter }),
            now
          );
          if (effectOf(inForce, "send-on-ask", "ask-before-send") === false) {
            return {
              why: "he asked to approve each message here himself (Always ask before sending).",
            };
          }
          const only = d.options.find((o) => o.outgoing);
          return only
            ? { option: only.id }
            : { why: "this card has no single outgoing send option." };
        })();
  if ("why" in base) {
    return base;
  }
  const draft = d.draft;
  if (!draft) {
    return { why: "this card has no draft Life can send from this Mac now." };
  }
  if (d.sendAt !== undefined) {
    return {
      why: "a standing scheduled send goes at this wake, never at a `sendAt`: the card waits for his Send.",
    };
  }
  // 2d: plain new text message only.
  const draftWhy = standingDraftProblemOf(draft);
  if (draftWhy !== undefined) {
    return { why: draftWhy };
  }
  // 2a: live `send-on-schedule` grant on the assignment's own matter naming exactly the draft's resolved channel and chat.
  if (ctx.matterId === undefined || ctx.matterId === "") {
    return {
      why: "standing scheduled sends require a matter with a live send-on-schedule permission.",
    };
  }
  const matterNow = readMergedInto();
  const cardMatter =
    d.matter !== undefined && d.matter !== "" ? matterNow(d.matter) : undefined;
  if (cardMatter !== ctx.matterId) {
    return {
      why: "the card's matter does not match this assignment's matter.",
    };
  }
  const targetChat = draft.chat ?? draft.to;
  const grant = instructionsNow(now).find(
    (i) =>
      i.effect?.kind === "send-on-schedule" &&
      i.effect.about === `matter:${ctx.matterId}` &&
      i.effect.into?.channel === draft.channel &&
      i.effect.into?.chat === targetChat
  );
  if (grant === undefined) {
    return {
      why: "no live send-on-schedule permission covers this matter and chat.",
    };
  }
  // 2b: clean scheduled deadline wake at full power, zero event rows in turn_input, zero sibling steers.
  const turnWhy = ctx.turnProblemNow();
  if (turnWhy !== undefined) {
    return { why: turnWhy };
  }
  // 2c: at most one message sent under this grant in this turn, told from stored lines so it survives a restart.
  if (
    ctx.turnStartedAt === undefined ||
    hasSentUnderGrantInTurn(grant.id, ctx.turnStartedAt, excludeCardId)
  ) {
    return {
      why: "a message was already sent under this standing permission in this scheduled wake.",
    };
  }
  return { grant: grant.id, option: base.option };
}

/**
 * Sends a worker's card `asked` under a live `send-on-schedule` standing grant (`via: "standing"`, recording the
 * grant's `ins_…` id), or leaves the card open for his Send with the reason. Re-checks all six conditions right before
 * `send-started` through `heldNow`.
 */
export async function sendCardOnStandingGrant(
  asked: { id: string },
  ctx: StandingSendContext,
  call: AnswerCall,
  readPeopleNow: () => Promise<
    Pick<People, "isGuess" | "resolve">
  > = readPeople,
  onSent?: (d: Omit<SubmittedRequestForOwner, "state">) => void
) {
  const d = readAll().get(asked.id);
  if (!d) {
    return held("the card was not kept.");
  }
  const people = await readPeopleNow();
  const check = standingSendProblemOf(d, ctx, people);
  if ("why" in check) {
    return held(check.why);
  }
  if (d.handEditedAt !== undefined) {
    return held(
      `he edited ${asked.id} by hand: those words wait for his own Send.`
    );
  }
  // In his open requests from now, its push held while it goes: sent, it is answered and never pushes; refused, held or
  // cut by a restart, the hold ends and the gate decides its push like any card's.
  const askedAt = clock();
  await recordDeliveredIfPending(
    asked.id,
    {
      rules: ["standing_send"],
      until: iso(askedAt.getTime() + MIN),
      verdict: "hold",
    },
    askedAt
  );
  const open = await readOpenRequestForOwner(asked.id);
  if (open.confirm.length > 0) {
    return held(
      `Life only guesses who "${d.draft?.to ?? ""}" is: he confirms on the card.`
    );
  }
  const heldNow = () => {
    const live = readAll().get(asked.id);
    if (!live) {
      return "the card was not kept.";
    }
    const recheck = standingSendProblemOf(live, ctx, people, asked.id);
    if ("why" in recheck) {
      return recheck.why;
    }
    if (recheck.grant !== check.grant) {
      return "the standing send permission changed before sending.";
    }
    return call.heldNow?.();
  };
  const result = await answerWithResult(
    asked.id,
    { cardVersion: open.cardVersion, options: [check.option] },
    { ...call, grant: check.grant, heldNow },
    "standing"
  );
  const sendState =
    typeof result.send === "object" &&
    result.send !== null &&
    "state" in result.send
      ? result.send.state
      : undefined;
  if (sendState === "not_sent") {
    // He expected it to go by itself: he hears now, whatever `push` its worker asked for.
    await recordDeliveredIfPending(
      asked.id,
      { rules: ["standing_send_failed"], verdict: "deliver" },
      clock()
    );
  } else if (sendState === "sent" || sendState === "may_have_gone") {
    onSent?.(d);
  }
  return { answered: true as const, grant: check.grant, ...result };
}
