import { z } from "zod";

// Life's fixed names, which its settings use too: the model engines, the sources, the agent's word.

/**
 * The model engine he chooses for every step (apps/server/src/models/llm.ts, his `engine` setting); the bench names one
 * per run (`LIFE_LLM`). claude and codex: the owner's subscriptions, through their CLIs; allmodels and openrouter: his
 * API keys, one per router of the engine's routes (`routesOf`).
 */
export const Engine = z.enum(["claude", "codex", "allmodels", "openrouter"]);

export type Engine = z.infer<typeof Engine>;

/**
 * The fewest characters a token holds, a low bound on purpose: a text of n characters is at most n / CHARS_PER_TOKEN
 * tokens. So what is sized by it fits, and a count of tokens made with it is a ceiling. Here, not in `models/`, so the
 * guard's and pi's bundles read it without the model layer.
 */
export const CHARS_PER_TOKEN = 3;

/**
 * The word stored for his agent, whatever its name: an ask's `target`, its source's name and its units' sender. Never
 * shown (what Life shows is the agent's name, an ask's `after.agent`).
 */
export const AGENT_WORD = "agent";

/**
 * The line that ends an agent's own post on GitHub, on a repo he listed for it (`desk.agentPostRepos`): the send guard
 * lets no other post through, and the GitHub source reads a post ending with it as his agent's, not his.
 */
export const AGENT_POST_SIGNATURE =
  "— Posted by an AI agent for this account, not reviewed before posting.";

/**
 * The commands that write as him, by the verbs that do (`true`: the command itself): refused under the desk
 * (`LIFE_DESK_AGENT`, set on every desk agent's tools), as their twin in the send guard (`desk/runtimes/send-guard.ts`)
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
  // Pairing, including listing grants, belongs to the owner; desk agents use their existing door.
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
 * its desk door, so an agent never writes as him. A mirror, not an import: the guard is bundled alone (`send-guard-hook.ts`).
 */
export const CONNECTOR_WRITES = [
  "act_in_chat",
  "answer_decision",
  "ask_main_session",
  "change_appointment",
  "change_chat_marks",
  "change_design",
  "change_directory_entry",
  "change_registered_agent",
  "change_setting",
  "change_todo_item",
  "correct_memory",
  "delete_from_memory",
  "open_mac_step",
  "record_instruction",
  "request_decision",
  "revoke_paired_app",
  "tell_life",
];

/** The built-in agent his words about his registered agents are asked of (`change_registered_agent`): the desk, which keeps its own list. */
export const DESK_AGENT = "desk";

/** The heading an ask's rules open with in its system prompt (the desk's `Open`, `isAsk`): its last part, so the question cases' replay keys on it alone (`scripts/model-replay.ts`). */
export const RULES_HEADING = "# Life's rules";

/**
 * Life's developer contact: where a caretaker's feedback mail goes, a card's draft sent only on his Send (his ruling of
 * 22 Nov 2026: "Bug reports should be an email to me"). Public on purpose: the scrub skips it.
 */
export const DEVELOPER_CONTACT = "feedback@ericedouard.com";

/** Who asks Life's own checks (its guesses). */
export const LIFE_ASKER = "life";

/** Who asked a decision from his own app's token (no agent claim): a role, like `LIFE_ASKER`, never an agent's name. */
export const OWNER_ASKER = "owner";

/** The askers that are roles, not agents: none may name one of his agents, or it would read and withdraw their cards. */
export const ROLE_ASKERS = [DESK_AGENT, OWNER_ASKER, LIFE_ASKER];

/** What a check is, for counting: a decision, an ending, a new matter, a guessed person, a Contacts card Life cannot place (`contacts card`), a name it cannot place, a voice, a guess that may be someone else going by its whole name (`same person`), a matter's step that is his (`your move`), someone of his directory who may be at an organization of it (`at organization`). */
export const DecisionGroup = z.enum([
  "fix",
  "agent question",
  "ending",
  "new matter",
  "guessed person",
  "contacts card",
  "name",
  "voice",
  "same person",
  "your move",
  "at organization",
]);
export type DecisionGroup = z.infer<typeof DecisionGroup>;

