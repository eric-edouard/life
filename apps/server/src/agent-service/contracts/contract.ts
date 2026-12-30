import type { UsageLimitProvider } from "../../core/agent-providers";
import type { AgentPower } from "../../core/agent-role";
import type {
  AgentSelection,
  ModelSelection,
} from "../../core/model-selection";
import type { PrePromptRefusal } from "../../core/pre-prompt-refusal";
import type { UsageWindow } from "../../core/usage-window";

// The runtime contract: what the agent service needs from the program a registered agent's sessions run in. The embedded
// T3 implements it for each provider instance it offers (`runtimes/t3/t3-runtime.ts`);
// an instance it doesn't drive answers absence (`runtimeFor`). Each turn is one run the runtime starts, whose turn end (`ended`) the agent
// service's turn lifecycle settles (`settleAgentTurn`, `agent-service/agent-turns/settle-agent-turn.ts`). The main
// session's runs (`talk`) share one session kept open across them.

/** The runtimes whose stored rows the store step `drop-retired-runtimes` removes once, from stores written before agents ran on the embedded T3. */
export const RETIRED_RUNTIMES = ["claude", "pi"] as const;

/** The MCP server name of the connector's reads in an agent's session (`mcp__life_connector__<tool>`). */
export const READS_SERVER = "life_connector";

/** Refusal when the embedded T3 session already has an active turn: the wake waits for it, never a failed turn. */
export class SessionLive extends Error {}

/** Proven cancellation before a prompt was dispatched to the runtime: the turn claim rolls back cleanly. */
export class PrePromptCancelled extends Error {
  readonly refusal?: PrePromptRefusal;

  constructor(message?: string, refusal?: PrePromptRefusal) {
    super(message);
    this.refusal = refusal;
  }
}

/** Cancelled because nothing is left to run: no sign that its agent can't run (`recordRefusedStart`). */
export class NothingToRun extends PrePromptCancelled {}

/** How a run ended: `ok` false when it failed (`why`: its stop reason or error), and what it used, failed or not (none when the runtime can't say). */
export interface RunEnd {
  providerResetAt?: string;
  usedBackup?: boolean;
  providerUsage?: {
    provider: UsageLimitProvider;
    limit?: UsageWindow;
  };
  failure?: "provider" | "stream" | "host";
  providerFailure?:
    | "usage_limit"
    | "transport_error"
    | "permission_error"
    | "validation_error";
  /** Its session no longer fits its model's window, and the runtime could not compact it. */
  isContextFull?: boolean;
  ok: boolean;
  usage?: Usage;
  why?: string;
}

/** A turn launched: `begun` settles when its model has answered (rejects with why when it ended first), `ended` when it ends. */
export interface Run {
  begun: Promise<void>;
  ended: Promise<RunEnd>;
  /**
   * The model step under way (one model call: its parallel tool calls share it), as the runtime names it (a message id,
   * a count). None before the first, or on a runtime that names none.
   */
  step?: () => string | undefined;
}

/** The turn's tokens, and the whole context of its first and last call (null when the runtime reported none), kept as a record: no decision reads it. */
export interface Usage {
  /** Dollars the provider billed for the run (a metered provider): none on a plan's runtime; null when a call came without its cost. */
  billedUsd?: number | null;
  contextFirst: number | null;
  contextLast: number | null;
  /** Dollars the tasks it delegated cost (each child's usage at its own list price, `t3-delegated-tasks.ts`); none when it delegated none. */
  delegatedUsd?: number;
  tokensCached: number;
  /** Input tokens read fresh: cache reads (`tokensCached`) are never in it. */
  tokensIn: number;
  tokensOut: number;
}

/** One step of a run's task list, in the agent's own words. */
export interface PlanStep {
  status: "completed" | "pending" | "running";
  text: string;
}

/** What a run's model says and does as it goes (`Runtime.talk`): a chunk of its words, that it thinks, a tool call and its state. */
export type Update =
  | { kind: "thinking" }
  /** Confirmed compaction started (`active: true`) or settled (`active: false`). */
  | { active: boolean; kind: "compacting" }
  /** The runtime compacted the conversation, or tried to: the model may no longer hold what it was told before. */
  | { kind: "compacted" }
  /** The run's task list as its agent last wrote it (T3's `todo_list`: Claude's TodoWrite or task tools, Codex's plan). */
  | { kind: "plan"; steps: PlanStep[] }
  /** More words; `message` is Life's message they are part of, by the runtime's id. */
  | { kind: "words"; message?: string; text: string }
  | {
      /** The tool's arguments, as the model gave them (on its start). */
      args?: unknown;
      id: string;
      kind: "working";
      state: string;
      title: string;
    };

/** One attachment sent with a side-chat turn to the embedded T3 server. */
export interface ChatAttachment {
  id: string;
  mimeType: string;
  name: string;
  sizeBytes: number;
  type: "image" | "file";
}

