// What the Life plugin asks the agent service, as plain functions over a fetch passed in (the module's `$.http.fetch`, or a test's
// handler), and the agent tool server files it reads (the module's `$.fs.read`). The agent service decides everything: which session is an agent's, what its agent tool server does, what the send guard refuses.
// Nothing here holds a rule of Life's but which turns are his.

import type { Fetch, SessionToolCredentials } from "../agent-tool-wire";
import {
  agentToolUrlsOf,
  parseGuardAnswer,
  parseSessionToolCredentials,
  rpc,
  SESSION_ID,
} from "../agent-tool-wire";

/** One of the registered agent tools, as its `tools/list` gives it. */
export interface RegisteredAgentTool {
  description?: string;
  inputSchema?: Record<string, unknown>;
  name: string;
}

/** Whether a prompt is one he sent himself: typed in the app (`composer`) or on his phone through Remote Control (`bridge`). */
export const isHisTurn = (kind: string) =>
  kind === "composer" || kind === "bridge";

/** Whether a call goes through the send guard: the tools the agent service's matcher names (`SEND_GUARD_HOOK.matcher`). */
export const isGuarded = (matcher: string, tool: string) =>
  new RegExp(`^(?:${matcher})$`).test(tool);

/** A file's text as the module's `$.fs.read` gives it; rejects when the file is missing. */
export type ReadFile = (path: string) => Promise<string>;

/**
 * The agent tool server of the agent whose session `session` is, from that session's session credential file in `dir` (the agent service writes one for each
 * session of an agent), or null when it has none: no agent's.
 */
export async function lookUpSession(
  read: ReadFile,
  dir: string,
  session: string
) {
  if (!SESSION_ID.test(session)) {
    return null;
  }
  const text = await read(`${dir}/${session}.json`).catch(() => null);
  if (text === null) {
    return null;
  }
  const agentToolConnection = parseSessionToolCredentials(text);
  if (!agentToolConnection) {
    throw new Error(`${session}.json is not a session credential file`);
  }
  return agentToolConnection;
}

/** The registered agent tools, as the agent service lists them. */
export const registeredAgentTools = async (
  fetch: Fetch,
  agentToolConnection: SessionToolCredentials
) =>
  (
    (await rpc(fetch, agentToolConnection, "tools/list", {})) as {
      tools: RegisteredAgentTool[];
    }
  ).tools;

/** Why the agent service's send guard refuses tool call `tool` with `input`, or null when it may run; any failure refuses it. It asks the
 * agent tool server the session credential file names (`agentToolConnection.url`), so a Life on another port is reached too. */
export async function guardRefusalOf(
  fetch: Fetch,
  agentToolConnection: SessionToolCredentials,
  tool: string,
  input: object
) {
  try {
    const r = await fetch(
      agentToolUrlsOf(
        new URL(agentToolConnection.url).origin,
        agentToolConnection.agent
      ).guard,
      {
        body: JSON.stringify({ tool_input: input, tool_name: tool }),
        headers: {
          authorization: `Bearer ${agentToolConnection.key}`,
          "content-type": "application/json",
        },
        method: "POST",
      }
    );
    if (r.status !== 200) {
      throw new Error(`the agent service answered ${r.status}`);
    }
    const answer = parseGuardAnswer(JSON.parse(r.text));
    if (answer === undefined) {
      throw new Error("the agent service answered no refusal");
    }
    return answer.refusal;
  } catch (e) {
    return `Life's send guard failed, so this call is refused: ${e}`;
  }
}
