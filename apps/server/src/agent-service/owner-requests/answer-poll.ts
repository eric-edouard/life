import { readCursor } from "../../agent-service-reads/agent-service-read";
import {
  openAssignmentAgentsOf,
  requestAssignmentsOf,
} from "../../agent-service-reads/owner-request-assignment-reads";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import {
  DECISION_ANSWERED,
  DECISION_EVENTS,
  DECISION_REVISION_ASKED,
  DRAFT_CONTESTED,
  DRAFT_KEPT,
  pollOwnerRequests,
  requestAnswerEventIdOf,
} from "../../events/events";
import {
  CONTEST_WAIT,
  ownerRequestsHearingOf,
} from "../../memory/owner-requests/draft-contest";
import { answerRevisionOf } from "../../memory/owner-requests/submitted-request-events";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import type { AgentService } from "../store/agent-service-writes";
import {
  deleteStaleRequestAnswers,
  queue,
  saveCursor,
} from "../store/agent-service-writes";

// His answers to the agents' cards, polled into their queues each tick (`agent-service-cycle.ts`).

/**
 * Queues his answers to the agents' decisions, their lapses and their withdrawals (for them), for the open assignment
 * that owns each (`assignmentOfOwnerRequest`) and the one whose card it merged (`merges`), whatever its agent's status (a
 * stopped holder, or one a move is leaving, reads it at its next wake), in the transaction that saves each cursor: read
 * through `pollOwnerRequests`, as the agent service (every registered agent asks as it). Then each card's contest, facts only:
 * `draft.contested` to the holder of the card a card waits on, `draft.kept` to the waiting card's own (once each,
 * `queue`).
 */
export function pollAnswers({ db }: AgentService) {
  const all = agentQuestionsNow();
  const reads = DECISION_EVENTS.map((name) => ({
    name,
    read: pollOwnerRequests(name, readCursor(db, name), AGENT_SERVICE_ID, all),
  }));
  // Read after the polls, so every decision they return is known.
  // Every answer poll uses the same snapshot, including this ownership lookup.
  const cards = new Map(all.map((d) => [d.id, d]));
  const waiting = [...cards.values()].filter((d) => d.state === "waiting");
  // A keep is heard even when its card settled before this poll.
  const kept = [...cards.values()].filter((d) => d.kept);
  const mergedByCard = new Map<
    string,
    ReturnType<typeof ownerRequestsHearingOf>
  >();
  const hearingOf = (card: (typeof all)[number]) => {
    let list = mergedByCard.get(card.id);
    if (!list) {
      list = ownerRequestsHearingOf(card, all);
      mergedByCard.set(card.id, list);
    }
    return list;
  };
  const needed = new Map<string, (typeof all)[number]>();
  const need = (id: string | undefined) => {
    const card = id ? cards.get(id) : undefined;
    if (card) {
      needed.set(card.id, card);
    }
  };
  for (const { name, read } of reads) {
    for (const e of read.events) {
      need(e.data.id);
      const card = cards.get(e.data.id);
      if (card && name !== DECISION_REVISION_ASKED) {
        for (const m of hearingOf(card)) {
          needed.set(m.id, m);
        }
      }
    }
  }
  for (const d of waiting) {
    if (!d.kept) {
      need(d.contests);
    }
  }
  for (const d of kept) {
    needed.set(d.id, d);
  }
  const owners = requestAssignmentsOf(db, [...needed.values()]);
  const open = openAssignmentAgentsOf(db, owners.values());
  const wakesOf = (
    ids: (string | undefined)[],
    eventId: string,
    payload: unknown
  ) =>
    ids.flatMap((id) => {
      const assignment = id ? owners.get(id) : undefined;
      return assignment && open.has(assignment)
        ? [{ assignment, eventId, payload }]
        : [];
    });
  for (const { name, read } of reads) {
    db.transaction(() => {
      if (name === DECISION_ANSWERED) {
        // Supersede any stale unconsumed earlier-revision answer rows when a card was undone and re-answered.
        for (const e of read.events) {
          const card = cards.get(e.data.id);
          if (card && answerRevisionOf(card) > 0) {
            deleteStaleRequestAnswers(
              db,
              card.id,
              requestAnswerEventIdOf(card)
            );
          }
        }
      }
      queue(
        db,
        name,
        read.events.flatMap((e) => {
          const card = cards.get(e.data.id);
          const deliveryId =
            name === DECISION_ANSWERED && card
              ? requestAnswerEventIdOf(card)
              : e.eventId;
          // His change of a card is for its own agent alone (`pollOwnerRequests`).
          const [, ...merged] =
            card && name !== DECISION_REVISION_ASKED ? hearingOf(card) : [];
          return [
            ...wakesOf([e.data.id], deliveryId, e.data),
            // The merged card's agent hears his answer, never the holder's words or its `onSilence`.
            ...wakesOf(
              merged.map((m) => m.id),
              deliveryId,
              { ...e.data, onSilence: null, question: undefined }
            ),
          ];
        })
      );
      saveCursor(db, name, read.cursor);
    })();
  }
  db.transaction(() => {
    queue(
      db,
      DRAFT_CONTESTED,
      waiting.flatMap((d) =>
        d.kept
          ? []
          : wakesOf([d.contests], `${d.id}.${DRAFT_CONTESTED}`, {
              asker: d.agent ?? d.asker,
              channel: d.draft?.channel,
              chat: d.draft?.chat,
              held: d.contests,
              id: d.id,
              until: new Date(Date.parse(d.at) + CONTEST_WAIT).toISOString(),
            })
      )
    );
    queue(
      db,
      DRAFT_KEPT,
      kept.flatMap((d) =>
        wakesOf([d.id], `${d.id}.${DRAFT_KEPT}`, { held: d.contests, id: d.id })
      )
    );
  })();
}
