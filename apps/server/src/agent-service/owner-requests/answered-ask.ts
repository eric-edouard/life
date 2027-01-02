import { assignmentOf } from "../../agent-service-reads/agent-service-read";
import { readForwardedOwnerAsk } from "../../agent-service-reads/forwarded-ask-reads";
import {
  cardResultsOf,
  handedAsksOf,
} from "../../agent-service-reads/handed-work-reads";
import { readStandingAskOf } from "../../agent-service-reads/requested-work";
import { Refused } from "../../core/refused";
import { isPending } from "../../memory/owner-requests/draft-contest";
import {
  deliveryOf,
  isPushToCome,
} from "../../memory/owner-requests/owner-request-delivery";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import { readSubmittedRequestsByIds } from "../../memory/owner-requests/submitted-requests";
import type { AgentService } from "../store/agent-service-writes";
import { runAgentServiceTransaction } from "../store/agent-service-writes";
import {
  deliverHandedWork,
  markToldByCard,
  owedNow,
  saveCardResults,
} from "../store/handed-results";

// News he asked for reaches him once: by the card that brings it, or by the result in his thread.

/**
 * Why told ask `ask` is not one of his that `assignment` still works on; none when it is. The card's asker only names
 * the ask (`answersAsk`): this alone lets the card be asked with it, and the gate checks again (`hisAskOf`). It must
 * be his own words from his Life thread, handed to this very assignment, still kept, and its result still owed.
 */
export function answeredAskProblemOf(
  service: AgentService,
  assignment: string,
  ask: string
): string | undefined {
  const s = assignmentOf(service.db, assignment);
  if (!s || s.closed_at !== null) {
    return `the work ${ask} belongs to has ended`;
  }
  try {
    if (readForwardedOwnerAsk(service, s, ask).entry === undefined) {
      return `ask ${ask} has no words of his in his Life thread`;
    }
  } catch (error) {
    if (error instanceof Refused) {
      return `${ask} is not an ask of his handed to this work`;
    }
    throw error;
  }
  return owedNow(service.db, s.id).some((r) => r.record.ask === ask)
    ? undefined
    : `ask ${ask} is finished: its result was already reported`;
}

/** Later messages cannot qualify an older card for a standing request. */
export function isStandingAskCard(
  db: AgentService["db"],
  d: SubmittedRequestForOwner
) {
  const work =
    d.assignment === undefined ? undefined : assignmentOf(db, d.assignment);
  return Boolean(
    work &&
    work.matter_id !== null &&
    readStandingAskOf(db, work, d.at) === "inForce"
  );
}

/**
 * What card `d` is to his asks, read on the work that asked it (`d.assignment`, never its matter's work now): `owed`, it
 * brings the result of one that is still owed, the work finished or moved on or not; `told`, his thread gave him that
 * result since the card was asked. Work that ended left each result to one card (`HandedRecord.card`), and to it alone.
 */
export function hisAskOf(
  { db }: AgentService,
  d: Pick<SubmittedRequestForOwner, "answersAsk" | "assignment" | "at" | "id">
): "owed" | "told" | undefined {
  const records =
    d.assignment === undefined
      ? []
      : handedAsksOf(db, d.assignment).map((r) => r.record);
  const isOwed = records.some(
    (r) =>
      r.deliveredAt === undefined &&
      (r.card === undefined ? r.ask === d.answersAsk : r.card.id === d.id)
  );
  if (isOwed) {
    return "owed";
  }
  return records.some(
    (r) =>
      r.ask === d.answersAsk &&
      // A `result` went to the work that answers for the whole, not to him.
      r.result === undefined &&
      r.deliveredAt !== undefined &&
      Date.parse(r.deliveredAt) >= Date.parse(d.at)
  )
    ? "told"
    : undefined;
}

/**
 * Settles each result ended work left to its card: told once that card notified him or he acted on it; given in his
 * thread, with its push, once that card can't notify him any more (withdrawn, lapsed, sent back, delivered silently).
 * The cards still to notify.
 */
export function settleCardResults(
  { db }: AgentService,
  now: Date
): readonly string[] {
  const left = Map.groupBy(cardResultsOf(db), (r) => r.card.id);
  if (left.size === 0) {
    return [];
  }
  const cards = new Map(
    readSubmittedRequestsByIds([...left.keys()], now).map((d) => [d.id, d])
  );
  return [...left].flatMap(([id, results]) => {
    const [first] = results;
    const d = cards.get(id);
    if (!first || (d && isPending(d) && isPushToCome(d, now))) {
      return [id];
    }
    const delivery = d && deliveryOf(d, now);
    const isTold =
      d?.answer !== undefined ||
      d?.handEditedAt !== undefined ||
      (delivery?.state === "delivered" && delivery.silent !== true);
    runAgentServiceTransaction(db, () => {
      if (isTold) {
        markToldByCard(
          db,
          results.map((r) => r.row)
        );
      } else {
        deliverHandedWork(db, first.assignment, {
          asks: results.map((r) => r.row.record.ask),
          isFailure: first.card.isFailure === true,
          isQuiet: first.card.isQuiet === true,
          // The card that was to tell him can't any more.
          openCards: "ignored",
          refs: first.card.refs,
          text: first.card.text,
        });
      }
      saveCardResults(db);
    });
    return [];
  });
}
