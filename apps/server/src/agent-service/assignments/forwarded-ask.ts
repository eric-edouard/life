import { z } from "zod";

import type {
  AssignmentRow,
  EventRow,
} from "../../agent-service-reads/agent-service-read";
import { asDataOf } from "../../core/data-tag";
import { Refused } from "../../core/refused";
import { ASK_TOLD } from "../../events/events";
import type { AgentService } from "../store/agent-service-writes";
import { readForwardedOwnerAsk } from "../store/forwarded-ask-reads";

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
