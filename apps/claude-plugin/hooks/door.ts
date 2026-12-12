// What the Life plugin asks the desk, as plain functions over a fetch passed in (the module's `$.http.fetch`, or a test's
// handler), and the door files it reads (the module's `$.fs.read`). The desk decides everything: which session is an agent's, what its door does, what the send guard refuses.
// Nothing here holds a rule of Life's but which turns are his.

import type { Fetch, SessionToolCredentials } from "../agent-tool-wire";
import {
  doorUrlsOf,
  parseGuardAnswer,
  parseSessionToolCredentials,
  rpc,
  SESSION_ID,
} from "../agent-tool-wire";

/** One of the door's tools, as its `tools/list` gives it. */
export interface RegisteredAgentTool {
  description?: string;
  inputSchema?: Record<string, unknown>;
  name: string;
}

/** Whether a prompt is one he sent himself: typed in the app (`composer`) or on his phone through Remote Control (`bridge`). */
export const isHisTurn = (kind: string) =>
  kind === "composer" || kind === "bridge";

/** Whether a call goes through the send guard: the tools the desk's matcher names (`SEND_GUARD_HOOK.matcher`). */
export const isGuarded = (matcher: string, tool: string) =>
  new RegExp(`^(?:${matcher})$`).test(tool);

/** A file's text as the module's `$.fs.read` gives it; rejects when the file is missing. */
export type ReadFile = (path: string) => Promise<string>;

/**
 * The door of the agent whose session `session` is, from that session's door file in `dir` (the desk writes one for each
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
  const door = parseSessionToolCredentials(text);
  if (!door) {
    throw new Error(`${session}.json is not a door file`);
  }
  return door;
}

/** The door's tools, as the desk lists them. */
export const doorTools = async (fetch: Fetch, door: SessionToolCredentials) =>
  (
    (await rpc(fetch, door, "tools/list", {})) as {
      tools: RegisteredAgentTool[];
    }
  ).tools;

/** Why the desk's send guard refuses tool call `tool` with `input`, or null when it may run; any failure refuses it. It asks the
 * door the door file names (`door.url`), so a Life on another port is reached too. */
export async function guardRefusalOf(
  fetch: Fetch,
  door: SessionToolCredentials,
  tool: string,
  input: object
) {
  try {
    const r = await fetch(
      doorUrlsOf(new URL(door.url).origin, door.agent).guard,
      {
        body: JSON.stringify({ tool_input: input, tool_name: tool }),
        headers: {
          authorization: `Bearer ${door.key}`,
          "content-type": "application/json",
        },
        method: "POST",
      }
    );
    if (r.status !== 200) {
      throw new Error(`the desk answered ${r.status}`);
    }
    const answer = parseGuardAnswer(JSON.parse(r.text));
    if (answer === undefined) {
      throw new Error("the desk answered no refusal");
    }
    return answer.refusal;
  } catch (e) {
    return `Life's send guard failed, so this call is refused: ${e}`;
  }
}
