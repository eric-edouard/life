import { FILE_TOOLS } from "../../../../claude-plugin/agent-tool-wire";
// The send guard: what an agent of his own Life may not send by itself (his word of 20 Nov 2026: "yes you can add it":
// the tools that put words in front of another person in his name, outside a card, are refused; everything else keeps
// full power). Pure: the rules over one tool call and the facts its row passes (`SendFacts`), and `agentActOf`, what a
// call does for the action log. Claude runs it in the SDK's `hooks.PreToolUse` (`sendGuardHookOf`,
// `claude/claude-query-options.ts`), Codex as a `PreToolUse` command hook (`send-guard-hook.ts`), pi in its extension
// (`pi-extension.ts`), before every tool call whatever its name, so a tool that comes later is guarded as it comes;
// nothing goes in his own config.
// Partial on purpose (SECURITY.md): it reads a call's text, so a tab already open on a messaging site, a script that
// builds its address, `gh api` or `curl` to a service's API, or another program the agent starts get past it.

import { AGENT_POST_SIGNATURE } from "../../core/life-names";
import { changesOf } from "../../core/session-exchanges";
import { CONNECTOR_WRITES, OWNER_WRITES } from "../../core/write-allowlists";
import { AGENT_TOOL_PREFIX, CONNECTOR_TOOL } from "./tool-results";

/** A tool call as both runtimes hand it to a `PreToolUse` hook. */
export interface GuardedCall {
  /** A helper's call (a subagent the agent started: Claude's `agent_id`, a Codex thread with a parent), never the agent's own. */
  isHelper?: boolean;
  tool_input?: unknown;
  tool_name: string;
}

/** What the row knows at spawn and the hook can't read itself: his own addresses and the repos an agent may post to itself. */
export interface SendFacts {
  ownAddresses: string[];
  postRepos: string[];
}

/** The environment variable that carries `SendFacts` to the guard outside the agent service's process (the hook, pi's extension). */
export const SEND_FACTS_ENV = "LIFE_SEND_FACTS";

/** The environment variable that names the folder of Codex turns past their spending stop (`markTurnStopped`), for the hook. */
export const SPENDING_STOPS_ENV = "LIFE_SPENDING_STOPS";

/**
 * Codex's hook (Claude's SDK hook and the Life plugin's agent tool server, through `writeSessionToolCredentialFile`, take only its `matcher`): a shell
 * command, the same text everywhere (Codex trusts it by its hash), any failure a refusal (exit 2). The script is checked
 * first: `bun` given no file prints its help and exits 0.
 */
export const SEND_GUARD_HOOK = {
  command:
    '[ -f "$LIFE_SEND_GUARD" ] && BUN_BE_BUN=1 "$LIFE_BUN" "$LIFE_SEND_GUARD" || exit 2',
  matcher: ".*",
};

const MESSAGING_SITES =
  /\b(web\.whatsapp\.com|wa\.me|messenger\.com|instagram\.com\/direct|mail\.google\.com|linkedin\.com\/messaging|web\.telegram\.org|line\.me|chat\.line\.biz)/i;
const MESSAGING_APPS =
  /\b(Messages|WhatsApp|Mail|Telegram|LINE|Beeper|Signal|Messenger)\b/;
