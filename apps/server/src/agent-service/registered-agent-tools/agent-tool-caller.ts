import type { z } from "zod";

import type {
  AgentRow,
  AssignmentRow,
  openTurn,
} from "../../agent-service-reads/agent-service-read";
import { agentOf, turnOf } from "../../agent-service-reads/agent-service-read";
import { readAssignmentPower } from "../../agent-service-reads/assignment-power";
import { agentInRole } from "../../agent-service-reads/assignment-reads";
import {
  askIdsReceivedBy,
  forwardedOwnerAskOrNone,
  isAssistantEntry,
  isPressEntry,
  isTappedEntry,
} from "../../agent-service-reads/forwarded-ask-reads";
import { shortNameOf } from "../../agent-service-reads/move-read";
import { hasEventInput } from "../../agent-service-reads/turn-event-reads";
import { clock } from "../../core/clock";
import { AGENT_SERVICE_ID, OWNER_ASKER } from "../../core/life-names";
import { notDone } from "../../core/refused";
import type { Caller } from "../../host/connector/tool-call";
import type { WriteCaller } from "../../host/http/tools/shared-write";
import { requestSubmitterOf } from "../../host/http/tools/submit-request-for-owner";
import { FACE_ID_INLINE_GRACE_MS } from "../../host/owner-requests/face-id-check";
import {
  sendCardOnHisAsk,
  sendCardOnStandingGrant,
  standingSendProblemOf,
  withAskedOutcomeOf,
} from "../../host/owner-requests/send-on-his-ask";
import { readMergedInto } from "../../memory/matters/matter-index-reads";
import { agentQuestionVersionOf } from "../../memory/needs-owner/owner-request-model";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import type { OwnerRequestSubmission } from "../../memory/owner-requests/request-submission";
import { askedOrRecentMailWarningOf } from "../../memory/owner-requests/requests-for-owner";
import { readSubmittedRequestById } from "../../memory/owner-requests/submitted-requests";
import { readPeople } from "../../memory/people/read-people";
import { locate } from "../../memory/units/quote-check";
import { activeTurnOf } from "../agent-turns/active-turns";
import {
  askCardInTurn,
  askLifeRefOf,
  changedOn,
  faceIdInAppOf,
  hisWordsEntryOf,
  hisWordsIn,
  hisWordsOfThisTurn,
  isAssistantConsentIn,
  isSpokenWords,
  keepAct,
  sendHoldOf,
  toldAskRefOf,
} from "../main-session/main-session-turn-state";
import { submitAgentRequest } from "../owner-requests/owner-request-asks";
import { resolveReviewFilesForTurn } from "../owner-requests/owner-request-review-files";
import { activeTurnCredentialOf } from "../runtimes/session-tool-credentials";
import type { AgentService } from "../store/agent-service-writes";
import { maybeAutoSignInAfterSubmit } from "./auto-sign-in-turn";
import {
  agentToolCapabilitiesOf,
  agentToolRoleOf,
} from "./registered-agent-tool";

/**
 * His words a worker's write rests on: `said`, a verbatim quote of an ask handed to its assignment `s`, newest first, with
 * that ask and the thread entry it came from. Only what it may read counts (`readForwardedOwnerAsk`), and only from his
 * thread: `assignment.said` can be a goal Life wrote. `consent` never rests on words he only tapped, and a pendant press
 * standing order never counts for `consent` or `quote`.
 */
