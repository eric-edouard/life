import { UNLINKED } from "../../core/agent-acts";
import { CHAT_LOOKUPS } from "../../core/agent-tool-wire";
// The tool guard: the few calls an agent of his own Life may not make, all of them Life's own doors (writing to Life as
// him, T3's threads, the provider's pages). No app, site or mail program is named here: what goes out in his name is the
// agent's judgment under its brief (his words of 24 Dec 2026: "We shouldn't have like provider specific messaging
// provider specific instructions in the code. If you just want that, they can ask for it.").
// Pure: the rules over one tool call and the facts its row passes (`SendFacts`). Action-log classification lives in
// `action-classifier.ts`. Its hook (`send-guard-hook.ts`) runs as the embedded T3's tool hooks before every tool
// call of every driver whatever its name, so a tool that comes later is guarded as it comes; nothing goes in his own config.
import { CONNECTOR_WRITES, OWNER_WRITES } from "../../core/write-allowlists";
import { briefText } from "../../models/prompt-parts";
import { AGENT_TOOL_PREFIX, CONNECTOR_TOOL } from "./tool-results";

/** A tool call as the guard reads it (`send-guard-hook.ts` maps T3's call to it): a shell's is `Bash`. */
export interface GuardedCall {
  /** A helper's call (a subagent the agent started: T3's `isSubagent`), never the agent's own. */
  isHelper?: boolean;
  tool_input?: unknown;
  tool_name: string;
}

/** What the row knows at spawn and the hook can't read itself: his name and Life's own embedded T3 environment id. */
export interface SendFacts {
  owner?: string;
  /** Life's own embedded T3 server's `environment-id`: peer tools refuse when missing or matching it. */
  t3EnvironmentId?: string;
}

/** The environment variable that carries `SendFacts` to the guard outside the agent service's process (the hook). */
export const SEND_FACTS_ENV = "LIFE_SEND_FACTS";

/** The environment variable naming the embedded T3 server's `userdata/environment-id` file (set from the launch base). */
export const T3_ENVIRONMENT_ID_FILE_ENV = "LIFE_T3_ENVIRONMENT_ID_FILE";

/** The `bun life` commands that write as him (`OWNER_WRITES`, `host/cli.ts`, read here), by the CLI's name, its entry file or the installed app's helper, matched on the call without its quotes; dash tokens before the command or verb never bypass it. */
const LIFE_OWNER_WRITE = new RegExp(
  `\\blife(-entry\\.ts|\\.exe)?(?:\\s+-\\S+)*\\s+(${Object.entries(OWNER_WRITES)
    .map(([command, verbs]) =>
      verbs === true
        ? command
        : `${command}(?:\\s+-\\S+)*\\s+(${verbs.join("|")})`
    )
    .join("|")})\\b`
);

/**
 * A tool name shortened to fit or to tell twins apart: what is left, then `_` and a hash, 12 hex from Codex
 * (`fit_callable_parts_with_hash`, codex-mcp's `tools.rs`) or 8 hex from shorter MCP tool-name hashers;
 * left: none when the tool's own name was cut whole. Any MCP name ending so reads as shortened: refused when it could be
 * a write, never let through.
 */
const SHORTENED = /^(\w*?)_?[0-9a-f]{8}(?:[0-9a-f]{4})?$/;

/** Whether `tool` (a call's last `__` part) is one of his connector's writes, or what a shortening left of one. */
function isConnectorWrite(tool: string) {
  const left = SHORTENED.exec(tool)?.[1];
  return CONNECTOR_WRITES.some(
    (w) => w === tool || (left !== undefined && w.startsWith(left))
  );
}

/** A shell call's command, or nothing: the one text a rule reads. */
const commandOf = (c: GuardedCall) =>
  c.tool_name === "Bash" &&
  typeof c.tool_input === "object" &&
  c.tool_input !== null &&
  "command" in c.tool_input &&
  typeof c.tool_input.command === "string"
    ? c.tool_input.command
    : "";

