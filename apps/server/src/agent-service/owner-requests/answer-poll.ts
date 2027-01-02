import { shortMatterTitleOf } from "../../agent-service-reads/agent-label";
import { seenEventIdsOf } from "../../agent-service-reads/agent-reads";
import {
  assignmentOf,
  readCursor,
} from "../../agent-service-reads/agent-service-read";
import { openAssignmentOfMatter } from "../../agent-service-reads/assignment-reads";
import {
  openAssignmentAgentsOf,
  requestAssignmentsOf,
} from "../../agent-service-reads/owner-request-assignment-reads";
import { isClosedMatter } from "../../agent-service-reads/requested-work";
import { hasNoticeOn } from "../../agent-service-reads/thread-history-reads";
import type { WakeEventName } from "../../agent-service-reads/wake-policy";
import {
  cardTimeOf,
  isWakeEventName,
} from "../../agent-service-reads/wake-policy";
import { clock } from "../../core/clock";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import { initiativeSince, ownerWorkSince } from "../../core/settings";
import {
  DRAFT_CONTESTED,
  DRAFT_KEPT,
  OWN_ASKER_EVENTS,
  OWNER_REQUEST_ANSWERED,
  OWNER_REQUEST_EVENTS,
  pollOwnerRequests,
  requestAnswerEventIdOf,
} from "../../events/events";
import { shownRecipientOf } from "../../memory/asks/draft";
import {
  readMatterById,
  readMergedInto,
} from "../../memory/matters/matter-index-reads";
import { readScopeOfMatter } from "../../memory/matters/matter-scope";
import {
  CONTEST_WAIT,
  ownerRequestsHearingOf,
} from "../../memory/owner-requests/draft-contest";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import { answerRevisionOf } from "../../memory/owner-requests/submitted-request-events";
import { draftReplyOutcomeOf } from "../../memory/owner-requests/submitted-request-state";
import { readAgentQuestionsSnapshot } from "../../memory/owner-requests/submitted-requests";
import { briefText } from "../../models/prompt-parts";
import { deleteStaleRequestAnswers, queue } from "../store/agent-event-writes";
import type { AgentService } from "../store/agent-service-writes";
import { saveCursor } from "../store/agent-service-writes";
import { claimStandingWorkerForMatter } from "../store/agent-session-writes";
import { insertNoticeEntry } from "../store/thread-notice-writes";
import { oweThreadPush } from "../store/thread-push-queue";

/** The request events, each with its row in the wake policy: one without a row fails as this file loads, never at a poll. */
const REQUEST_WAKES = OWNER_REQUEST_EVENTS.map((name) => {
  if (!isWakeEventName(name)) {
    throw new Error(`${name} has no row in the wake policy`);
  }
  return name;
});

const claimMatterCardWorker = (
  agentService: AgentService,
  matterId: string,
  opts: {
    matterNow: () => (id: string) => string;
    onPendingWorker?: () => void;
    open: Map<string, string>;
  }
): string | undefined => {
  // shortcut: the scope is read inside the answers' transaction (only while a scope of his is set, else at once); read it
  // before the transaction if the matter index's lock ever holds a tick up.
  const canonical = opts.matterNow()(matterId);
  const matter = readMatterById(canonical);
  const claimed = claimStandingWorkerForMatter(agentService.db, matterId, {
    name: shortMatterTitleOf(matter?.title) || undefined,
    openedBy: "owner",
    projects: matter?.projects,
    scope: readScopeOfMatter(matterId),
    workerBrief: () => briefText("worker-brief.v2"),
  });
  if (claimed === undefined) {
    opts.onPendingWorker?.();
    return undefined;
  }
  opts.open.set(claimed.assignmentId, claimed.agentId);
  return claimed.assignmentId;
};

const resolveMatterCardAssignment = (
  agentService: AgentService,
  matterHint: string | undefined,
  ownerAssignmentId: string | undefined,
  opts: {
    canClaim: boolean;
    eventId: string;
    matterNow: () => (id: string) => string;
    onPendingWorker?: () => void;
    open: Map<string, string>;
  }
): string | undefined => {
  const matterId =
    matterHint ??
    (typeof ownerAssignmentId === "string" && ownerAssignmentId !== ""
      ? (assignmentOf(agentService.db, ownerAssignmentId)?.matter_id ??
        undefined)
      : undefined);
  if (typeof matterId !== "string" || matterId.length === 0) {
    return undefined;
  }
  const existing = openAssignmentOfMatter(agentService.db, matterId);
  if (existing) {
    opts.open.set(existing.id, existing.agent_id);
    return existing.id;
  }
  if (seenEventIdsOf(agentService.db, [opts.eventId]).size > 0) {
    return undefined;
  }
  return opts.canClaim && !isClosedMatter(matterId, opts.matterNow())
    ? claimMatterCardWorker(agentService, matterId, opts)
    : undefined;
};

// A claim itself creates a due first turn, even if dispatch later filters its event.
const canClaimForCard = (name: string, data: unknown): boolean => {
  const at = cardTimeOf(name, data)?.ownerAt;
  if (at === undefined) return false;
  const since = ownerWorkSince();
  return since === undefined || Date.parse(at) >= Date.parse(since);
};

/**
 * Tells him of a worker's send that went without his Send (`via: "standing"`), once: a line on his thread and one quiet
 * push, owed in the transaction that saves the poll's cursor, so no restart loses or repeats it.
 */
