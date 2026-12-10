// The runtime contract: what the desk needs from the program a registered agent's sessions run in (`claude` via
// `claude-sdk-runtime.ts`, `codex` via `codex-app-runtime.ts`, `pi` via `pi-runtime.ts`, all driven by
// `session-runtime.ts`). Each turn is one run the runtime starts: one subprocess whose turn end (`ended`) the desk's
// turn lifecycle settles (`settleAgentTurn`, `desk/agent-turns/settle-agent-turn.ts`). The main session's runs (`talk`) share one process kept open across them.

/**
 * One exchange of a session: `told` (a message it was sent), `said` (its model's words), `did` (a tool call: its name
 * and arguments, with the `files` it changed and the `command` it ran, when it did; a command's `outcome` from its
 * result, `exit N`, `failed` or `ok`, and the test paths its failing output names, `failing`).
 */
export interface Exchange {
  at: string;
  command?: string;
  failing?: string[];
  files?: string[];
  kind: "did" | "said" | "told";
  outcome?: string;
  text: string;
}

/** The variable pi's process gets its door's key in, read by Life's pi extension (its shell strips it). Claude takes the key at `initialize`, never here. */
export const DOOR_KEY_ENV = "LIFE_DESK_KEY";

/**
 * A model silent this long on a request (no header) fails it, which the runtime's own retry asks again (the v4 plan,
 * bundle C): pi's `httpIdleTimeoutMs`, Claude's `CLAUDE_STREAM_FIRST_BYTE_TIMEOUT_MS` (its stream-idle watchdog is on
 * by default, 5 min at least). Codex keeps its own `stream_idle_timeout_ms` (5 min): 0.172 refuses to change a
 * built-in provider's, so its runtime times a silent model itself (`SILENT_CODEX_MS`).
 */
export const SILENT_MODEL_MS = 30_000;

/**
 * The context a desk agent's session holds before it compacts, on every runtime (the owner's word of 4 Dec 2026: 300k,
 * not 200k). What derives from an agent's window (pi's compaction, a tool result kept out, a move's delta) reads it.
 */
export const AGENT_CONTEXT_TOKENS = 300_000;

/** An agent's window on a model of `modelWindow` tokens: `AGENT_CONTEXT_TOKENS`, or the model's own when smaller. */
export const agentWindowOf = (modelWindow: number) =>
  Math.min(modelWindow, AGENT_CONTEXT_TOKENS);

/** Every this many tool calls of a turn's own thread, `Agent.inForce` is said again (Claude, Codex), so a long turn keeps his context fresh. */
export const IN_FORCE_EVERY = 20;

/** The MCP server name of the connector's reads in an agent's session (`mcp__life_connector__<tool>`); `life` is the door's in his own sessions. */
export const READS_SERVER = "life_connector";

/** `send`'s refusal of a session live elsewhere (his app, a terminal): the wake waits for it, never a failed turn. */
export class SessionLive extends Error {}

/** Proven cancellation before a prompt was dispatched to the runtime: the turn claim rolls back cleanly. */
export class PrePromptCancelled extends Error {}

/** How a run ended: `ok` false when it failed (`why`: its stop reason or error), and what it used (none when it failed or the runtime can't say). */
export interface RunEnd {
  ok: boolean;
  usage?: Usage;
  why?: string;
}

/** A turn launched: `begun` settles when its model has answered (rejects with why when it ended first), `ended` when it ends. */
export interface Run {
  begun: Promise<void>;
  ended: Promise<RunEnd>;
  /**
   * The model step under way (one model call: its parallel tool calls share it), as the runtime names it: Claude its
   * message id, pi a count of its messages. None before the first, or on a runtime that names none (Codex).
   */
  step?: () => string | undefined;
}

/** One model call's usage, as pi's assistant messages carry it. */
export interface CallUsage {
  cacheRead: number;
  cacheWrite: number;
  cost?: { total: number; totalFromProvider?: boolean };
  input: number;
  output: number;
  totalTokens: number;
}

/** The turn's tokens, and the whole context of its first and last call (null when the runtime reported none), kept as a record: no decision reads it. */
export interface Usage {
  /** Dollars the provider billed for the run (pi on OpenRouter): none on a plan's runtime; null when a call came without its cost. */
  billedUsd?: number | null;
  contextFirst: number | null;
  contextLast: number | null;
  /** Dollars its web searches cost (`web_search`, pi only): none on a runtime without it; null when a search came without its price. */
  searchUsd?: number | null;
  tokensCached: number;
  tokensIn: number;
  tokensOut: number;
}

/** What a run's model says and does as it goes (`Runtime.talk`): a chunk of its words, that it thinks, a tool call and its state. */
export type Update =
  | { kind: "thinking" }
  | { kind: "words"; text: string }
  | {
      /** The tool's arguments, as the model gave them (on its start). */
      args?: unknown;
      id: string;
      kind: "working";
      state: string;
      title: string;
    };