/**
 * Life's embedded T3's own MCP servers, as every runtime names their tools (`mcp__t3-code__…`, `mcp__t3_code_direct__…`):
 * launching, steering and reading Life's internal threads, scheduling, changing embedded T3's servers. This holds on every
 * driver, whatever its config; a full-power turn still keeps normal local access to the owner's own personal T3 on the machine.
 */
export const T3_OWN_TOOL = /^mcp__t3[-_]code(?:[-_]direct)?__/i;

/** The start of a read-only turn's T3 thread id: Life names every such thread so (`t3-runtime.ts`), never another. */
export const NO_TOOLS_THREAD = "life-no-tools-";
export const PLUGIN_READS_THREAD = "life-reads-plugin-";
export const READS_THREAD = "life-reads-";

/** A provider's lookup of its deferred tools' schemas (Claude Code's, Codex's and Pi's), by exact name: it runs nothing. */
const SCHEMA_LOOKUPS = new Set(["ToolSearch", "tool_search"]);

/**
 * Why a call on a read-only turn's thread (`READS_THREAD`) is refused: any but its two tool servers', whose own role
 * lists hold it to reads (no host file, shell, write, web, helper or T3 tool). Its provider's schema lookup (`SCHEMA_LOOKUPS`) runs. Undefined on any other thread. Pure.
 */
export const readsRefusalOf = (threadId: string, toolName: string) =>
  threadId.startsWith(NO_TOOLS_THREAD) ||
  (threadId.startsWith(PLUGIN_READS_THREAD) &&
    (!toolName.startsWith(CONNECTOR_TOOL) ||
      !CHAT_LOOKUPS.includes(toolName.slice(CONNECTOR_TOOL.length))))
    ? "This chat cannot use that tool."
    : (threadId.startsWith(READS_THREAD) ||
          threadId.startsWith("life-isolated-reads-")) &&
        !SCHEMA_LOOKUPS.has(toolName) &&
        !toolName.startsWith(AGENT_TOOL_PREFIX) &&
        !toolName.startsWith(CONNECTOR_TOOL)
      ? `Life's send guard refused this (a read-only turn): this turn may use only Life's tools (\`${AGENT_TOOL_PREFIX}*\`, \`${CONNECTOR_TOOL}*\`) and your provider's tool-schema lookup; answer from them.`
      : undefined;

/** The start of the main session's T3 thread ids, the only threads whose answers reach the owner's thread as written. */
export const MAIN_THREAD = "life-main-";

/** What hands work to a helper inside the turn: T3's task tool, Claude Code's and Codex's own. */
const TURN_HELPERS = new Set([
  "delegate_task",
  "Agent",
  "Task",
  "Workflow",
  "spawn_agent",
]);

/**
 * Why the main session starts no helper inside its turn: the turn stays open until the helper ends, so the owner's
 * next words wait behind it, and nothing shows it at work (his words of 23 Dec 2026). A worker does both. Undefined on
 * any other thread. Pure.
 */
export const mainHelperRefusalOf = (threadId: string, toolName: string) =>
  (threadId.startsWith(MAIN_THREAD) ||
    threadId.startsWith("life-isolated-main-")) &&
  TURN_HELPERS.has(toolName.split(/\.|__/u).at(-1) ?? "")
    ? "Life's send guard refused this: a helper inside this turn holds the conversation until it ends, unseen. Start a worker (`change_registered_agent` `start`; `runtime`, `model`, `options` for a program, model or speed he wants) or pass the ask to one (`forward_owner_ask_to_agent`), then end the turn."
    : undefined;

/** A provider's own ask of its user, by exact name: Claude Code's, Codex's two, and the name Pi's extensions give theirs. */
const PROVIDER_ASKS = new Set([
  "AskUserQuestion",
  "request_user_input",
  "request_user_input_async",
  "ask_user_question",
]);

/**
 * Why a provider's own ask of its user is refused, on every thread: it holds the turn until someone answers it in the
 * provider's dialog, which Life never shows. It says what asks him instead. Undefined for any other tool. Pure.
 */