const tellStandingSend = (
  db: AgentService["db"],
  card: SubmittedRequestForOwner
): void => {
  if (hasNoticeOn(db, card.id)) {
    return;
  }
  const at = clock();
  const to = card.draft ? shownRecipientOf(card.draft) : card.title;
  const entry = insertNoticeEntry(db, {
    answer:
      card.send?.kind === "sent"
        ? `Sent to ${to} on schedule.`
        : `Your scheduled message to ${to} may have gone. Check the chat.`,
    at: at.toISOString(),
    refs: [card.id],
  });
  oweThreadPush(db, "thread.answered", entry, at, undefined, {
    isSoundless: true,
  });
};

// His answers to the agents' cards, polled into their queues each tick (`agent-service-cycle.ts`).

/**
 * Queues his answers to the agents' requests for the owner, their lapses and their withdrawals (for them), for the open assignment
 * that owns each (`assignmentOfOwnerRequest`) and the one whose card it merged (`merges`), whatever its agent's status (a
 * stopped holder, or one a move is leaving, reads it at its next wake), in the transaction that saves each cursor: read
 * through `pollOwnerRequests`, as the agent service (every registered agent asks as it). Then each card's contest, facts only:
 * `draft.contested` to the holder of the card a card waits on, `draft.kept` to the waiting card's own (once each,
 * `queue`).
 */
export async function pollAnswers(agentService: AgentService) {
  const { db } = agentService;
  const { now, questions: all } = await readAgentQuestionsSnapshot();
  const reads = REQUEST_WAKES.map(
    (
      name: WakeEventName
    ): { name: WakeEventName; read: ReturnType<typeof pollOwnerRequests> } => ({
      name,
      read: pollOwnerRequests(
        name,
        readCursor(db, name),
        AGENT_SERVICE_ID,
        all,
        now
      ),
    })
  );
  // Read after the polls, so every request they return is known.
  // Every answer poll uses the same snapshot, including this ownership lookup.
  const cards = new Map(all.map((d) => [d.id, d]));
  const start = initiativeSince();
  const waiting = [...cards.values()].filter(
    (d) =>
      d.state === "waiting" &&
      (start === undefined || Date.parse(d.at) >= Date.parse(start))
  );
  // A keep is heard even when its card settled before this poll.
  const kept = [...cards.values()].filter(
    (d) =>
      d.kept !== undefined &&
      (start === undefined || Date.parse(d.kept.at) >= Date.parse(start))
  );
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
    const card = id !== undefined && id !== "" ? cards.get(id) : undefined;
    if (card) {
      needed.set(card.id, card);
    }
  };
  for (const { name, read } of reads) {
    for (const e of read.events) {
      need(e.data.id);
      const card = cards.get(e.data.id);
      if (card && !OWN_ASKER_EVENTS.includes(name)) {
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
  const pendingWorkers = new Set<string>();
  const markPendingWorker = (): void => {
    pendingWorkers.add("pending");
  };
  let resolvedMerges: ((id: string) => string) | undefined;
  const matterNow = (): ((id: string) => string) => {
    resolvedMerges ??= readMergedInto();
    return resolvedMerges;
  };
  const wakesOf = (
    ids: (string | undefined)[],
    eventId: string,
    payload: unknown,
    canClaim = false
  ) =>
    ids.flatMap((id) => {
      const card =
        typeof id === "string" && id !== "" ? cards.get(id) : undefined;
      const assignment =
        typeof id === "string" && id !== "" ? owners.get(id) : undefined;
      if (
        assignment !== undefined &&
        assignment !== "" &&
        open.has(assignment)
      ) {
        return [{ assignment, eventId, payload }];
      }
      const target = resolveMatterCardAssignment(
        agentService,
        card?.matter,
        assignment,
        {
          canClaim,
          eventId,
          matterNow,
          onPendingWorker: markPendingWorker,
          open,
        }
      );
      return typeof target === "string" && target !== ""
        ? [{ assignment: target, eventId, payload }]
        : [];
    });
  for (const { name, read } of reads) {
    pendingWorkers.clear();
    db.transaction(() => {
      if (name === OWNER_REQUEST_ANSWERED) {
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
          // Runtime approval cards are answered in-turn by the T3 approval bridge, never via a queued wake.
          if (card?.runtimeApproval !== undefined) {
            return [];
          }
          // Its worker read the outcome in its own turn, so it is not woken; he is told.
          if (
            name === OWNER_REQUEST_ANSWERED &&
            card?.answer?.via === "standing"
          ) {
            tellStandingSend(db, card);
            return [];
          }
          // Automatic sign-in already returned `signedIn: true` in the worker's turn and stays visible in the thread with Undo.
          if (name === OWNER_REQUEST_ANSWERED && card?.answer?.via === "auto") {
            return [];
          }
          const deliveryId =
            name === OWNER_REQUEST_ANSWERED && card
              ? requestAnswerEventIdOf(card)
              : e.eventId;
          // His change or edit of a card is for its own agent alone (`pollOwnerRequests`).
          const [, ...merged] =
            card && !OWN_ASKER_EVENTS.includes(name) ? hearingOf(card) : [];
          const canClaim = canClaimForCard(name, e.data);
          const outcome =
            name === OWNER_REQUEST_ANSWERED && card
              ? draftReplyOutcomeOf(card)
              : undefined;
          const payload =
            outcome === undefined ? e.data : { ...e.data, outcome };
          return [
            ...wakesOf([e.data.id], deliveryId, payload, canClaim),
            // The merged card's agent hears his answer, never the holder's words or its `onSilence`.
            ...wakesOf(
              merged.map((m) => m.id),
              deliveryId,
              { ...payload, onSilence: null, question: undefined },
              canClaim
            ),
          ];
        })
      );
      if (pendingWorkers.size === 0) {
        saveCursor(db, name, read.cursor);
      }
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
        wakesOf([d.id], `${d.id}.${DRAFT_KEPT}`, {
          held: d.contests,
          id: d.id,
        })
      )
    );
  })();
}
