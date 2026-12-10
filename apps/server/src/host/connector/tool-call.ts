import type { Reader } from "../../memory/corrections/visibility";
import type { CardStep } from "../../memory/decisions/draft-send-parts";
import type { MainSessionLine } from "../../wire/main-session-wire";
import type { START_STAGES } from "../agents/change-registered-agent";

// Shared tool-call boundary types used by host handlers and `host/http/mcp-tool.ts`.

/** What a call carries beside its arguments: `report` sends one step of an action as it passes (a `notifications/progress` message; nothing without a progress token), `answerKey` is the app's key for one tap (`_meta` `life/answerKey`) and `reader` who its answer is handed to (`readerOf`). */
export interface ToolCall {
  answerKey?: string;
  reader: Reader;
  report: (progress: Progress & Record<string, unknown>) => void;
}

/** Every step an action reports as it passes (the wire's `step`; his app's `ActionStepKind`): a card's answer's, an agent start's, a main-session line's kind, a to-do item's or a sign-in's. */
export type ProgressStep =
  | CardStep
  | (typeof START_STAGES)[number]
  | MainSessionLine["kind"]
  | "appointments"
  | "todo_items_removed"
  | "todo_items_reopened"
  | "todo_items_ticked"
  | "waiting";
/** One progress message: a step as it passes, or the plan of steps to come with the most seconds they may take. */
type Progress =
  | { step: ProgressStep }
  | { limitSeconds: number; plan: readonly ProgressStep[] };

/** Narrow server handle shape for `Caller` without depending on `@modelcontextprotocol/server`. */
export interface ToolServer {
  mode: "connector" | "door" | "reads";
}

/** Who calls a tool and what the call carries: `agent`, its grant's agent claim (none for a plain app, or the door's agent); `isBudgeted`, its reads are kept within `READ_BUDGET` (an agent's on the reads-only server); `isHisPhone`, his phone's own app (`phoneIn`); `server`, the server it called. */
export interface Caller<S extends ToolServer = ToolServer> extends ToolCall {
  agent?: string;
  isBudgeted?: boolean;
  isHisPhone?: boolean;
  server: S;
}