const toldWordsOf = (
  { db }: AgentService,
  s: Pick<AssignmentRow, "id">,
  said: string | undefined,
  mode?: "act" | "consent" | "quote"
): { ask: string; entry: number; verbatim: string } => {
  const quote = (said ?? "").trim();
  let hasWords = false;
  let isTapped = false;
  let isPress = false;
  for (const ask of askIdsReceivedBy(db, s.id)) {
    const told = forwardedOwnerAskOrNone(db, s, ask);
    if (told?.entry === undefined) {
      continue;
    }
    hasWords = true;
    const found = quote ? locate(quote, [told.words]) : null;
    if (!found) {
      continue;
    }
    if (mode === "consent" && isTappedEntry(db, told.entry)) {
      isTapped = true;
    } else if (
      (mode === "consent" || mode === "quote") &&
      isPressEntry(db, told.entry)
    ) {
      isPress = true;
    } else {
      return { ask, entry: told.entry, verbatim: found.verbatim };
    }
  }
  if (isPress) {
    throw notDone(
      mode === "consent"
        ? "a pendant press approves no deletion. Quote where he asked for it in his own words."
        : "a pendant press standing order is never saved as words he said. Quote his own words."
    );
  }
  if (isTapped) {
    throw notDone(
      "he only tapped these words, which Life wrote: they approve no deletion. Quote where he asked for it in his own words."
    );
  }
  throw notDone(
    hasWords
      ? "quote his words from this assignment in `said`: they are what this change rests on."
      : "this assignment holds no words of his: only work he gave you in his words can change this."
  );
};

/**
 * Who calls a registered agent tool (`WriteCaller`), resolved once per call: agent `a` on assignment `s`, in its agent service turn `turn`
 * (none outside one). The main session acts on his words of its turn, a worker on his words handed to it (`toldWordsOf`); the main session's acts are
 * kept as the main session's answer (`keepAct`). The agent tool server reports no step of a call: its agent reads the answer alone.
 */
