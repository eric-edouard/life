import { createHmac } from "node:crypto";
import { join } from "node:path";
import type { SessionToolCredentials } from "../../../../claude-plugin/agent-tool-wire";
import {
  doorUrlsOf,
  SESSION_ID,
} from "../../../../claude-plugin/agent-tool-wire";
import { SECRET_DIRS, secretIn, writePrivate } from "../../core/secret";
import { DOOR_PORT } from "../../host/connector/connector-http";
import { SEND_GUARD_HOOK } from "./send-guard";

// Each registered agent's door: its address and its key, `HMAC(deskKey, its id)`, derived, never stored but in its
// sessions' door files. Apart from the door's server (`agent-tool-server.ts`), which checks it, so what starts a session
// (`agent-turns/settle-agent-turn.ts`) needs no server.

/** The key of agent `id`'s door. */
export const keyOf = (id: string) =>
  createHmac("sha256", secretIn("deskKey")).update(id).digest("hex");

/** Where agent `id`'s session reaches its door, and the key it shows there. */
export const agentToolConnectionOf = (id: string) => ({
  key: keyOf(id),
  url: doorUrlsOf(`http://127.0.0.1:${DOOR_PORT}`, id).mcp,
});

/**
 * The door files: one per session of an agent, `<session ref>.json`, beside the desk's key and as private (0600): its
 * agent's door (`{ agent, key, url, matcher }`, the send guard's tool matcher), which the Life plugin reads in a session
 * he opens himself (`apps/claude-plugin/hooks/door.ts`). Derived from the desk's key: deleting one loses nothing, the
 * door rewrites them all at its start (`startAgentToolServer`); a secret, never exported (`SECRET_DIRS`).
 */
export const DOORS_DIR = SECRET_DIRS.deskDoors;
/** Writes the door file of agent `agent`'s session `ref` (`DOORS_DIR`); a ref no file can be named by gets none. */
export function writeSessionToolCredentialFile(
  agent: string,
  ref: string,
  dir = DOORS_DIR
) {
  if (!SESSION_ID.test(ref)) {
    return;
  }
  const door: SessionToolCredentials = {
    agent,
    ...agentToolConnectionOf(agent),
    matcher: SEND_GUARD_HOOK.matcher,
  };
  writePrivate(join(dir, `${ref}.json`), JSON.stringify(door));
}
