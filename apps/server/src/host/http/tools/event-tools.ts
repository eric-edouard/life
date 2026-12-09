import { SUBSCRIPTION_ID_META_KEY } from "@modelcontextprotocol/server";
import { z } from "zod";
import { log } from "../../../core/log";
import {
  DECISION_ANSWERED,
  DECISION_LAPSED,
  EVENTS,
  PollParams,
} from "../../../events/events";
import { MAX_PAGE } from "../../../memory/changes";
import { listEvents, pollEvents, pollEventsHeld } from "../../event-poll";
import { StreamParams, streamEvents } from "../../event-stream";
import {
  agentIn,
  argNamesOf,
  callerOf,
  connectorTool,
  type LifeServer,
  readerOf,
} from "../mcp-tool";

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
          "`message.received`, `call.ended`, `payment.booked`, `stay.arrived`, `conversation.recorded`, `decision.answered` or `decision.lapsed`"
        ),
      limit: z.int().min(1).max(MAX_PAGE).optional().describe("Default 50"),
    }),
    name: "read_new_events",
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
      `To be woken when something happens, when your client can't send MCP's \`events/poll\` (the same poll): what you watch past your \`cursor\` (none: now), facts only, never words. \`event\`: \`message.received\`, \`call.ended\`, \`payment.booked\`, \`stay.arrived\`, \`conversation.recorded\`, or, as a paired agent, \`${DECISION_ANSWERED}\` and \`${DECISION_LAPSED}\` from \`request_decision\`'s cursor. Poll again while \`hasMore\`, else after \`nextPollMs\`. Each event's \`arguments\`: \`fetch("ask/read_new_events")\`.`,
      [
        "To be woken when something happens (a reply you wait on), when your client can't send MCP's `events/poll`: what happened past your cursor that you watch (JSON), the same poll. No cursor starts at now. `event`: `message.received`, a message in a chat app or mail, who wrote it, where and when, never its text (`fetch` it). Its `arguments`, each optional: `person` (a name, handle or person id: who wrote it; on his own, the 1:1 chat's person or a mail's recipients),",
        "`channels` (apps), `chat` (a chat key), `from_me` (omit for both his own and others'; `true` for only his, `false` for only others'), `account` (one of his mail addresses: mail that reached that account; an unknown one is refused with his accounts), `is_group` (group chats or 1:1 only), `text_matches` (a regular expression, any case), `after`/`before` (ISO: only events overlapping that window; every event takes them). Or `call.ended` (a call of his that",
        "ended, once its words are recorded, or with no `recordings` once the voice server is past it unrecorded: the chat, who was on it, its span and its turn refs; `fetch` a turn ref with `at` and `until` set to the span for what was said; `arguments` `person`, `channels`, `chat`, `is_group`), `payment.booked` (`text_matches` on the merchant, category and note, `quantity` `eur_out` or `eur_in` with `above`/`below`) and `stay.arrived` (`latitude`,",
        `\`longitude\`, \`radius_m\`, or \`text_matches\` on \`arrived <place>\`) and \`conversation.recorded\` (a recorded conversation once the voice server closes it: its id, span, people and first turn's ref, never words; name \`person\`, \`text_matches\` on its words or a window, a bare filter is refused): facts only. A past call or conversation is a read, not a wait (\`fetch\` with \`at\`/\`until\`, \`read_day\`). Or, as a paired agent, \`${DECISION_ANSWERED}\` (his answer to a`,
        `decision you asked) and \`${DECISION_LAPSED}\` (one that lapsed unanswered), from the cursor \`request_decision\` returned. Poll again from the returned \`cursor\` while \`hasMore\`, else after \`nextPollMs\`.`,
      ].join(" "),
    ],
    surfaces: ["connector", "reads"],
  }),
];

/** Registers the Events extension's `events/list`, `events/poll` and `events/stream` (push) on `server`, each poll or stream logged as a call. */
export function registerEvents({ mcp }: LifeServer) {
  mcp.server.registerCapabilities({ extensions: { [EVENTS]: {} } });
  mcp.server.setRequestHandler(
    "events/list",
    { params: z.object({}).loose() },
    listEvents
  );
  mcp.server.setRequestHandler(
    "events/poll",
    { params: PollParams.loose() },
    async (params, ctx) => {
      const started = performance.now();
      const auth = ctx.http?.authInfo;
      const reader = readerOf(auth);
      const result = await pollEventsHeld(
        params,
        agentIn(auth),
        reader,
        ctx.mcpReq.signal
      );
      log("mcp.call", {
        ...callerOf(auth, reader),
        args: argNamesOf(params),
        ids: result.events.map((e) => e.eventId),
        ms: Math.round(performance.now() - started),
        tool: "events/poll",
      });
      return result;
    }
  );
  mcp.server.setRequestHandler(
    "events/stream",
    { params: StreamParams.loose() },
    async (params, ctx) => {
      const started = performance.now();
      const auth = ctx.http?.authInfo;
      const reader = readerOf(auth);
      const meta = { [SUBSCRIPTION_ID_META_KEY]: ctx.mcpReq.id };
      const count = await streamEvents(
        params,
        agentIn(auth),
        reader,
        ctx.mcpReq.signal,
        auth?.expiresAt === undefined ? undefined : auth.expiresAt * 1000,
        (method, p) =>
          ctx.mcpReq.notify({ method, params: { ...p, _meta: meta } })
      );
      log("mcp.call", {
        ...callerOf(auth, reader),
        args: argNamesOf(params),
        events: count,
        ms: Math.round(performance.now() - started),
        tool: "events/stream",
      });
      // The final frame when Life ends the stream (its token's end); a client that went hears nothing.
      return { _meta: meta, resultType: "complete" };
    }
  );
}