export function agentToolCallerOf(
  agentService: AgentService,
  a: AgentRow | null,
  s: AssignmentRow,
  turn: ReturnType<typeof openTurn> | undefined,
  call: Caller,
  power?: "full" | "reads"
): WriteCaller {
  const can = agentToolCapabilitiesOf(a);
  const { word } = can;
  const hisWords = (
    said: string | undefined,
    mode?: "act" | "consent" | "quote"
  ): string =>
    word === "his"
      ? hisWordsIn(agentService, turn?.id, said ?? "", mode)
      : toldWordsOf(agentService, s, said, mode).verbatim;
  const isSpoken = (said: string): boolean =>
    isSpokenWords(agentService, turn?.id, said);
  const acted: WriteCaller["acted"] = (act) => {
    if (turn) {
      keepAct(agentService, turn.id, act);
    }
  };
  // The main session's card, asked as his own: what it replaces is said by how he asked it, never by the session.
  const askHisCard = (
    { changed, ...ask }: z.infer<typeof OwnerRequestSubmission>,
    cards: Map<string, string>,
    more: { silent?: true; requestId?: string } = {}
  ) =>
    submitOwnerRequest(
      OWNER_ASKER,
      {
        ...ask,
        changed: changedOn(
          agentService,
          turn?.id,
          ask.revises !== undefined
            ? [...(changed ?? []), "edit:words"]
            : changed
        ),
      },
      undefined,
      undefined,
      {
        mainSession: { cards },
        resolveReviewFiles: (files) =>
          resolveReviewFilesForTurn(agentService.db, files, {
            agent: a?.id ?? s.agent_id,
            assignment: s.id,
            isMain: true,
          }),
        ...more,
      }
    );
  return {
    ...call,
    acted,
    agentNameOf: (agent) => {
      const named =
        agent !== null && agent !== undefined && agent !== ""
          ? agentOf(agentService.db, agent)
          : null;
      return named ? shortNameOf(named) : "A new agent";
    },
    ownsFaceIdRequest: (d) =>
      word === "his"
        ? d.asker === OWNER_ASKER && d.agent === undefined
        : d.asker === AGENT_SERVICE_ID && d.agent === s.agent_id,
    submitFaceIdRequest: async (ask, { isInline }) => {
      if (word !== "his") {
        const { id } = await submitAgentRequest(
          agentService,
          s,
          ask,
          undefined,
          { verifiesOwner: true }
        );
        return { id };
      }
      // Typed in his phone's Ask Life: its live answer confirms it inline; the card stays off his thread and unpushed for a grace.
      const inApp = isInline
        ? faceIdInAppOf(agentService, turn?.id)
        : undefined;
      const heldUntil = inApp
        ? new Date(clock().getTime() + FACE_ID_INLINE_GRACE_MS).toISOString()
        : undefined;
      const { id } = await submitOwnerRequest(
        OWNER_ASKER,
        ask,
        undefined,
        undefined,
        {
          verifiesOwner: true,
          ...(heldUntil === undefined ? {} : { faceIdHeldUntil: heldUntil }),
        }
      );
      acted({
        kind: "requestForOwner",
        requestForOwner: id,
      });
      const asked = inApp ? readSubmittedRequestById(id) : undefined;
      if (inApp && asked) {
        inApp(id, agentQuestionVersionOf(asked));
      }
      return heldUntil === undefined ? { id } : { heldUntil, id };
    },
    submitRequestForOwner: requestSubmitterOf({
      addedTo: (asked, settled): Record<string, unknown> => {
        if (word === "his" && !settled && asked.alreadyAsked !== true) {
          acted({
            kind: "requestForOwner",
            requestForOwner: String(asked.id),
          });
        }
        return {};
      },
      ask: (
        ask,
        isRecentMailAcknowledged,
        settled,
        requestId
      ): Promise<Record<string, unknown>> => {
        if (word !== "his") {
          return askedOrRecentMailWarningOf(
            submitAgentRequest(agentService, s, ask, isRecentMailAcknowledged, {
              power,
              requestId,
            })
          ).then((submitted) =>
            maybeAutoSignInAfterSubmit(agentService, s, turn, ask, submitted)
          );
        }
        return askCardInTurn(agentService, turn?.id, async (cards) => {
          if (!settled) {
            return (
              await withAskedOutcomeOf(
                await askHisCard(ask, cards, { requestId })
              )
            ).asked;
          }
          const done = await submitOwnerRequest(OWNER_ASKER, ask);
          // Its own withdrawal ends the retry: the same draft asked again is a new card.
          for (const [draft, id] of cards) {
            if (id === ask.withdraw) {
              cards.delete(draft);
            }
          }
          return done;
        });
      },
    }),
    // The main session alone on his words of this very turn, OR a full-power worker on a clean scheduled deadline wake
    // with a live `send-on-schedule` grant on its assignment's matter and that exact chat.
    ...(word === "his"
      ? {
          hisWordsOfThisTurn: (said: string | undefined) => {
            const words = hisWordsOfThisTurn(agentService, turn?.id, said);
            // What holds one send for his own tap (an unconfirmed voice, a live call, an ask he turned away from, a
            // deletion since) grants none unattended.
            if (
              sendHoldOf(agentService, turn?.id, said ?? "")() !== undefined
            ) {
              throw notDone(
                "Life can't be sure these are his own words as they stand now, so nothing was allowed: he can type it in Ask Life."
              );
            }
            return words;
          },
          sendOnHisAsk: (card, said): Promise<Record<string, unknown>> =>
            askCardInTurn(agentService, turn?.id, async (cards) => {
              hisWordsOfThisTurn(agentService, turn?.id, said);
              const { keep, withdraw, typed, ...ask } = card;
              if (keep !== undefined || withdraw !== undefined || typed) {
                throw notDone(
                  "`sendNow` asks one new card: no `keep`, `withdraw` or `typed`."
                );
              }
              const { asked, isNew, isSendable } = await withAskedOutcomeOf(
                await askHisCard(ask, cards, { silent: true }),
                true
              );
              if (isNew) {
                acted({
                  kind: "requestForOwner",
                  requestForOwner: String(asked.id),
                });
              }
              if (!isSendable) {
                return asked;
              }
              // His Stop while the card was asked holds it for his Send.
              try {
                hisWordsOfThisTurn(agentService, turn?.id, said);
              } catch (error) {
                return {
                  ...asked,
                  answered: false,
                  why: error instanceof Error ? error.message : String(error),
                };
              }
              const heldNow = sendHoldOf(agentService, turn?.id, said ?? "");
              return {
                ...asked,
                ...(await sendCardOnHisAsk(asked, { ...call, heldNow })),
              };
            }),
        }
      : a !== null && agentToolRoleOf(a) === "worker" && power === "full"
        ? {
            sendOnHisAsk: async (card): Promise<Record<string, unknown>> => {
              const { keep, withdraw, typed, ...ask } = card;
              if (keep !== undefined || withdraw !== undefined || typed) {
                throw notDone(
                  "`sendNow` asks one new card: no `keep`, `withdraw` or `typed`."
                );
              }
              const livePower = await readAssignmentPower(
                agentService.db,
                s,
                []
              );
              const matterId =
                s.matter_id !== null && s.matter_id !== ""
                  ? readMergedInto()(s.matter_id)
                  : undefined;
              const turnProblemNow = (): string | undefined => {
                if (!turn) {
                  return "no active scheduled wake turn.";
                }
                const liveTurn = turnOf(agentService.db, turn.id);
                if (!liveTurn || liveTurn.ended_at !== null) {
                  return "the turn is no longer running.";
                }
                if (liveTurn.cause !== "deadline") {
                  return `only a scheduled deadline wake may send without asking (this wake's cause is ${liveTurn.cause}).`;
                }
                const cred = activeTurnCredentialOf(agentService.db, turn.id);
                if (livePower !== "full" || cred?.power !== "full") {
                  return "standing scheduled sends require full power.";
                }
                if (
                  activeTurnOf(agentService.db, turn.id)?.isToolAccessClosed ===
                  true
                ) {
                  return "this turn's tool access is closed, so the card waits for his Send.";
                }
                if (hasEventInput(agentService.db, turn.id)) {
                  return "another event arrived for this wake, so the card waits for his Send.";
                }
                if (
                  (activeTurnOf(agentService.db, turn.id)?.steeredFacts?.size ??
                    0) > 0
                ) {
                  return "another assignment's wake was steered into this turn, so the card waits for his Send.";
                }
                return undefined;
              };
              const ctx = {
                matterId,
                turnProblemNow,
                turnStartedAt: turn?.started_at,
              };
              const people = await readPeople();
              // Its push is held while it goes; one that did not go reaches him once the hold ends (`gateCard`).
              const submitted = await askedOrRecentMailWarningOf(
                submitAgentRequest(agentService, s, ask, undefined, {
                  power,
                  // Only one he let go by itself: any other is asked like every card of a worker's.
                  isStandingSend: (stored) =>
                    !("why" in standingSendProblemOf(stored, ctx, people)),
                })
              );
              if (!("id" in submitted) || typeof submitted.id !== "string") {
                return submitted;
              }
              const sent = await sendCardOnStandingGrant(
                { id: submitted.id },
                ctx,
                call
              );
              return { ...submitted, ...sent };
            },
          }
        : {}),
    askedVia: {
      via: "session",
      why:
        word === "his"
          ? "asked through Ask Life"
          : "asked through Ask Life, done by the agent he gave it to",
    },
    askLifeRefOf: (tool, detail) =>
      word === "his"
        ? askLifeRefOf(agentService, turn?.id, tool, detail)
        : toldAskRefOf(
            toldWordsOf(agentService, s, detail.words).ask,
            tool,
            detail
          ),
    byOf: (said) => ({
      from:
        word === "agent" ? "agent" : isSpoken(said ?? "") ? "spoken" : "typed",
      said: hisWords(said),
    }),
    hisWordsEntryOf: (words) =>
      word === "his"
        ? (hisWordsEntryOf(agentService, turn?.id, words) ?? undefined)
        : toldWordsOf(agentService, s, words).entry,
    hisWords,
    isAssistantWords:
      word === "his"
        ? (words) => isAssistantConsentIn(agentService, turn?.id, words)
        : (words) =>
            isAssistantEntry(
              agentService.db,
              toldWordsOf(agentService, s, words, "consent").entry
            ),
    isMainSession: (agent) =>
      agent !== undefined && agentInRole(agentService.db, "main")?.id === agent,
    isSpoken,
    needsTapConfirm: false,
    can,
    report: () => undefined,
  };
}
