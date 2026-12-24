import { UNLINKED } from "../../core/agent-acts";
import { FILE_TOOLS } from "../../core/agent-tool-wire";
import { isOtherOpenRouterModel } from "../../core/model-selection";
// The send guard: what an agent of his own Life may not send by itself (his word of 20 Nov 2026: "yes you can add it":
// the tools that put words in front of another person in his name, outside a card, are refused; everything else keeps
// full power). Pure: the rules over one tool call and the facts its row passes (`SendFacts`), and `agentActOf`, what a
// call does for the action log. Its hook (`send-guard-hook.ts`) runs as the embedded T3's tool hooks before every tool
// call of every driver whatever its name, so a tool that comes later is guarded as it comes; nothing goes in his own config.
// Partial on purpose (SECURITY.md): it reads a call's text, so any other app or site, a tab already open on WhatsApp, a script that
// builds its address, `curl` to a service's API, or another program the agent starts get past it.
import { changesOf } from "../../core/session-exchanges";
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

/** What the row knows at spawn and the hook can't read itself: his own addresses and name. */
export interface SendFacts {
  ownAddresses: string[];
  owner?: string;
}

/** The environment variable that carries `SendFacts` to the guard outside the agent service's process (the hook). */
export const SEND_FACTS_ENV = "LIFE_SEND_FACTS";

