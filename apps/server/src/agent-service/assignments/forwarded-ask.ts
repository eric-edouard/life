import { z } from "zod";

import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import { readForwardedOwnerAsk } from "../../agent-service-reads/forwarded-ask-reads";
import { consumedAsksOf } from "../../agent-service-reads/handed-work-reads";
import { currentSubjectOf } from "../../agent-service-reads/requested-work";
import type { EventRow } from "../../agent-service-reads/turn-event-reads";
import { asDataOf } from "../../core/data-tag";
import { Refused } from "../../core/refused";
import { ASK_TOLD } from "../../events/events";
import type { AgentService } from "../store/agent-service-writes";

const AskEventPayload = z.object({ ask: z.string().optional() }).loose();

// Only the receiving assignment gets the quote, with his attached files' paths and Life's note beside it. Events and sibling notices stay facts only.
export function forwardedWordsOf(
  service: AgentService,
  s: Pick<AssignmentRow, "id">,
  events: readonly Pick<EventRow, "name" | "payload">[]
) {
  return events.flatMap((e) => {
    if (e.name !== ASK_TOLD) {
      return [];
    }
    const parsedPayload: unknown = JSON.parse(e.payload);
    const { ask } = AskEventPayload.parse(parsedPayload);
    if (ask === undefined) {
      return [];
    }
    try {
      const { context, entry, files, words } = readForwardedOwnerAsk(
        service,
        s,
        ask
      );
      // A Start on held work has no thread entry. The authorized quote still belongs here.
      return [
        asDataOf(
          "read_forwarded_owner_ask",
          JSON.stringify({ ask, context, entry, files, words })
        ),
      ];
    } catch (error) {
      if (error instanceof Refused) {
        return [];
      }
      throw error;
    }
  });
}

/** Earlier requests are context, never a new event or permission. Keep outstanding ones and the latest
 * reported request on a Matter or explicit direct wait. Recheck deletion and assignment ownership for every quote. */
export function priorAsksOf(service: AgentService, s: AssignmentRow) {
  const { db } = service;
  const rows = consumedAsksOf(db, s.id, currentSubjectOf(db, s.id)?.handed);
  // Matter waits live on the Matter. A wake can consume one before this packet is read.
  const ongoing =
    s.matter_id !== null ||
    (s.wait_until !== null && s.wait_until.length > 0 && !s.wait_is_default);
  const asks = rows.flatMap(({ record }, index) => {
    const reported = record.deliveredAt !== undefined;
    if (reported && (index !== rows.length - 1 || !ongoing)) {
      return [];
    }
    try {
      const { words } = readForwardedOwnerAsk(service, s, record.ask);
      return [{ ask: record.ask, reported, words }];
    } catch (error) {
      if (error instanceof Refused) return [];
      throw error;
    }
  });
  return asks.length
    ? [asDataOf("previous_requests", JSON.stringify(asks))]
    : [];
}
