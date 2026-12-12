// The two lists of what writes as him, mirrored by the send guard (`agent-service/runtimes/send-guard.ts`), which is bundled alone: no imports.

/**
 * The commands that write as him, by the verbs that do (`true`: the command itself): refused under the agent service
 * (`LIFE_DESK_AGENT`, set on every registered agent's tools), as their twin in the send guard (`agent-service/runtimes/send-guard.ts`)
 * refuses them in an agent's shell (`send-guard.test.ts` checks each). Life's own agents never write as him.
 */
export const OWNER_WRITES: Record<string, true | readonly string[]> = {
  agents: ["change"],
  ai: true,
  ask: true,
  backup: ["start"],
  bridge: ["add", "link", "remove"],
  "change-directory-entry": true,
  "chat-marks": true,
  "chat-sync": ["join-proof", "double-puppet"],
  connect: true,
  "connect-google": true,
  design: ["set", "reset-all", "undo", "save", "publish"],
  "imessage-automation": ["off", "check"],
  init: true,
  instructions: ["add", "replace", "end", "delete"],
  // Pairing, including listing grants, belongs to the owner; registered agents use their existing door.
  pair: true,
  "send-guard": ["repos"],
  settings: ["set", "reset", "mac-step"],
  "setup-languages": true,
  "sign-in": true,
  voice: ["key", "sign-in-chatgpt"],
  "web-address": ["pick", "own-domain"],
};

/**
 * His connector's tools that write (each definition in `host/http/tools/` whose `access` is not `read`, on or off; a
 * test in `host/http/tools/connector-tools.test.ts` checks this mirror exactly): the send guard refuses them to an agent on any server but
 * its agent service door, so an agent never writes as him. A mirror, not an import: the guard is bundled alone (`send-guard-hook.ts`).
 */
export const CONNECTOR_WRITES = [
  "act_in_chat",
  "answer_request_for_owner",
  "ask_life",
  "remove_or_restore_life_appointment",
  "change_local_chat_state",
  "change_design",
  "change_directory_entry",
  "change_registered_agent",
  "change_setting",
  "change_todo_item",
  "correct_memory",
  "delete_from_memory",
  "open_mac_setup_step",
  "apply_owner_instruction",
  "submit_request_for_owner",
  "revoke_paired_app",
  "save_owner_words_to_memory",
];
