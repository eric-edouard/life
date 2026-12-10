// The door's wire: what the desk writes and serves and the Life plugin reads, said once. The desk's door files
// (`apps/server/src/desk/runtimes/door-keys.ts` writes them, the plugin's hooks read them), its paths
// (`apps/server/src/desk/door/desk-door.ts` serves them) and the names his Claude app's sidebar files agents under.
// Imports nothing: Claude Code runs a copy of the plugin's folder.

/** An agent's door, as its door file holds it (`matcher`: the tools its send guard reads): never shown to the model. */
export interface Door {
  agent: string;
  key: string;
  matcher: string;
  url: string;
}

/** A door file's text as its `Door`, or null when it is not one. */
export function parseDoor(text: string): Door | null {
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
export const DOOR_PATH = /^\/(mcp|reads|guard|spending)\/(agt_[0-9a-f]+)$/;

/** Agent `agent`'s door URLs on the desk at `origin`: its tools, the connector's reads, the send guard, the spending stop. */
export const doorUrlsOf = (origin: string, agent: string) => ({
  guard: `${origin}/guard/${agent}`,
  mcp: `${origin}/mcp/${agent}`,
  reads: `${origin}/reads/${agent}`,
  spending: `${origin}/spending/${agent}`,
});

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