const COMPUTER_USE = /computer.?use/i;
const AGENT_DESKTOP = /\bagent-desktop\b/;
const SEND_TOOL = /(^|_)(send|reply|forward)(_|$)/i;
const EVENT_TOOL = /(^|_)(create|update)_event$/;
const EMAIL = /[\w.+-]+@[\w-]+(\.[\w-]+)+/g;
const SEND_COMMANDS = [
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
const GH_POST = /\bgh\s+(issue\s+(comment|create)|pr\s+(comment|review))\b/;
const GH_REPO = /(?:--repo|-R)[=\s]+["']?([\w.-]+\/[\w.-]+)/g;
/** The signature ends the body: a closing quote, a line end or the command's end follows it. */
const ENDS_BODY = /^\s*(["']|\n|$)/;

/**
 * A tool name shortened to fit or to tell twins apart: what is left, then `_` and a hash, 12 hex from Codex
 * (`fit_callable_parts_with_hash`, codex-mcp's `tools.rs`) or 8 from pi (`createMcpToolName`, pi-mcp's `naming.js`);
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
  if (FILE_TOOLS.has(c.tool_name)) {
    return "";
  }
  return c.tool_name === "Bash" && typeof input?.command === "string"
    ? input.command
    : JSON.stringify(c.tool_input ?? {});
};

/** The addresses in `text` that are not his. */
const othersIn = (text: string, own: string[]) =>
  (text.match(EMAIL) ?? []).filter(
    (a) => !own.some((o) => o.toLowerCase() === a.toLowerCase())
  );

/** Why a `gh` post is refused: a repo it names is not one he listed, or its body does not end with the signature. */
function ghRefusalOf(command: string, f: SendFacts) {
  const repos = [...command.matchAll(GH_REPO)].map((m) => m[1] ?? "");
  if (repos.length === 0) {
    return "Name the repo with --repo: posts go only to the repos he listed for agents.";
  }
  const unlisted = repos.find(
    (repo) => !f.postRepos.some((r) => r.toLowerCase() === repo.toLowerCase())
  );
  if (unlisted) {
    return `He has not listed ${unlisted} for agents' posts. ${CARD}`;
  }
  const at = command.lastIndexOf(AGENT_POST_SIGNATURE);
  return at >= 0 &&
    ENDS_BODY.test(command.slice(at + AGENT_POST_SIGNATURE.length))
    ? undefined
    : `End the body (given with --body, not a file) with this line: ${AGENT_POST_SIGNATURE}`;
}

/** Each rule: why it refuses the call, or undefined when it doesn't. */
const SEND_RULES: {
  name: string;
  why: (c: GuardedCall, text: string, f: SendFacts) => string | undefined;
}[] = [
  {
    // A helper works for the agent that started it: its agent tool server (finish, cards, waits) is that agent's alone, as on pi.
    name: "a helper through the agent tool server",
    why: (c) =>
      c.isHelper && c.tool_name.startsWith(AGENT_TOOL_PREFIX)
        ? "A helper can't use the agent tool server: give what you found to the agent that started you, which acts on it."
        : undefined,
  },
  {
    name: "a messaging site",
    why: (_c, text) =>
      MESSAGING_SITES.test(text)
        ? `Agents don't open a messaging site. ${CARD}`
        : undefined,
  },
  {
    name: "a messaging app driven",
    why: (c, text) =>
      (COMPUTER_USE.test(c.tool_name) ||
        (c.tool_name === "Bash" && AGENT_DESKTOP.test(text))) &&
      MESSAGING_APPS.test(text)
        ? `Agents don't drive a messaging app. ${CARD}`
        : undefined,
  },
  {
    name: "a connector's send",
    why: (c) => {
      const tool = c.tool_name.split("__").at(-1) ?? "";
      return c.tool_name.startsWith("mcp__") &&
        c.tool_name !== `${AGENT_TOOL_PREFIX}forward_owner_ask_to_agent` &&
        c.tool_name !== `${AGENT_TOOL_PREFIX}send_coding_brief_to_t3` &&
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
      // pi cuts the whole `mcp__<server>__<tool>`: cut inside the server's id, nothing of the tool is left to read.
      const isCutInServer = parts.length < 3 && SHORTENED.test(tool);
      // The agent tool server is `desk` (`claude-query-options.ts`, `codex-app-runtime.ts`), named whole: a server id that only starts with `desk__` is not it.
      return c.tool_name.startsWith("mcp__") &&
        c.tool_name !== `mcp__desk__${tool}` &&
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
        return;
      }
      const named = text.replace(SENDER, "").match(EMAIL) ?? [];
      return named.length > 0 &&
        othersIn(named.join(" "), f.ownAddresses).length === 0
        ? undefined
        : `resend goes only to his own addresses (${f.ownAddresses.join(", ") || "none known"}), named with --to. ${CARD}`;
    },
  },
  {
    name: "a GitHub post",
    why: (c, text, f) =>
      c.tool_name === "Bash" && GH_POST.test(text)
        ? ghRefusalOf(text, f)
        : undefined,
  },
];

/** Why the call is refused (the first rule that refuses it), or undefined when it may run. Pure. */
export function sendRefusalOf(
  c: GuardedCall,
  f: SendFacts
): string | undefined {
  const text = textOf(c);
  for (const rule of SEND_RULES) {
    const why = rule.why(c, text, f);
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
const QUOTED = /'[^']*'|"[^"]*"/g;
/** How a redirection's write is named in the action log: never its path. */
const REDIRECT_WRITE = "> file";
const SHELL_TOOLS = new Set(["Bash", "bash", "powershell"]);
/** An outside tool that only reads, by its name's start. */
const READ_TOOL =
  /^(read|get|list|search|find|fetch|query|describe|show|view)/i;

/** The programs `command` runs, each with its subcommand (`git push`), the read-only ones left out, and `> file` when it writes a file by redirection; never an argument. */
export function programsOf(command: string) {
  const programs = command.split(COMMANDS).flatMap((part) => {
    const words = part.trim().split(SPACES);
    const at = words.findIndex((w) => !SETS_ENV.test(w));
    const program = words[at]?.split("/").at(-1) ?? "";
    if (at < 0 || !PROGRAM.test(program)) {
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
  if (SHELL_TOOLS.has(tool)) {
    const programs =
      typeof input.command === "string" ? programsOf(input.command) : [];
    return programs.length > 0
      ? { target: programs.join(", "), tool }
      : undefined;
  }
  // Codex's `apply_patch` hands its patch as `command` (live, 4 Dec 2026).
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
