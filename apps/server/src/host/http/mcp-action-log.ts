import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { readActionLog } from "../../memory/action-log";
import { isoDateTime } from "../../records/fields";
import { tool } from "./mcp-tool";

// The connector's action log (`read_action_log`, `memory/action-log.ts`): what Life did on his word, each act with the
// words of his that allowed it. A read, his app's and his agents' alike.

export function actionLogTool(server: McpServer) {
  tool(
    server,
    "read_action_log",
    'What Life did on his word, newest first (JSON): `acts`, each `{at, act, what, allowedBy, ref}`: `act` its kind (`sent`, a card\'s draft sent; `calendar event`, `apify run`, written or started on his answer to a card; `todo add`, `todo done`… a change to his to-do list; `ask`, his words handed to the desk; `auto_add`; `instruction`, a rule he gave Life), `what` it did, `allowedBy` his words that allowed it, verbatim, or his answer to the card (`his answer "Send" to "<question>"`, with his note), `ref` its record (`fetch` opens a card\'s `dec_…`). `more`: older acts remain; read on with `before`, the last act\'s `at`. Answers "what did you do, and on which of my words?".',
    z.object({
      before: isoDateTime.optional().describe("Only acts before this instant"),
      limit: z.int().min(1).max(200).optional().describe("Default 50"),
    }),
    async (q) => readActionLog(q)
  );
}