/** What the agent service gives a session it starts or wakes: the agent, where it runs, its model, and its agent tool server (its MCP address and key). */
export interface Agent {
  assignmentId?: string;
  isAccessCurrent?: () => boolean;
  previousWorkerSession?: () => string | null | undefined;
  isolated?: {
    arm: (
      thread: string,
      model: string,
      signal?: AbortSignal
    ) => {
      door: { bearer: string; url: string };
      close: () => void;
    };
  };
  pluginChat?: {
    access: boolean;
    attachments?: readonly ChatAttachment[];
    threadId: string;
    messageId: string;
    stillAllowed: () => boolean;
  };
  /** Open Life turn for background activity, never a credential. */
  turnId?: number;
  /** Only a managed turn inheriting the default can accept T3's configured backup. */
  recordBackup?: (selection: ModelSelection) => void;
  agentToolConnection: { key: string; traceId?: string; url: string };
  folder: string;
  /** Rechecks this exact managed turn grant against the service that issued it. */
  hasTurnGrant?: () => boolean;
  id: string;
  /**
   * What holds on every request (Life's voice, his standing instructions), added after compaction and never part of it:
   * a runtime gives it with the turn's own instructions, at instruction priority, never as quoted message text. None:
   * nothing added.
   */
  inForce?: string;
  /**
   * The main session's (role `main`): kept quick, for his phone. It reads Life through its two tool servers on T3's
   * MCP gateway (the agent tool server and the connector's reads) and runs on T3's own instance, fresh: only what
   * Life gives it, none of his own setup (`personalConfig`, `t3-settings.ts`).
   */
  isMainSession?: boolean;
  /** What this turn may do (`AgentPower`): `reads` runs with its tool servers alone, whatever the Life. */
  power: AgentPower;
  /**
   * The T3 instances its turn's matter's scope lets see its work (`scopeRecipientsOf`), held for the send guard's hook,
   * which refuses a task delegated to any other; none: not limited.
   */
  recipients?: readonly string[];
  /** What every session of the agent must always hold (`rulesOf`: its brief, the agent tool contract; the main session's: its brief alone), pinned natively by every runtime as standing instructions. */
  rules?: string;
  /**
   * What it runs on (`agentSelectionOf`): a T3 instance, its model (null: the instance's default) and options, checked
   * against T3's live catalog before the prompt (`requireT3Selection`, `t3/t3-catalog.ts`), refused when T3 no longer
   * offers it; never another in its place.
   */
  selection: AgentSelection;
  title: string;
}

export interface Runtime {
  /** Why the runtime can't run now. Ask Life can refresh a cold instance once. Polls only read readiness. */
  block: (mode?: "interactive") => Promise<string | undefined>;
  /** Classified pre-prompt refusal when the runtime cannot run now, keeping raw diagnostics for logs only. */
  refusal?: (
    mode?: "interactive"
  ) => Promise<{ detail: string; refusal: PrePromptRefusal } | undefined>;
  /**
   * Cancels the agent service's run on session `ref` (`start`, `send` or `talk`) and keeps the session open: the run
   * ends `{ ok: false, why: "cancelled" }`. Nothing when none runs on it.
   */
  cancel: (ref: string) => Promise<void>;
  /** Launches `message` in the session now, answering once the run is launched (`Run.begun` says when the turn is under way); refused with `SessionLive` while anything else runs it. */
  send: (agent: Agent, ref: string, message: string) => Promise<Run>;
  /** Starts a session in `agent.folder` with `brief` as its first message, answering once its run is launched: its ref, and a link that opens it. */
  start: (
    agent: Agent,
    brief: string
  ) => Promise<Run & { link: string; ref: string }>;
  /**
   * The session's `state` with its newest compaction's id (one being swapped in now included; none when it never
   * compacted), from one read. Another id than before: what the session was told before is now a summary.
   */
  session: (ref: string) => Promise<{
    compaction?: string;
    state: "running" | "idle" | "gone";
  }>;
  /** Whether the session is live now (running a turn), idle, or no longer known (deleted, archived). */
  state: (ref: string) => Promise<"running" | "idle" | "gone">;
  /**
   * Gives the agent service's run on session `ref` (`start`, `send` or `talk`: workers and the main session alike) `text` mid-run,
   * through the embedded T3 runtime (`t3-runtime.ts`).
   * True once the runtime took it; false when none runs or it refused. Throws when it can't tell: never given twice.
   */
  steer: (ref: string, text: string) => Promise<boolean>;
  /**
   * Stops the agent service's own run of the session, if one runs, and closes it if kept. A kept one is
   * let go at the call, before its run ends: a new session may open at once.
   */
  stop: (ref: string) => Promise<void>;
  /**
   * Launches `message` on session `ref` (null: the one kept, else a new one) kept open across prompts: the main
   * session's (Ask Life). `onUpdate` hears the run as it goes. Refused with `SessionLive` while a turn already runs on it.
   */
  talk: (
    agent: Agent,
    ref: string | null,
    message: string,
    onUpdate: (u: Update) => void,
    signal?: AbortSignal,
    isNew?: boolean,
    onPromptSuggestion?: (text: string) => void
  ) => Promise<Run & { link: string; ref: string }>;
}

export interface ChatPlugin {
  appearance?: {
    accent?: string | { dark: string; light: string };
    iconPaths?: string[];
    path?: string;
    symbol?: string;
  };
  chat: {
    model: string;
    request?: Record<string, unknown>;
    secret: string;
    url: string;
  };
  id: string;
  installId: string;
  name: string;
}

export interface ChatPluginReader {
  readKey: (plugin: ChatPlugin) => string;
  readPlugin: (installId?: string) => ChatPlugin | undefined;
}
