import { createHmac } from "node:crypto";
import { join } from "node:path";
import type { SessionToolCredentials } from "../../../../claude-plugin/agent-tool-wire";
import {
  agentToolUrlsOf,
  SESSION_ID,
} from "../../../../claude-plugin/agent-tool-wire";
import { SECRET_DIRS, secretIn, writePrivate } from "../../core/secret";
import { AGENT_TOOL_PORT } from "../../host/connector/connector-http";
import { SEND_GUARD_HOOK } from "./send-guard";

// Each registered agent's agent tool server: its address and its key, `HMAC(agentServiceKey, its id)`, derived, never stored but in its
// sessions' agent tool server files. Apart from the agent tool server's server (`agent-tool-server.ts`), which checks it, so what starts a session
// (`agent-turns/settle-agent-turn.ts`) needs no server.

/** The key of agent `id`'s agent tool server. */
export const keyOf = (id: string) =>
  createHmac("sha256", secretIn("agentServiceKey")).update(id).digest("hex");

/** Where agent `id`'s session reaches its agent tool server, and the key it shows there. */
export const agentToolConnectionOf = (id: string) => ({
  key: keyOf(id),
  url: agentToolUrlsOf(`http://127.0.0.1:${AGENT_TOOL_PORT}`, id).mcp,
});

/**
 * The agent tool server files: one per session of an agent, `<session ref>.json`, beside the agent service's key and as private (0600): its
 * agent's agent tool server (`{ agent, key, url, matcher }`, the send guard's tool matcher), which the Life plugin reads in a session
 * he opens himself (`apps/claude-plugin/hooks/session-tools.ts`). Derived from the agent service's key: deleting one loses nothing, the
 * agent tool server rewrites them all at its start (`startAgentToolServer`); a secret, never exported (`SECRET_DIRS`).
 */
export const SESSION_TOOL_CREDENTIALS_DIR = SECRET_DIRS.sessionToolCredentials;
/** Writes the session credential file of agent `agent`'s session `ref` (`SESSION_TOOL_CREDENTIALS_DIR`); a ref no file can be named by gets none. */
export function writeSessionToolCredentialFile(
  agent: string,
  ref: string,
  dir = SESSION_TOOL_CREDENTIALS_DIR
) {
  if (!SESSION_ID.test(ref)) {
    return;
  }
  const agentToolConnection: SessionToolCredentials = {
    agent,
    ...agentToolConnectionOf(agent),
    matcher: SEND_GUARD_HOOK.matcher,
  };
  writePrivate(join(dir, `${ref}.json`), JSON.stringify(agentToolConnection));
}