/** WhatsApp's pages, never opened, and the two apps never driven (his word of 24 Dec 2026: "cut it back"). */
export const MESSAGING_SITES = /\b(web\.whatsapp\.com|wa\.me)/i;
/** A tool that opens a page, and a shell command that does, by the program it starts: a search naming one passes. */
const PAGE_TOOL = /browser|chrome|playwright|navigate|fetch|computer.?use/i;
const PAGE_COMMAND =
  /(?:^\s*|[;&|(\n]\s*|\b(?:npx|bunx|sudo)\s+|\/c\s+)(?:\w+=\S*\s+)*(?:\S*[\\/])?(?:open|xdg-open|start|start-process|explorer|osascript|playwriter|agent-browser|agent-desktop)(?:\.exe|@[\w.-]+)?(?=\s|$)/i;
export const MESSAGING_APPS = /\b(Messages|WhatsApp)\b/;
const QUOTED = /'[^']*'|"[^"]*"/g;
const COMPUTER_USE = /computer.?use/i;
const AGENT_DESKTOP = /\bagent-desktop\b/;
const SEND_TOOL = /(^|_)(send|reply|forward)(_|$)/i;
const EVENT_TOOL = /(^|_)(create|update)_event$/;
const EMAIL = /[\w.+-]+@[\w-]+(\.[\w-]+)+/g;
const SEND_COMMANDS = [
  /\bsend-mailmessage\b/i,
  /\bgog\b[^\n|;&]*\bgmail\b[^\n|;&]*\b(send|reply|reply-all|replyall|forward|fwd|post)\b/,
  /\bgog\b[^\n|;&]*\bcalendar\b[^\n|;&]*--attendees?\b/,
  /\bimsg\s+send\b/,
  // Life's iMessage automation (`sources/imessage/imessage-app.ts`): every command of it acts in Messages in his name, and its
  // live test sends into his own chat: his tap only.
  /\bimessage-cli\b/,
  /\bimessage-automation\s+check\b/,
  /\bosascript\b.*application\s+\\?"(Messages|Mail)\\?".*\bsend\b/is,
];
const RESEND = /\bresend\b[^\n|;&]*\bsend\b/;
/** resend's sender options, whose address is no recipient. */
const SENDER = /--(from|reply-to)[=\s]+("[^"]*"|'[^']*'|\S+)/g;
/** The `bun life` commands that write as him (`OWNER_WRITES`, `host/cli.ts`, read here), by the CLI's name or its entry file; dash tokens before the command or verb never bypass it. */
const LIFE_OWNER_WRITE = new RegExp(
  `\\blife(-entry\\.ts)?(?:\\s+-\\S+)*\\s+(${Object.entries(OWNER_WRITES)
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

const CARD =
  "Ask him with a card instead (`submit_request_for_owner` with the message as its draft): Life sends it on his yes.";

/** A call's text: a shell call's command, nothing of a file tool's, else its whole input. */
const textOf = (c: GuardedCall) => {
  const input = c.tool_input as { command?: unknown } | undefined;
  if (FILE_TOOLS.includes(c.tool_name)) {
    return "";
  }
  return c.tool_name === "Bash" && typeof input?.command === "string"
    ? input.command
    : JSON.stringify(c.tool_input ?? {});
};

/** Whether the call opens a page. Quoted words are no command: `rg "a|open b"` opens nothing. */
const isPageOpen = (c: GuardedCall, text: string) =>
  c.tool_name === "Bash"
    ? PAGE_COMMAND.test(text.replace(QUOTED, "q"))
    : PAGE_TOOL.test(c.tool_name);

/** The addresses in `text` that are not his. */
const othersIn = (text: string, own: string[]) =>
  (text.match(EMAIL) ?? []).filter(
    (a) => !own.some((o) => o.toLowerCase() === a.toLowerCase())
  );

/**
 * Life's embedded T3's own MCP servers, as every runtime names their tools (`mcp__t3-code__…`, `mcp__t3_code_direct__…`):
 * launching, steering and reading Life's internal threads, scheduling, changing embedded T3's servers. This holds on every
 * driver, whatever its config; a full-power turn still keeps normal local access to the owner's own personal T3 on the machine.
 */
const T3_OWN_TOOL = /^mcp__t3[-_]code(?:[-_]direct)?__/i;

/** The start of a read-only turn's T3 thread id: Life names every such thread so (`t3-runtime.ts`), never another. */
export const READS_THREAD = "life-reads-";

/** A provider's lookup of its deferred tools' schemas (Claude Code's, Codex's and Pi's), by exact name: it runs nothing. */
const SCHEMA_LOOKUPS = new Set(["ToolSearch", "tool_search"]);

/**
 * Why a call on a read-only turn's thread (`READS_THREAD`) is refused: any but its two tool servers', whose own role
 * lists hold it to reads (no host file, shell, write, web, helper or T3 tool). Its provider's schema lookup (`SCHEMA_LOOKUPS`) runs. Undefined on any other thread. Pure.
 */
export const readsRefusalOf = (threadId: string, toolName: string) =>
  threadId.startsWith(READS_THREAD) &&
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
  threadId.startsWith(MAIN_THREAD) &&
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
    threadId.startsWith(MAIN_THREAD)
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
 * 23 Dec 2026, after an agent put a picture on a claude.ai page). Its pages alone run on the main session's own thread,
 * where the owner's words arrive: the owner may ask for that provider's, and the session judges it (`LIFE_WEB_PAGES`).
 * It says what to do instead. Undefined for any other call. Pure.
 */
export const providerPublishRefusalOf = (c: {
  input: unknown;
  isSubagent: boolean;
  threadId: string;
  toolName: string;
}) => {
  if (PROVIDER_PAGES.test(c.toolName)) {
    return c.threadId.startsWith(MAIN_THREAD) && !c.isSubagent
      ? undefined
      : "Life's send guard refused this (a provider's own page): a link to share is Life's own web page (`create_web_page_draft`). When the owner asked for this provider's own, say so in the result: the main session alone makes it.";
  }
  return PROVIDER_PUBLISHES.test(c.toolName) ||
    (CLAUDE_HELPER.has(c.toolName) &&
      fieldOf(c.input, "isolation") === "remote")
    ? "Life's send guard refused this (outside this computer): work runs here. Show things in the answer or result, a drawing as `life:visual`; a link to share is Life's own web page (`create_web_page_draft`)."
    : undefined;
};

/**
 * T3's task tools, the one part of its servers an agent uses (native delegation, any provider on this Mac: the owner's
 * ruling of 18 Dec 2026). Life stops what is left when the turn ends (`t3-runtime.ts`).
 */
const T3_TASK_TOOL =
  /__(delegate_task|task_status|task_cancel|orchestrator_capabilities)$/;

/** Field `key` of a tool's input, if it is an object. Pure. */
const fieldOf = (input: unknown, key: string): unknown =>
  typeof input === "object" && input !== null
    ? new Map(Object.entries(input)).get(key)
    : undefined;

/** Whether `delegate_task`'s target names another environment, or can't be read to tell. Pure. */
function isElsewhere(input: unknown) {
  let target = fieldOf(input, "target");
  if (typeof target === "string") {
    try {
      target = JSON.parse(target) as unknown;
    } catch {
      return true;
    }
  }
  if (target === undefined || target === null) {
    return false;
  }
  return (
    typeof target !== "object" ||
    ("environmentId" in target &&
      target.environmentId !== undefined &&
      target.environmentId !== null)
  );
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

/**
 * Why a task delegated by `toolName` is refused under its turn's scope (`recipients`, `turnRecipientsOf`): one that names
 * no instance, one the scope leaves out, or one from a child thread not yet linked to its turn (or whose turn ended) while a limit holds. Undefined for any other call, or when no scope limits the turn. Pure.
 */
export function delegationRefusalOf(
  toolName: string,
  input: unknown,
  recipients: readonly string[] | typeof UNLINKED | undefined
) {
  if (
    recipients === undefined ||
    !T3_OWN_TOOL.test(toolName) ||
    !toolName.endsWith("delegate_task")
  ) {
    return undefined;
  }
  if (recipients === UNLINKED) {
    return "Life has not yet linked this thread to the turn that delegated it, or its turn ended, and a scope may limit who sees its work: try once more, then stop.";
  }
  const instance = fieldOf(targetOf(input), "providerInstanceId");
  return typeof instance === "string" && recipients.includes(instance)
    ? undefined
    : `This work's scope lets only ${recipients.join(", ") || "no agent program"} see it (his agent choices per scope): name one as \`target.providerInstanceId\`.`;
}

