import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { clock } from "./clock";

// Agents' acts (`AGENT_ACTS`, `core/paths.ts`): what an agent of his did on his Mac beyond reading, one short line per
// call: a shell's programs, the files it wrote, an outside tool it called. Never a command's arguments, a file's contents
// or a tool's input. Written beside the send guard on each runtime, which sees every call (`agentActOf`,
// `agent-service/runtimes/send-guard.ts`): Claude's `PostToolUse`, the guard's hook run again on Codex's `PostToolUse`, pi's `tool_result`: once the call ran;
// read by the action log, which finds the call's assignment by its session and instant. This file stays off
// `core/paths.ts` and `core/files.ts`: pi's loader can't load them, so the file is named by the caller or `AGENT_ACTS_ENV`.

/** The environment variable naming the acts' file to the guard outside the agent service's process (the Codex hook, pi). */
export const AGENT_ACTS_ENV = "LIFE_AGENT_ACTS";

export const AgentAct = z
  .object({
    at: z.iso.datetime({ offset: true }),
    schemaVersion: z.literal(1),
    /** The runtime's session the call ran in (the agent service's `session.ref`). */
    session: z.string().min(1),
    /** What it acted on: the programs a shell ran, the files written; none for an outside tool. */
    target: z.string(),
    tool: z.string().min(1),
  })
  .strict();
export type AgentAct = z.infer<typeof AgentAct>;

/** Appends one act, stamped now, to `file` (none: nowhere). Never throws: a lost line must not fail the agent's call. */
export function recordAgentAct(
  act: Omit<AgentAct, "at" | "schemaVersion">,
  file = process.env[AGENT_ACTS_ENV]
) {
  if (!file) {
    return;
  }
  try {
    const line = AgentAct.parse({
      ...act,
      at: clock().toISOString(),
      schemaVersion: 1,
    });
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, `${JSON.stringify(line)}\n`);
  } catch {
    // best effort
  }
}
