// The two lists of what writes as him, mirrored by the send guard (`agent-service/runtimes/send-guard.ts`), which is bundled alone: no imports.

/**
 * The mark of a process under one of Life's registered agents: each of Life's T3 provider instances (Codex, Claude, Pi;
 * `agent-service/runtimes/t3/`) puts it in the environment of the runtime T3 starts, so every tool an agent runs
 * inherits it. Not secret, the same for every agent (an instance serves them all); `host/cli.ts` refuses
 * `OWNER_WRITES` under it.
 */
export const UNDER_AGENT_ENV = "LIFE_AGENT_SERVICE_AGENT";
/** `UNDER_AGENT_ENV` set, as an instance's environment carries it. */
export const UNDER_AGENT: Readonly<Record<string, string>> = {
  [UNDER_AGENT_ENV]: "1",
};

/**
 * The commands that write as him, by the verbs that do (`true`: the command itself): refused under a registered agent
 * (`UNDER_AGENT_ENV`, in every agent's tool environment), as their twin in the send guard (`agent-service/runtimes/send-guard.ts`)
 * refuses them in an agent's shell (`send-guard.test.ts` checks each). Life's own agents never write as him.
 */
export const OWNER_WRITES: Record<string, true | readonly string[]> = {
  // His agent accounts on the embedded T3 (setup's Agents page): turned on, signed in, installed, updated, or paired.
  "agent-service": ["providers", "t3-pair"],
  agents: ["change"],
  ai: true,
  ask: true,
  // `unsaved-key` prints his recovery key: setup alone shows it.
  backup: ["start", "unsaved-key", "key-saved"],
  bridge: ["add", "link", "remove"],
  "change-directory-entry": true,
  "change-todo-item": true,
  "chat-marks": true,
  "chat-sync": ["join-proof", "double-puppet"],
  "computer-screen": ["ask", "forget", "install-ocr"],
  "connect-google": true,
  design: ["set", "reset-all", "undo"],
  "encrypt-storage": true,
  "gog-keyring": true,
  "imessage-automation": ["off", "check"],
  import: true,
  init: true,
  instructions: ["add", "replace", "end", "delete", "convert-v2"],
  // A finished night may mail him its report.
  memory: ["answer-request-for-owner", "correct", "delete", "nightly"],
  // Moving, parking, resuming, finishing or restoring a Life instance belongs to the owner alone.
  move: ["prepare", "resume", "restore", "finish"],
  // Pairing, including listing grants, belongs to the owner; registered agents use their existing door.
  pair: true,
  // Peer pairing, trust widening, pause/resume and unpairing belong to the owner alone.
  peer: true,
  // Installing, toggling, managing secrets or removing local plugins belongs to the owner alone.
  plugin: ["install", "enable", "disable", "remove", "secret"],
  // Parked-Mac satellite pairing and lifecycle belong to the owner alone.
  satellite: true,
  settings: [
    "choose",
    "set",
    "reset",
    "mac-step",
    "setup-report",
    "report-failure",
    "report-usage",
    "never-sleep",
  ],
  "setup-languages": true,
  "sign-in": true,
  // Whose voice Life obeys, his backup password, voice archives and stopping voice belong to him alone.
  voice: ["owner-confirm", "backup-password", "import", "export", "stop"],
  "web-address": ["pick", "change", "own-domain"],
};

/**
 * His connector's tools that write (each definition in `host/http/tools/` whose `access` is not `read`, on or off; a
 * test in `host/http/tools/connector-tools.test.ts` checks this mirror exactly): the send guard refuses them to an agent on any server but
 * its agent service door, where each write rests on a checked quote of his words, so an agent never writes as him unchecked. A mirror, not an import: the guard is bundled alone (`send-guard-hook.ts`).
 */
export const CONNECTOR_WRITES = [
  "act_in_chat",
  "answer_request_for_owner",
  "ask_life",
  "remove_or_restore_life_appointment",
  "change_ai_account",
  "change_local_chat_state",
  "change_design",
  "change_directory_entry",
  "change_registered_agent",
  "change_setting",
  "change_todo_item",
  "correct_memory",
  "delete_from_memory",
  "manage_connected_life",
  "mint_pairing_code",
  "sleep_host",
  "open_mac_setup_step",
  "apply_owner_instruction",
  "reconnect_messaging_network",
  "remove_messaging_network",
  "request_owner_face_id",
  "ask_owner_to_unlock_host",
  "submit_request_for_owner",
  "revoke_paired_app",
  "save_owner_words_to_memory",
];