/** Why an embedded T3 tool call `c` is refused: any but a task tool, or a task in another environment. */
function t3RefusalOf(c: GuardedCall, f: SendFacts) {
  // 23 Dec 2026: refused here with the thread tools' words, the main session ended its turn and its render died with it.
  if (c.tool_name.endsWith("__t3_background_wait")) {
    return "This wait does nothing here: background commands stop when your turn ends. Stay in the turn until the command is done and its result delivered, or hand the work on. For a reply or a date, use Life's own wait if you have one.";
  }
  if (!T3_TASK_TOOL.test(c.tool_name)) {
    return briefText("send-guard-t3-refusal.v2", [], {
      owner: f.owner ?? "the owner",
    });
  }
  if (c.tool_name.endsWith("delegate_task")) {
    const model = fieldOf(targetOf(c.tool_input), "model");
    if (typeof model === "string" && isOtherOpenRouterModel(model.trim()))
      return "OpenRouter uses DeepSeek Flash.";
    return isElsewhere(c.tool_input)
      ? "A delegated task runs on this Mac only: leave out `target.environmentId`."
      : undefined;
  }
  return c.tool_name.endsWith("orchestrator_capabilities") &&
    (fieldOf(c.tool_input, "environmentId") ?? null) !== null
    ? "Delegated tasks run on this Mac only: leave out `environmentId`."
    : undefined;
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
      c.isHelper && c.tool_name.startsWith(AGENT_TOOL_PREFIX)
        ? "A helper can't use the agent tool server: give what you found to the agent that started you, which acts on it."
        : undefined,
  },
  {
    name: "T3's own tools",
    why: (c, _text, f) =>
      T3_OWN_TOOL.test(c.tool_name) ? t3RefusalOf(c, f) : undefined,
  },
  {
    name: "WhatsApp on the web",
    why: (c, text) =>
      MESSAGING_SITES.test(text) && isPageOpen(c, text)
        ? `Agents don't open WhatsApp on the web. ${CARD}`
        : undefined,
  },
  {
    name: "Messages or WhatsApp driven",
    why: (c, text) =>
      (COMPUTER_USE.test(c.tool_name) ||
        (c.tool_name === "Bash" && AGENT_DESKTOP.test(text))) &&
      MESSAGING_APPS.test(text)
        ? `Agents don't drive Messages or WhatsApp. ${CARD}`
        : undefined,
  },
  {
    name: "a connector's send",
    why: (c) => {
      const tool = c.tool_name.split("__").at(-1) ?? "";
      return c.tool_name.startsWith("mcp__") &&
        c.tool_name !== `${AGENT_TOOL_PREFIX}forward_owner_ask_to_agent` &&
        (SEND_TOOL.test(tool) || tool === "respond_to_event")
        ? `Agents don't send, reply, forward or answer invitations. A draft is fine. ${CARD}`
        : undefined;
    },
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
    why: (c, text) =>
      c.tool_name === "Bash" && LIFE_OWNER_WRITE.test(text)
        ? "Agents don't ask Life or change his instructions as him. Ask him through your registered agent tools (`submit_request_for_owner` there)."
        : undefined,
  },
  {
    name: "an invitation to others",
    why: (c, _text, f) =>
      EVENT_TOOL.test(c.tool_name) &&
      othersIn(
        JSON.stringify(
          (c.tool_input as { attendees?: unknown } | undefined)?.attendees ?? []
        ),
        f.ownAddresses
      ).length > 0
        ? `An event with attendees other than him invites them. ${CARD}`
        : undefined,
  },
  {
    name: "a send command",
    why: (c, text) =>
      c.tool_name === "Bash" && SEND_COMMANDS.some((r) => r.test(text))
        ? `Agents don't send messages or mail. ${CARD}`
        : undefined,
  },
  {
    name: "resend to others",
    why: (c, text, f) => {
      if (c.tool_name !== "Bash" || !RESEND.test(text)) {
        return undefined;
      }
      const named = text.replace(SENDER, "").match(EMAIL) ?? [];
      return named.length > 0 &&
        othersIn(named.join(" "), f.ownAddresses).length === 0
        ? undefined
        : `resend goes only to his own addresses (${f.ownAddresses.join(", ") || "none known"}), named with --to. ${CARD}`;
    },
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
  const raw = textOf(call);
  const text = powershell
    ? raw
        .toLowerCase()
        .replaceAll(/\b(life|gog|resend)(?:\.exe)?["']?(?=\s)/g, "$1")
    : raw;
  for (const rule of SEND_RULES) {
    const why =
      rule.why(call, raw, f) ??
      (powershell ? rule.why(call, text, f) : undefined);
    if (why) {
      return `Life's send guard refused this (${rule.name}): ${why}`;
    }
  }
  return undefined;
}

/** Programs that only read: a shell call running nothing else is no act. */
const READ_PROGRAMS = new Set([
  "[",
  "cat",
  "cd",
  "date",
  "diff",
  "echo",
  "file",
  "git diff",
  "git log",
  "git show",
  "git status",
  "grep",
  "head",
  "jq",
  "ls",
  "printf",
  "pwd",
  "rg",
  "sleep",
  "sort",
  "stat",
  "tail",
  "test",
  "tree",
  "true",
  "wc",
  "which",
]);
/** A subcommand (`push` of `git push`): a short lowercase word, never a path, a flag, or a value with digits. */
const SUBCOMMAND = /^[a-z][a-z-]{0,19}$/;
const PROGRAM = /^[\w.+-]+$/;
const SETS_ENV = /^\w+=/;
/** What separates the commands of one shell line; the `&` of a redirection (`2>&1`, `&>`) separates none. */
const COMMANDS = /&&|\|\||[;|\n()`]|(?<!>)&(?!>)/;
const SPACES = /\s+/;
/** A write to a file by redirection (`>`, `>>`), never an fd duplication (`2>&1`) or `/dev/null`; quoted text is one word, never shell. */
const FILE_REDIRECT = /(^|[^<>\d-])\d*>>?\s*(?!&|\/dev\/null\b)[^\s|;&]/;
/** How a redirection's write is named in the action log: never its path. */
const REDIRECT_WRITE = "> file";
const SHELL_TOOLS = new Set(["Bash", "bash"]);
/** An outside tool that only reads, by its name's start. */
const READ_TOOL =
  /^(read|get|list|search|find|fetch|query|describe|show|view)/i;

/** The programs `command` runs, each with its subcommand (`git push`), the read-only ones left out, and `> file` when it writes a file by redirection; never an argument. */
export function programsOf(command: string) {
  const programs = command.split(COMMANDS).flatMap((part) => {
    const words = part.trim().split(SPACES);
    const at = words.findIndex((w) => !SETS_ENV.test(w));
    const program = words[at]?.split("/").at(-1) ?? "";
    if (at === -1 || !PROGRAM.test(program)) {
      return [];
    }
    const sub = words[at + 1] ?? "";
    const run = SUBCOMMAND.test(sub) ? `${program} ${sub}` : program;
    return READ_PROGRAMS.has(run) || READ_PROGRAMS.has(program) ? [] : [run];
  });
  if (FILE_REDIRECT.test(command.replace(QUOTED, "q"))) {
    programs.push(REDIRECT_WRITE);
  }
  return [...new Set(programs)];
}

/**
 * What a call that ran did beyond reading (`core/agent-acts.ts`): a shell's programs, the files a writer changed, an
 * outside tool's name; none for a read, the agent tool server's or the connector's. Never a command's arguments or a tool's input.
 */
export function agentActOf(
  c: GuardedCall
): { target: string; tool: string } | undefined {
  const tool = c.tool_name;
  if (tool.startsWith(AGENT_TOOL_PREFIX) || tool.startsWith(CONNECTOR_TOOL)) {
    return undefined;
  }
  const input = (c.tool_input ?? {}) as { command?: unknown };
  if (tool.toLowerCase() === "powershell") {
    // A cmdlet's next word can be private data, not a subcommand. Record only its name.
    const name =
      typeof input.command === "string"
        ? /^\s*([a-z]+-[a-z]+)(?=\s|$)/i.exec(input.command)?.[1]
        : undefined;
    return { target: name ?? "", tool };
  }
  if (SHELL_TOOLS.has(tool)) {
    const programs =
      typeof input.command === "string" ? programsOf(input.command) : [];
    return programs.length > 0
      ? { target: programs.join(", "), tool }
      : undefined;
  }
  // Codex's `apply_patch` hands its patch as `command` (its hook's shape, which T3 passes as is).
  const { files } = changesOf(
    tool,
    tool === "apply_patch" ? input.command : c.tool_input
  );
  if (files) {
    return { target: files.join(", "), tool };
  }
  if (
    tool.startsWith("mcp__") &&
    !READ_TOOL.test(tool.split("__").at(-1) ?? "")
  ) {
    return { target: "", tool };
  }
  return undefined;
}
