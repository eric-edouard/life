// The door's wire: what the desk writes and serves and the Life plugin reads, said once. The desk's door files
// (`apps/server/src/agent-service/runtimes/session-tool-credentials.ts` writes them, the plugin's hooks read them), its paths
// (`apps/server/src/agent-service/registered-agent-tools/agent-tool-server.ts` serves them) and the names his Claude app's sidebar files agents under.
// Imports nothing: Claude Code runs a copy of the plugin's folder.

/** An agent's door, as its door file holds it (`matcher`: the tools its send guard reads): never shown to the model. */
export interface SessionToolCredentials {
  agent: string;
  key: string;
  matcher: string;
  url: string;
}

/** A door file's text as its `Door`, or null when it is not one. */
export function parseSessionToolCredentials(
  text: string
): SessionToolCredentials | null {
  let d: unknown;
  try {
    d = JSON.parse(text);
  } catch {
    return null;
  }
  const { agent, key, matcher, url } = (d ?? {}) as Record<string, unknown>;
  return typeof agent === "string" &&
    typeof key === "string" &&
    typeof matcher === "string" &&
    typeof url === "string"
    ? { agent, key, matcher, url }
    : null;
}

/** Where the door files sit under Life's state folder: one per session of an agent, `<session id>.json`. */
export const DOORS_SUBDIR = "desk/doors";

/** His own Life's door files under `home`: in Life.app's state folder (`DOORS_SUBDIR`). */
export const doorsDirOf = (home: string) =>
  `${home}/Library/Application Support/Life/state/${DOORS_SUBDIR}`;

/** A session id a door file may be named by: a runtime's session id. */
export const SESSION_ID = /^[\w-]{1,100}$/;

/** The door's paths for one agent (`/<path>/<agt_…>`), as the desk serves them. */
export const DOOR_PATH =
  /^\/(?<path>mcp|reads|guard|spending)\/(?<agent>agt_[0-9a-f]+)$/u;

/** Agent `agent`'s door URLs on the desk at `origin`: its tools, the connector's reads, the send guard, the spending stop. */
export const doorUrlsOf = (origin: string, agent: string) => ({
  guard: `${origin}/guard/${agent}`,
  mcp: `${origin}/mcp/${agent}`,
  reads: `${origin}/reads/${agent}`,
  spending: `${origin}/spending/${agent}`,
});

/** The door URLs beside door URL `url` (any of them: its origin and agent read off it); none when it is not one. */
export const doorUrlsAt = (
  url: string
): ReturnType<typeof doorUrlsOf> | undefined => {
  const at = new URL(url);
  const agent = DOOR_PATH.exec(at.pathname)?.groups?.agent;
  return agent === undefined ? undefined : doorUrlsOf(at.origin, agent);
};

/** A parsed JSON value as an object's fields; none when it is not one. */
const fieldsOf = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === "object" && v !== null && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v))
    : undefined;

/** The field naming a guarded call's tool, as Claude's hooks name it. */
const TOOL_NAME = "tool_name";

/** What `POST /guard/<agt_…>` takes: one tool call as its hook read it (its tool in `tool_name`, its input in `tool_input`), the hook's other fields kept beside it. */
export type GuardBody = Record<string, unknown> &
  Record<typeof TOOL_NAME, string> & { isHelper?: boolean };

/** Whether fields `f` are a guard's call. */
const isGuardBody = (f: Record<string, unknown>): f is GuardBody =>
  typeof f[TOOL_NAME] === "string" &&
  (f.isHelper === undefined || typeof f.isHelper === "boolean");

/** A body as the guard's call; none when it is not one. */
export const parseGuardBody = (v: unknown): GuardBody | undefined => {
  const f = fieldsOf(v);
  return f !== undefined && isGuardBody(f) ? f : undefined;
};

/** What `POST /spending/<agt_…>` takes: `usd`, billed so far in the turn; none when it is not one. */
export const parseSpend = (v: unknown): { usd: number } | undefined => {
  const usd = fieldsOf(v)?.usd;
  return typeof usd === "number" && usd >= 0 ? { usd } : undefined;
};

/** The guard's answer: `refusal`, null (on the wire) when the call may run; none for a body that is not one. */
export const parseGuardAnswer = (
  v: unknown
): { refusal: string | null } | undefined => {
  const refusal = fieldsOf(v)?.refusal;
  return typeof refusal === "string" || refusal === null
    ? { refusal }
    : undefined;
};

/** The spending stop's answer: `stop`, the line that ends the turn, null (on the wire) while under it; none for a body that is not one. */
export const parseSpendingAnswer = (
  v: unknown
): { stop: string | null } | undefined => {
  const stop = fieldsOf(v)?.stop;
  return typeof stop === "string" || stop === null ? { stop } : undefined;
};

/** A fetch as the plugin's `$.http.fetch` answers: the status and the body read as text. */
export type Fetch = (
  url: string,
  init?: { body?: string; headers?: Record<string, string>; method?: string }
) => Promise<{ status: number; text: string }>;

const OK = 200;
/** An event's `data:` prefix, before its JSON. */
const DATA = "data:";

/** One JSON-RPC call to the door (stateless MCP over HTTP): its result. Throws on any failure. */
export const rpc = async (
  fetch: Fetch,
  door: Pick<SessionToolCredentials, "key" | "url">,
  method: string,
  params: object
): Promise<unknown> => {
  const r = await fetch(door.url, {
    body: JSON.stringify({ id: 1, jsonrpc: "2.0", method, params }),
    headers: {
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${door.key}`,
      "content-type": "application/json",
    },
    method: "POST",
  });
  // The answer comes as one event (`data: {...}`) or as plain JSON.
  const data = r.text.split("\n").find((l) => l.startsWith(DATA));
  const body = fieldsOf(JSON.parse(data ? data.slice(DATA.length) : r.text));
  const error = fieldsOf(body?.error);
  if (r.status !== OK || error !== undefined) {
    throw new Error(
      typeof error?.message === "string"
        ? error.message
        : `the door answered ${r.status}`
    );
  }
  return body?.result;
};

/** Calls door tool `name`: its text, and whether the door refused it. */
export const callRegisteredAgentTool = async (
  fetch: Fetch,
  door: Pick<SessionToolCredentials, "key" | "url">,
  name: string,
  args: object
): Promise<{ isError: boolean; text: string }> => {
  const r = fieldsOf(
    await rpc(fetch, door, "tools/call", { arguments: args, name })
  );
  const content = Array.isArray(r?.content) ? r.content : [];
  return {
    isError: r?.isError === true,
    text: content
      .map((c) => {
        const t = fieldsOf(c)?.text;
        return typeof t === "string" ? t : "";
      })
      .join("\n"),
  };
};

/**
 * The tools that only read or write his files (Claude's, Codex's and pi's names): what they hold is never sent, so the
 * guard reads none of it (`send-guard.ts`), and the plugin passes them even while Life is down. A script one writes is
 * guarded when a shell runs it.
 */
export const FILE_TOOLS = new Set([
  "Edit",
  "Glob",
  "Grep",
  "LS",
  "MultiEdit",
  "NotebookEdit",
  "Read",
  "Write",
  "apply_patch",
  "edit",
  "find",
  "grep",
  "ls",
  "read",
  "write",
]);

/** His Claude app's sidebar section his agents' sessions sit in (`host/agents/claude-app-listing.ts` reads it). */
export const AGENTS_SECTION = "Life Agents";

/** How the desk titles an agent's session (`settle-agent-turn.ts`): the sidebar files every such session. */
export const AGENT_TITLE = "Agent: ";