/** A reading's level, in the same words wherever a model reads one: the gate's urgency and importance of an agent's card. */
export const Level = z.enum(["low", "normal", "high"]);
export type Level = z.infer<typeof Level>;

/** A standing agent's role, one active or stopped at most of each: `caretaker` (fixes what Life got wrong, on his complaint through Ask Life), `main` (the main session: answers his words through Ask Life). Every other agent is a worker, with no role. */
export const AgentRole = z.enum(["caretaker", "main"]);
export type AgentRole = z.infer<typeof AgentRole>;

/** The runtimes the desk drives (`desk/runtimes/`), by name. */
export const RuntimeName = z.enum(["claude", "codex", "pi"]);
export type RuntimeName = z.infer<typeof RuntimeName>;
/** pi, pinned in Life: every install runs it, so it is the runtime a start falls to when his settings name none, and the one an agent with no session takes when its own can't run (the owner's word of 22 Nov 2026). */
export const BUILT_IN_RUNTIME: RuntimeName = "pi";

/** The runtime that runs on `engine`'s own sign-in: Claude's or Codex's, else pi (OpenRouter, allmodels.io, none). */
export const runtimeOfEngine = (engine?: Engine): RuntimeName =>
  engine === "claude" || engine === "codex" ? engine : BUILT_IN_RUNTIME;

/** A web search provider, by the name his `desk.webSearch` gives it (`web-search/backend.ts`). */
export const WebSearchProviderName = z.enum([
  "brave",
  "perplexity-search",
  "serpapi",
  "serper",
  "tavily",
]);
export type WebSearchProviderName = z.infer<typeof WebSearchProviderName>;

/**
 * What each runtime is and can do, read wherever code would otherwise test a runtime's name: `word`, the program as
 * its maker calls it (as he reads it); `canListInHisClaudeApp`, its sessions listed in his Claude app's sidebar, where
 * the Life plugin runs in them, while the desk runs on his default login (`isDeskInHisClaudeApp`). What a runtime does (`paused`, `continueOnMac`) is on its `Runtime` (`desk/runtimes/contract.ts`).
 */
export const RUNTIME_CAPABILITIES: Record<
  RuntimeName,
  {
    canListInHisClaudeApp: boolean;
    /** Who its turns are spent with (spending's provider): Claude's and Codex's plans, or OpenRouter on Life's key. */
    spentWith: "claude" | "codex" | "openrouter";
    word: string;
  }
> = {
  claude: {
    canListInHisClaudeApp: true,
    spentWith: "claude",
    word: "Claude Code",
  },
  codex: { canListInHisClaudeApp: false, spentWith: "codex", word: "Codex" },
  pi: { canListInHisClaudeApp: false, spentWith: "openrouter", word: "pi" },
};

/** Runtime `runtime`'s capabilities (`RUNTIME_CAPABILITIES`), none for a runtime the desk doesn't know (a test's). */
export const capabilitiesOf = (runtime: string) =>
  RUNTIME_CAPABILITIES[runtime as RuntimeName] as
    | (typeof RUNTIME_CAPABILITIES)[RuntimeName]
    | undefined;

/** Every source in cut order (the one dependency-safe source inventory driving `SourceName`, `Settings`, and `DESCRIPTORS`). */
export const SOURCE_NAMES = [
  "voice",
  "imessage",
  "whatsapp",
  "phone",
  "line",
  "instagram",
  "messenger",
  "telegram",
  "linkedin",
  "github",
  "mail",
  "gmail",
  "notes",
  "claude",
  "chatgpt",
  "told-life",
  AGENT_WORD,
  "git",
  "screen",
  "apple-health",
  "photos",
] as const;

/** Where a unit or an observation comes from. */
export const SourceName = z.enum(SOURCE_NAMES);

export type SourceName = z.infer<typeof SourceName>;

/** A network's own id (WhatsApp's `…@lid`, a bridge's `@…:server`), Life's own `inf_…` id or bare digits: no one reads it as who someone is. */
const NETWORK_ID = /@lid$|^@[^@\s]+:|^inf_|^\d+$/;

/** Whether he can read a name, handle or address as someone (a name, a phone, an email): never a network's own id. */
export const isReadableHandle = (handle: string) => !NETWORK_ID.test(handle);
