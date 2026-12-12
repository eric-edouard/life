import { join } from "node:path";
import { recordAgentAct } from "../../core/agent-acts";
import {
  agentActOf,
  SEND_FACTS_ENV,
  SPENDING_STOPS_ENV,
  sendRefusalOf,
} from "./send-guard";
import {
  AGENT_TOOL_PREFIX,
  CONNECTOR_TOOL,
  OUTSIDE_NOTICE,
} from "./tool-results";

// The send guard's hook (`SEND_GUARD_HOOK`): reads the tool call on stdin and the row's facts from `SEND_FACTS_ENV`;
// exits 2 with the refusal on stderr, which both runtimes show the agent. Any failure refuses (fails closed). Kept apart
// from Life's command line so a tool call waits for this file alone (`scripts/packaging/helper.ts` bundles it). A Codex helper's
// call is told by its session file (`transcript_path`), whose first line (`session_meta`) names its parent thread. A Codex
// turn past its spending stop (`turn_id` marked by `markTurnStopped`) has every call but the agent tool server's refused with its line.
// Run again after the call (`PostToolUse`), it never fails it: it records the call as an agent's act
// (`core/agent-acts.ts`), a helper's under its parent's session, once it ran, never when it was asked; and gives a
// shell's or an MCP server's result but the agent tool server's `OUTSIDE_NOTICE` beside it (`tool-results.ts`): Codex's hooks can't
// rewrite a result (`updatedMCPToolOutput` is refused, a block reads as a failed command; Codex 0.172, 0.173). The
// connector's reads come wrapped from their source: none. Codex's web search runs at OpenAI, where no hook sees it.
// Recorded content stays data under Codex all the same: it reaches the model only through the packet (wrapped where it
// is built, `asDataOf`) and the connector's reads (wrapped at their source); a shell's read of his recorded data gets
// the notice, the one mechanism Codex allows.

/** The head of a Codex session file's first line: its parent comes before its long instructions. */
const HEAD_BYTES = 64 * 1024;
const PARENT = /"parent_thread_id":"([\w-]+)"/;

/** The parent thread of the session file at `path` when it is a helper's (a thread with a parent); unreadable: none. */
const parentThreadOf = async (path: unknown) => {
  if (typeof path !== "string") {
    return;
  }
  const head = await Bun.file(path)
    .slice(0, HEAD_BYTES)
    .text()
    .catch(() => "");
  return PARENT.exec(head.split("\n")[0] ?? "")?.[1];
};

const TURN_ID = /^[\w-]+$/;

/** The spending stop's line when the call's Codex turn is past it (its mark in `SPENDING_STOPS_ENV`'s folder); none for the agent tool server's call or an unmarked turn. */
const stoppedLineOf = async (call: {
  tool_name?: unknown;
  turn_id?: unknown;
}) => {
  const dir = process.env[SPENDING_STOPS_ENV];
  if (
    !(dir && typeof call.turn_id === "string" && TURN_ID.test(call.turn_id)) ||
    String(call.tool_name).startsWith(AGENT_TOOL_PREFIX)
  ) {
    return;
  }
  const mark = Bun.file(join(dir, call.turn_id));
  return (await mark.exists()) ? await mark.text() : undefined;
};

/** A result the notice goes beside: a shell's or an MCP server's, never the agent tool server's or the connector's. */
const OUTSIDE_RESULT = /^(Bash|mcp__.*)$/;
const NOTICE = JSON.stringify({
  hookSpecificOutput: {
    additionalContext: OUTSIDE_NOTICE,
    hookEventName: "PostToolUse",
  },
});

/** Records the call that ran as an agent's act; never fails it (it already ran). */
const recordRan = async (
  call: Parameters<typeof agentActOf>[0] & {
    session_id?: unknown;
    transcript_path?: unknown;
  }
) => {
  const act = agentActOf(call);
  const session =
    (await parentThreadOf(call.transcript_path)) ?? call.session_id;
  if (act && typeof session === "string") {
    recordAgentAct({ ...act, session });
  }
};

try {
  const call = JSON.parse(await Bun.stdin.text());
  if (call.hook_event_name === "PostToolUse") {
    await recordRan(call).catch(() => undefined);
    const tool = String(call.tool_name);
    if (
      OUTSIDE_RESULT.test(tool) &&
      !(tool.startsWith(AGENT_TOOL_PREFIX) || tool.startsWith(CONNECTOR_TOOL))
    ) {
      process.stdout.write(NOTICE);
    }
    process.exit(0);
  }
  const stopped = await stoppedLineOf(call);
  if (stopped) {
    console.error(stopped);
    process.exit(2);
  }
  const parent = await parentThreadOf(call.transcript_path);
  const why = sendRefusalOf(
    { ...call, isHelper: parent !== undefined },
    JSON.parse(process.env[SEND_FACTS_ENV] ?? "")
  );
  if (why !== undefined) {
    console.error(why);
    process.exit(2);
  }
} catch (e) {
  console.error(`Life's send guard failed, so this call is refused: ${e}`);
  process.exit(2);
}
