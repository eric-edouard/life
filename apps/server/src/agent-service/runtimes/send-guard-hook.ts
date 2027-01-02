import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import {
  isLocalTaskOf,
  recordAgentAct,
  rootSessionOf,
  turnRecipientsOf,
} from "../../core/agent-acts";
import type { GuardedCall, SendFacts } from "./tool-guard";
import {
  AGENT_TOOL_PREFIX,
  CONNECTOR_TOOL,
  DELEGATED_NOTICE,
  OUTSIDE_NOTICE,
} from "./tool-results";

// The send guard's hook: the embedded T3 runs it as its `toolHooks` before and after every tool call of every driver
// (`guardToolHooksOf`, `send-guard-env.ts`). It reads T3's call on stdin and the row's facts from `SEND_FACTS_ENV`;
// before a call it exits 2 with the refusal on stderr, which T3 shows the agent; a task delegated to an instance its
// turn's scope leaves out is refused too (`delegationRefusalOf`, the turn's recipients by its root session). Any failure refuses (fails closed).
// Kept apart from Life's command line so a tool call waits for this file alone (`scripts/packaging/helper.ts` bundles it).
// After the call it never fails it: it records the call as an agent's act (`core/agent-acts.ts`) under the turn's
// session (T3's thread, or a delegated task's root's: `rootSessionOf`), once it ran, never when it was asked; and gives
// a shell's or an MCP server's result but the agent tool server's `OUTSIDE_NOTICE` beside it, and a delegated task's
// `DELEGATED_NOTICE` (`tool-results.ts`). The connector's reads come wrapped from their source: none.

/** `SendFacts` as passed in `SEND_FACTS_ENV`. */
const SendFactsSchema = z.object({
  owner: z.string().optional(),
  t3EnvironmentId: z.string().optional(),
});

/** A call as T3's tool hooks hand it (Life's T3 patch 0004), whatever the driver. */
const T3ToolCall = z.object({
  event: z.enum(["preToolUse", "postToolUse"]),
  input: z.unknown(),
  isSubagent: z.boolean(),
  threadId: z.string().min(1),
  toolName: z.string().min(1),
});
type T3ToolCall = z.infer<typeof T3ToolCall>;

/** A shell's command as one line: a string as given, an argv joined. */
const commandOf = (input: unknown) => {
  const fields = (input ?? {}) as { cmd?: unknown; command?: unknown };
  const command = fields.command ?? fields.cmd;
  return Array.isArray(command) ? command.join(" ") : command;
};

/** Every driver's shell tool, by the name it gives T3 (Claude Code's `Bash`, Codex's `exec_command`/`shell`, Pi's `bash`). */
const SHELLS = new Set([
  "Bash",
  "bash",
  "exec_command",
  "local_shell",
  "shell",
  "shell_command",
]);

/** T3's call as the guard reads it, said once here: every driver's shell is `Bash` (PowerShell keeps its own name). Pure. */
const guardedCallOf = (c: T3ToolCall): GuardedCall =>
  SHELLS.has(c.toolName)
    ? {
        isHelper: c.isSubagent,
        tool_input: { command: commandOf(c.input) },
        tool_name: "Bash",
      }
    : { isHelper: c.isSubagent, tool_input: c.input, tool_name: c.toolName };

/** A result the notice goes beside: a shell's or an MCP server's, never the agent tool server's or the connector's. */
const isOutsideResult = (c: GuardedCall) =>
  /^(Bash|PowerShell|powershell|mcp__.*)$/.test(c.tool_name) &&
  !(
    c.tool_name.startsWith(AGENT_TOOL_PREFIX) ||
    c.tool_name.startsWith(CONNECTOR_TOOL)
  );

try {
  // Bundled under `resources/apps/server/src/agent-service/runtimes/send-guard-hook.js` (5 levels below `prompts/`):
  // set LIFE_CODE_DIR for this short-lived hook alone so prompt reads find `prompts/` without leaking into agent shells.
  const codeRoot = join(import.meta.dir, "..", "..", "..", "..", "..");
  if (
    (process.env.LIFE_CODE_DIR === undefined ||
      process.env.LIFE_CODE_DIR === "") &&
    existsSync(join(codeRoot, "prompts"))
  ) {
    process.env.LIFE_CODE_DIR = codeRoot;
  }
  const { agentActOf } = await import("./action-classifier");
  const {
    NO_TOOLS_THREAD,
    PLUGIN_READS_THREAD,
    delegationRefusalOf,
    mainHelperRefusalOf,
    providerAskRefusalOf,
    providerPublishRefusalOf,
    readsRefusalOf,
    SEND_FACTS_ENV,
    sendRefusalOf,
    T3_ENVIRONMENT_ID_FILE_ENV,
    T3_OWN_TOOL,
  } = await import("./tool-guard");
  const raw = T3ToolCall.parse(JSON.parse(await Bun.stdin.text()));
  const call = guardedCallOf(raw);
  if (raw.event === "postToolUse") {
    try {
      const act =
        raw.threadId.startsWith(PLUGIN_READS_THREAD) ||
        raw.threadId.startsWith(NO_TOOLS_THREAD)
          ? undefined
          : agentActOf(call);
      if (act) {
        recordAgentAct({ ...act, session: rootSessionOf(raw.threadId) });
      }
    } catch {
      // It already ran: a record that fails never fails the call.
    }
    const notices = [
      ...(isOutsideResult(call) ? [OUTSIDE_NOTICE] : []),
      ...(/__(delegate_task|task_status)$/.test(call.tool_name)
        ? [DELEGATED_NOTICE]
        : []),
    ];
    if (notices.length > 0) {
      process.stdout.write(
        JSON.stringify({ additionalContext: notices.join("\n\n") })
      );
    }
    process.exit(0);
  }
  const facts: SendFacts = SendFactsSchema.parse(
    JSON.parse(process.env[SEND_FACTS_ENV] ?? "")
  );
  const isT3Tool = T3_OWN_TOOL.test(raw.toolName);
  if (isT3Tool && facts.t3EnvironmentId === undefined) {
    const idFile = process.env[T3_ENVIRONMENT_ID_FILE_ENV];
    if (idFile !== undefined && idFile !== "") {
      try {
        const id = readFileSync(idFile, "utf8").trim();
        if (id.length > 0) {
          facts.t3EnvironmentId = id;
        }
      } catch {
        // Missing or unreadable environment-id fails closed in `tool-guard.ts`.
      }
    }
  }
  const root = isT3Tool ? rootSessionOf(raw.threadId) : raw.threadId;
  const why =
    readsRefusalOf(raw.threadId, raw.toolName) ??
    providerAskRefusalOf(raw.threadId, raw.toolName) ??
    providerPublishRefusalOf(raw) ??
    mainHelperRefusalOf(raw.threadId, raw.toolName) ??
    (isT3Tool
      ? delegationRefusalOf(raw.toolName, raw.input, turnRecipientsOf(root), {
          isLocalTask: (taskId) => isLocalTaskOf(taskId, root),
          t3EnvironmentId: facts.t3EnvironmentId,
        })
      : undefined) ??
    sendRefusalOf(call, facts);
  if (why !== undefined) {
    process.stderr.write(`${why}\n`);
    process.exit(2);
  }
} catch (e) {
  process.stderr.write(
    `Life's send guard failed, so this call is refused: ${String(e)}\n`
  );
  process.exit(2);
}