export const providerAskRefusalOf = (threadId: string, toolName: string) => {
  // Codex may name it under a namespace (`message_user.request_user_input`).
  if (!PROVIDER_ASKS.has(toolName.split(/\.|__/u).at(-1) ?? "")) {
    return undefined;
  }
  return `Life's send guard refused this (a provider's own question): nobody sees it, and a turn waits on its answer forever. ${
    threadId.startsWith(MAIN_THREAD) ||
    threadId.startsWith("life-isolated-main-")
      ? "Ask in your answer instead, with a `life:question` block: nothing waits on it, and an answer may come at any time."
      : "Ask on a request card instead (`submit_request_for_owner`), or in your result when you have no such tool, and go on with what doesn't depend on it."
  }`;
};

/** Claude Code's own pages and docs on claude.ai: a tool or a server, by every name its own pattern gives them. */
const PROVIDER_PAGES =
  /^(?:mcp__(?:claude_ai_)?(?:claude-artifacts|Claude_Pages|Claude_Docs)(?:-[0-9a-f]{8})*__\w+|Artifact\w*)$/;
/**
 * A provider's other tools that put content on its servers or show it in its apps, by the names Claude Code gives them:
 * a design, a cloud agent, a claude.ai project, a plugin, a file or notice in the provider's own app.
 */
const PROVIDER_PUBLISHES =
  /^(?:DesignSync|PublishPlugin|PushNotification|RemoteTrigger|SavePlugin|SendToProject\w*|SendUserFile|ShareOnboardingGuide)$/;
/** Claude Code's helper tool, by its two names: `isolation: "remote"` runs the helper on the provider's machine. */
const CLAUDE_HELPER = new Set(["Agent", "Task"]);

/**
 * Why a provider's own way to publish, show or run something outside this computer is refused (the owner's ruling of
 * 23 Dec 2026, after an agent put a picture on a claude.ai page; its pages too, on every thread, the main session's
 * included: the owner gave them up even by name on 23 Dec 2026). It says what to do instead. Undefined for any other
 * call. Pure.
 */
export const providerPublishRefusalOf = (c: {
  input: unknown;
  toolName: string;
}) => {
  if (PROVIDER_PAGES.test(c.toolName)) {
    return "Life's send guard refused this (a provider's own page): a link to share is Life's own web page (`create_web_page_draft`).";
  }
  return PROVIDER_PUBLISHES.test(c.toolName) ||
    (CLAUDE_HELPER.has(c.toolName) &&
      fieldOf(c.input, "isolation") === "remote")
    ? "Life's send guard refused this (outside this computer): work runs here. Show things in the answer or result, a drawing as `life:visual`; a link to share is Life's own web page (`create_web_page_draft`)."
    : undefined;
};

/**
 * Read-only T3 environment and provider discovery tools (allowed on full-power turns; peer-targeted calls still check
 * matter scopes in `delegationRefusalOf`).
 */
const T3_DISCOVERY_TOOL =
  /__(t3_environment_links|t3_environment_read|orchestrator_capabilities)$/;

/**
 * T3's task tools, allowed on full-power turns (local or peer-delegated on unscoped turns; owner's rulings of 18 Dec
 * and 27 Dec 2026). Life stops what is left when the turn ends (`t3-runtime.ts`).
 */
const T3_TASK_TOOL = /__(delegate_task|task_status|task_cancel)$/;

/**
 * Verified T3 peer-forwarding tools (`takesLinkedEnvironment` in embedded T3): allowed only when targeting an explicit
 * non-self linked peer `environmentId` on an unscoped full-power turn. Local-only, config, scheduling, preview, device,
 * pairing, handoff and unknown tools stay refused even when `environmentId` is passed.
 */
const T3_PEER_WORK_TOOL =
  /__(t3_project_list|t3_thread_list|t3_thread_read|t3_thread_search|t3_thread_launch|t3_thread_send|t3_thread_wait|t3_thread_interrupt|t3_thread_update|t3_worktree_list)$/;