/** What the desk gives a session it starts or wakes: the agent, where it runs, its model, and its door (its MCP address and key). */
export interface Agent {
  door: { key: string; url: string };
  /** Its effort and model (`modelOf`): null leaves the runtime's own default. */
  effort: string | null;
  folder: string;
  id: string;
  /**
   * What holds on every request (Life's voice, his standing instructions), added after compaction and never part of it:
   * pi re-reads it on each request of the run, another runtime gets it ahead of each message. None: nothing added.
   */
  inForce?: string;
  /**
   * The main session's (role `main`): kept small and quick, for his phone. It reads Life through the connector's reads
   * over stdio (not his connectors, a cloud round trip each), and on Claude and pi starts with none of his skills,
   * global instruction files or connectors and only shell/read tools (`MAIN_SESSION_TOOLS` in `claude-query-options.ts`;
   * `bash`/`read` + `LIFE_PI_MAIN` in `pi-runtime.ts` / `pi-extension.ts`).
   */
  isMainSession?: boolean;
  model: string | null;
  /** OpenRouter/pi routing speed sticky to the session (`fast` for interactive & follow-throughs, `cheap` for background). */
  routeSpeed?: "cheap" | "fast";
  /** What every session of the agent must always hold (`rulesOf`: its brief, the door's contract; the main session's: its brief alone), pinned natively by every runtime (`claude`, `codex`, `pi`) as standing instructions. */
  rules?: string;
  title: string;
}

export interface Runtime {
  /** Why the program can't run now (not installed, not answering); none when it can: the same meaning as `SendPath.block`. */
  block: () => Promise<string | undefined>;
  /**
   * Cancels the desk's run on session `ref` (`start`, `send` or `talk`) and keeps the session open: the run
   * ends `{ ok: false, why: "cancelled" }`. Nothing when none runs on it.
   */
  cancel: (ref: string) => Promise<void>;
  /**
   * Compacts idle session `ref` of `agent` through the runtime's own compaction, its standing instructions pinned as on
   * every open: resolves once compacted, with what it spent when the runtime says, rejects when it
   * did not. Held as the session's kept process, so `state` reads `running` and `stop` aborts it; refused with
   * `SessionLive` while anything else runs it. None: this runtime can't yet.
   */
  compact?: (agent: Agent, ref: string) => Promise<Usage | undefined>;
  /**
   * Opens session `ref` on his Mac for him to continue there (his word, `continue_on_mac`), answering once the Mac says it
   * opened; while open there, `state` says `running` and the desk holds its wakes. None: this runtime can't yet.
   */
  continueOnMac?: (agent: Agent, ref: string) => Promise<void>;
  /** Keeps session `ref` open for `agent` with no prompt (his presence on Ask Life), as `talk` keeps it; refused with `SessionLive` while anything else runs it. */
  keep: (agent: Agent, ref: string) => Promise<void>;
  /**
   * Why background turns on `model` (`Agent.model`) wait now though the program runs (its model provider failing,
   * `provider-pause.ts`); none when they may run. Read only by the desk's wake of a due turn: his own asks, starts and
   * moves never wait on it.
   */
  paused?: (model: string | null) => string | undefined;
  /** Session `ref`'s exchanges as its own file holds them (`session-exchanges.ts`), read for a move's delta; none when it has no file. */
  readExchanges: (ref: string) => Promise<Exchange[]>;
  /**
   * The folder session `ref` ran in, as its own file says (Claude's transcript, Codex's rollout: both find or keep a
   * session by its folder); none when unknown, or on a runtime whose session goes wherever it runs (pi). The wake starts
   * fresh rather than resume one begun elsewhere (a coding agent's new worktree, `codingFolderOf`).
   */
  readSessionFolder?: (ref: string) => string | undefined;
  /**
   * What session `ref` spent after `since` (ISO), as its own file holds it: read once his own run of it on his Mac let go
   * (pi in Terminal, on Life's key), when the desk ran none meanwhile, and for a desk turn a restart cut (from its start);
   * none when nothing was spent, and on a runtime whose spend there is his own app's (Claude, Codex).
   */
  readSpentSince?: (ref: string, since: string) => Usage | undefined;
  /** Launches `message` in the session now, answering once the run is launched (`Run.begun` says when the turn is under way); refused with `SessionLive` while anything else runs it. */
  send: (agent: Agent, ref: string, message: string) => Promise<Run>;
  /** Starts a session in `agent.folder` with `brief` as its first message, answering once its run is launched: its ref, and a link that opens it. */
  start: (
    agent: Agent,
    brief: string
  ) => Promise<Run & { link: string; ref: string }>;
  /** Whether the session is live now (the desk's turn, or his app or CLI running it, between his turns too), idle, or no longer known (deleted, archived). */
  state: (ref: string) => Promise<"running" | "idle" | "gone">;
  /**
   * Gives the desk's run on session `ref` (`start`, `send` or `talk`: workers and the main session alike) `text` mid-run,
   * as Nod steers (3 Dec 2026): Claude at its next step (`priority: "next"`), Codex by `turn/steer`, pi by its `steer`.
   * True once the runtime took it; false when none runs.
   */
  steer: (ref: string, text: string) => Promise<boolean>;
  /**
   * Stops the desk's own run of the session, if one runs (never his app's process), and closes it if kept. A kept one is
   * let go at the call, before its process ends: a new session may open at once.
   */
  stop: (ref: string) => Promise<void>;
  /**
   * Launches `message` on session `ref` (null: the one kept, else a new one) kept open across prompts, never handed to his app: the main
   * session's (Ask Life). `onUpdate` hears the run as it goes. Refused with `SessionLive` while anything else runs it, or
   * while its last prompt runs.
   */
  talk: (
    agent: Agent,
    ref: string | null,
    message: string,
    onUpdate: (u: Update) => void,
    signal?: AbortSignal
  ) => Promise<Run & { link: string; ref: string }>;
}
