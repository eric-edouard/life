import { SUBSCRIPTION_ID_META_KEY } from "@modelcontextprotocol/server";
import { z } from "zod";

import {
  EVENTS,
  OWNER_REQUEST_ANSWERED,
  OWNER_REQUEST_LAPSED,
  PollParams,
} from "../../../events/events";
import { MAX_PAGE } from "../../../memory/store/page-cursor";
import { readOwnerName } from "../../../models/prompt-parts";
import { listEvents, pollEvents, pollEventsHeld } from "../event-poll";
import { StreamParams, streamEvents } from "../event-stream";
import type { LifeServer } from "../mcp-tool";
import { connectorTool, namingOwnerIn, requestHandler } from "../mcp-tool";

// What an agent can wait for, and what happened past its cursor: MCP's Events extension (`events.ts`), by poll or push
// (`events/stream`), and the same poll as a tool for a client that can't send `events/poll` (a Claude app's mod, ChatGPT).

export const EVENT_TOOLS = [
  connectorTool({
    access: "read",
    input: z.object({
      arguments: z.record(z.string(), z.unknown()).optional(),
      cursor: z
        .string()
        .optional()
        .describe("The `cursor` of the previous call"),
      event: z
        .string()
        .describe(
          "`message.received`, `call.ended`, `payment.booked`, `stay.arrived`, `conversation.recorded`, `requestForOwner.answered` or `requestForOwner.lapsed`"
        ),
      limit: z.int().min(1).max(MAX_PAGE).optional().describe("Default 50"),
    }),
    name: "read_events_since_cursor",
    run: (
      { arguments: args = {}, cursor = null, event, limit },
      { agent, reader }
    ) =>
      pollEvents(
        { arguments: args, cursor, maxEvents: limit, name: event },
        agent,
        reader
      ),
    says: [
      `Poll for what happened since your \`cursor\` (none: start now), if your client can't take MCP's \`events/poll\` (the same feed): facts and ids only, never words. A registered agent doesn't poll: its wait wakes it. \`event\`: \`message.received\`, \`call.ended\`, \`payment.booked\`, \`stay.arrived\`, \`conversation.recorded\`, or, as a paired agent, \`${OWNER_REQUEST_ANSWERED}\` and \`${OWNER_REQUEST_LAPSED}\` from \`submit_request_for_owner\`'s cursor. Poll again while \`hasMore\`, else after \`nextPollMs\`.`,
      [
        "To be woken when something happens (a reply you wait on), when your client can't send MCP's `events/poll`: what happened past your cursor that you watch (JSON), the same poll. No cursor starts at now. `event`: `message.received`, a message in a chat app or mail, who wrote it, where and when, never its text (`fetch` it). Its `arguments`, each optional: `person` (a name, handle or person id: who wrote it; on {{owner}}'s own, the 1:1 chat's person or a mail's recipients),",
        "`channels` (apps), `chat` (a chat key), `from_me` (omit for both {{owner}}'s own and others'; `true` for only {{owner}}'s, `false` for only others'), `account` (one of {{owner}}'s mail addresses: mail that reached that account; an unknown one is refused with {{owner}}'s accounts), `is_group` (group chats or 1:1 only), `text_matches` (a regular expression, any case), `after`/`before` (ISO: only events overlapping that window; every event takes them). Or `call.ended` (a call of {{owner}}'s that",
        "ended, once its words are recorded, or with no `recordings` once the voice server is past it unrecorded: the chat, who was on it, its span and its turn refs; `fetch` a turn ref with `at` and `until` set to the span for what was said; `arguments` `person`, `channels`, `chat`, `is_group`), `payment.booked` (`text_matches` on the merchant, category and note, `quantity` `eur_out` or `eur_in` with `above`/`below`) and `stay.arrived` (`latitude`,",
        `\`longitude\`, \`radius_m\`, or \`text_matches\` on \`arrived <place>\`) and \`conversation.recorded\` (a recorded conversation once the voice server closes it: its id, span, people and first turn's ref, never words; name \`person\`, \`text_matches\` on its words or a window, a bare filter is refused): facts only. A past call or conversation is a read, not a wait (\`fetch\` with \`at\`/\`until\`, \`read_day\`). Or, as a paired agent, \`${OWNER_REQUEST_ANSWERED}\` ({{owner}}'s answer to a`,
        `request you asked) and \`${OWNER_REQUEST_LAPSED}\` (one that lapsed unanswered), from the cursor \`submit_request_for_owner\` returned. Poll again from the returned \`cursor\` while \`hasMore\`, else after \`nextPollMs\`.`,
      ].join(" "),
    ],
    surfaces: ["connector"],
  }),
];

/** Registers the Events extension's `events/list`, `events/poll` and `events/stream` (push) on `server`, each logged as a call (`requestHandler`). */
export function registerEvents(server: LifeServer) {
  server.mcp.server.registerCapabilities({ extensions: { [EVENTS]: {} } });
  requestHandler(server, "events/list", z.object({}).loose(), () =>
    Promise.resolve({ result: namingOwnerIn(listEvents(), readOwnerName()) })
  );
  requestHandler(
    server,
    "events/poll",
    PollParams.loose(),
    async (params, { agent, ctx, reader }) => {
      const result = await pollEventsHeld(
        params,
        agent,
        reader,
        ctx.mcpReq.signal
      );
      return { logged: { ids: result.events.map((e) => e.eventId) }, result };
    }
  );
  requestHandler(
    server,
    "events/stream",
    StreamParams.loose(),
    async (params, { agent, auth, ctx, reader }) => {
      const meta = { [SUBSCRIPTION_ID_META_KEY]: ctx.mcpReq.id };
      const { count, revoked } = await streamEvents(
        params,
        agent,
        reader,
        ctx.mcpReq.signal,
        auth?.expiresAt === undefined ? undefined : auth.expiresAt * 1000,
        (method, p) =>
          ctx.mcpReq.notify({ method, params: { ...p, _meta: meta } }),
        auth
      );
      // Each request owns its MCP server. Close its transport before the SDK can send a final result.
      if (revoked) await server.mcp.close();
      return {
        logged: { events: count },
        result: { _meta: meta, resultType: "complete" as const },
      };
    }
  );
}