/** Field `key` of a tool's input, if it is an object. Pure. */
const fieldOf = (input: unknown, key: string): unknown =>
  typeof input === "object" && input !== null
    ? new Map(Object.entries(input)).get(key)
    : undefined;

/** Trimmed non-empty string, or undefined. Pure. */
const trimmedNonEmpty = (value: unknown): string | undefined => {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

/**
 * A verified peer `environmentId` on `input`: non-empty string strictly distinct from Life's own `selfId`. Returns
 * undefined (fails closed) when `selfId` is unknown or `environmentId` is missing, empty, or equals `selfId` (T3's
 * `remoteTarget` treats `environmentId === selfId` as local embedded T3). Pure.
 */
function peerEnvironmentIdOf(input: unknown, selfId?: string) {
  const own = trimmedNonEmpty(selfId);
  const envId = trimmedNonEmpty(fieldOf(input, "environmentId"));
  return own !== undefined && envId !== undefined && envId !== own
    ? envId
    : undefined;
}

/**
 * Whether `envId` names (or might name) another environment: false only when omitted/null, or when it matches a known
 * `selfId`. Fails closed when `selfId` is unknown or `envId` is non-string/empty. Pure.
 */
function isRemoteEnvironment(envId: unknown, selfId?: string) {
  if (envId === undefined || envId === null) {
    return false;
  }
  const parsed = trimmedNonEmpty(envId);
  const own = trimmedNonEmpty(selfId);
  return parsed === undefined || own === undefined || parsed !== own;
}

/** `delegate_task`'s `target`, read whether given as an object or as JSON text; undefined when it can't be read. Pure. */
function targetOf(input: unknown): unknown {
  const target = fieldOf(input, "target");
  if (typeof target !== "string") {
    return target;
  }
  try {
    return JSON.parse(target) as unknown;
  } catch {
    return undefined;
  }
}

/** Whether `delegate_task`'s `target` was given but is malformed (unparseable JSON, array, or non-object). Pure. */
function hasMalformedTarget(input: unknown) {
  const raw = fieldOf(input, "target");
  if (raw === undefined || raw === null) {
    return false;
  }
  const parsed = targetOf(input);
  return typeof parsed !== "object" || parsed === null || Array.isArray(parsed);
}

/** Context `delegationRefusalOf` reads for scope checks across local and peer T3 tools. */
export interface ScopeGuardContext {
  /** Whether `taskId` is verified as a local delegated task of the current root turn. */
  isLocalTask?: (taskId: string) => boolean;
  /** Life's own embedded T3 environment id. */
  t3EnvironmentId?: string;
}

const UNLINKED_SCOPE_REFUSAL =
  "Life has not yet linked this thread to the turn that delegated it, or its turn ended, and a scope may limit who sees its work: try once more, then stop.";

/** Scope refusal for `delegate_task` when `recipients` is an explicit allowlist. Pure. */
function scopedDelegateRefusalOf(
  input: unknown,
  recipients: readonly string[],
  t3EnvironmentId?: string
) {
  if (hasMalformedTarget(input)) {
    return "This work's scope requires a readable local `target`: pass an object with an allowed `providerInstanceId` and no remote `environmentId`.";
  }
  const target = targetOf(input);
  if (isRemoteEnvironment(fieldOf(target, "environmentId"), t3EnvironmentId)) {
    return "This work's scope keeps delegated tasks on this Mac: leave out `target.environmentId`.";
  }
  const instance = fieldOf(target, "providerInstanceId");
  return typeof instance === "string" && recipients.includes(instance)
    ? undefined
    : `This work's scope lets only ${recipients.join(", ") || "no agent program"} see it (his agent choices per scope): name one as \`target.providerInstanceId\`.`;
}

/**
 * Why a T3 tool call `toolName` is refused under its turn's scope (`recipients`, `turnRecipientsOf`):
 * - unscoped (`recipients === undefined`): never refused here.
 * - `delegate_task`: refused when unlinked, when `target` is malformed or targets another environment, or when
 *   `target.providerInstanceId` is not in `recipients`.
 * - `task_status` / `task_cancel`: refused when unlinked or unless `taskId` is verified local to this turn (prevents
 *   touching a remote task from an earlier unscoped turn on a reused thread).
 * - `T3_PEER_WORK_TOOL` and peer-targeted discovery (`t3_environment_read`, `orchestrator_capabilities` with a remote
 *   `environmentId`): refused on scoped/unlinked turns because T3's `PeerForwarding` forwards the caller's thread
 *   (matter) title and peer provider credentials cannot be checked against local matter scopes.
 * - `t3_environment_links` and local discovery: allowed (no outbound peer call).
 * Pure.
 */
export function delegationRefusalOf(
  toolName: string,
  input: unknown,
  recipients: readonly string[] | typeof UNLINKED | undefined,
  context: ScopeGuardContext = {}
) {
  if (T3_OWN_TOOL.test(toolName) && toolName.endsWith("__delegate_task")) {
    const why = privateTargetRefusal(input);
    if (why) return why;
  }
  if (
    recipients === undefined ||
    !T3_OWN_TOOL.test(toolName) ||
    toolName.endsWith("__t3_environment_links")
  ) {
    return undefined;
  }
  if (toolName.endsWith("delegate_task")) {
    return recipients === UNLINKED
      ? UNLINKED_SCOPE_REFUSAL
      : scopedDelegateRefusalOf(input, recipients, context.t3EnvironmentId);
  }
  if (
    toolName.endsWith("__task_status") ||
    toolName.endsWith("__task_cancel")
  ) {
    if (recipients === UNLINKED) {
      return UNLINKED_SCOPE_REFUSAL;
    }
    const taskId = trimmedNonEmpty(fieldOf(input, "taskId"));
    return taskId !== undefined && context.isLocalTask?.(taskId) === true
      ? undefined
      : "This work's scope allows checking or cancelling only local delegated tasks started in this turn.";
  }
  const isPeerTool =
    T3_PEER_WORK_TOOL.test(toolName) ||
    ((toolName.endsWith("__t3_environment_read") ||
      toolName.endsWith("__orchestrator_capabilities")) &&
      isRemoteEnvironment(
        fieldOf(input, "environmentId"),
        context.t3EnvironmentId
      ));
  if (!isPeerTool) {
    return undefined;
  }
  return recipients === UNLINKED
    ? UNLINKED_SCOPE_REFUSAL
    : "This work's scope keeps peer T3 calls off so its context stays on this Mac.";
}

/**
 * Why an embedded T3 tool call `c` is refused: any tool outside read-only discovery, task tools, or verified
 * peer-forwarding tools targeting an explicit non-self linked peer `environmentId`.
 */
function privateTargetRefusal(input: unknown) {
  const target = targetOf(input);
  const id = trimmedNonEmpty(fieldOf(target, "providerInstanceId"));
  const model = trimmedNonEmpty(fieldOf(target, "model"));
  if (id === "plugin-chat" || model?.startsWith("plugin-chat/") === true)
    return "The chat plugin is private to its own conversation.";
  if (
    id === undefined &&
    trimmedNonEmpty(fieldOf(target, "driverKind")) === "pi"
  )
    return "Name the Pi providerInstanceId for this task.";
  return undefined;
}

function t3RefusalOf(c: GuardedCall, f: SendFacts) {
  // 23 Dec 2026: refused here with the thread tools' words, the main session ended its turn and its render died with it.
  if (c.tool_name.endsWith("__t3_background_wait")) {
    return "This wait does nothing here: background commands stop when your turn ends. Stay in the turn until the command is done and its result delivered, or hand the work on. For a reply or a date, use Life's own wait if you have one.";
  }
  if (T3_DISCOVERY_TOOL.test(c.tool_name)) {
    return undefined;
  }
  if (T3_TASK_TOOL.test(c.tool_name)) {
    if (
      c.tool_name.endsWith("delegate_task") &&
      privateTargetRefusal(c.tool_input)
    )
      return privateTargetRefusal(c.tool_input);
    return c.tool_name.endsWith("delegate_task") &&
      hasMalformedTarget(c.tool_input)
      ? "Could not read `delegate_task` `target`: pass an object (or valid JSON object) or omit `target`."
      : undefined;
  }
  if (
    T3_PEER_WORK_TOOL.test(c.tool_name) &&
    peerEnvironmentIdOf(c.tool_input, f.t3EnvironmentId) !== undefined
  ) {
    return undefined;
  }
  return briefText("send-guard-t3-refusal.v2", [], {
    owner: f.owner ?? "the owner",
  });
}

/** Each rule: why it refuses the call, or undefined when it doesn't. */
const SEND_RULES: {
  name: string;
  why: (c: GuardedCall, text: string, f: SendFacts) => string | undefined;
}[] = [
  {
    // A helper works for the agent that started it: its agent tool server (finish, cards, waits) is that agent's alone.
    name: "a helper through the agent tool server",
    why: (c) =>
      c.isHelper === true && c.tool_name.startsWith(AGENT_TOOL_PREFIX)
        ? "A helper can't use the agent tool server: give what you found to the agent that started you, which acts on it."
        : undefined,
  },
  {
    name: "T3's own tools",
    why: (c, _text, f) =>
      T3_OWN_TOOL.test(c.tool_name) ? t3RefusalOf(c, f) : undefined,
  },
  {
    name: "his connector's writes",
    why: (c) => {
      const parts = c.tool_name.split("__");
      const tool = parts.at(-1) ?? "";
      // A shortened `mcp__<server>__<tool>` cut inside the server's id leaves nothing of the tool name to read.
      const isCutInServer = parts.length < 3 && SHORTENED.test(tool);
      // The agent tool server is `agent_service`, named whole: a server id that only starts with `agent_service__` is not it.
      return c.tool_name.startsWith("mcp__") &&
        c.tool_name !== `mcp__agent_service__${tool}` &&
        (isCutInServer || isConnectorWrite(tool))
        ? "Agents don't write as him through his Life connector. Ask him through your registered agent tools (`submit_request_for_owner` there). If your registered agent tools are missing, say so in one line and stop."
        : undefined;
    },
  },
  {
    // The shell twins of `ask_life` and `apply_owner_instruction`: an agent never writes as him, whatever the environment it runs in.
    name: "his word from a shell",
    why: (_c, text) =>
      LIFE_OWNER_WRITE.test(text.replaceAll(/["']/g, ""))
        ? "Agents don't ask Life or change his instructions as him. Ask him through your registered agent tools (`submit_request_for_owner` there). If your command only mentions one (a search, a commit message), put that text in a file and pass the file (`grep -f`, `git commit -F`)."
        : undefined,
  },
];

/** Why the call is refused (the first rule that refuses it), or undefined when it may run. Pure. */
export function sendRefusalOf(
  c: GuardedCall,
  f: SendFacts
): string | undefined {
  // Windows shell commands are case insensitive. Treat a quoted path to
  // life.exe like its bare command, including after the call operator.
  const powershell = c.tool_name.toLowerCase() === "powershell";
  const call = powershell ? { ...c, tool_name: "Bash" } : c;
  const raw = commandOf(call);
  const text = powershell
    ? raw.toLowerCase().replaceAll(/\b(life)(?:\.exe)?["']?(?=\s)/g, "$1")
    : raw;
  for (const rule of SEND_RULES) {
    const why =
      rule.why(call, raw, f) ??
      (powershell ? rule.why(call, text, f) : undefined);
    if (typeof why === "string" && why !== "") {
      return `Life's send guard refused this (${rule.name}): ${why}`;
    }
  }
  return undefined;
}
