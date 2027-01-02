import type { CollectionPage } from "../../core/collection-page";
import { Refused } from "../../core/refused";
import type { Reader } from "../../memory/corrections/corrections";
import type { CardStep } from "../../memory/owner-requests/owner-request-delivery";
import type { MainSessionLine } from "../../wire/main-session-wire";

// Shared tool-call boundary types used by host handlers and `host/http/mcp-tool.ts`.

/** What a call carries beside its arguments: `report` sends one step of an action as it passes (a `notifications/progress` message; nothing without a progress token), `answerKey` is the app's key for one tap (`_meta` `life/answerKey`), `carriesOut` what his app says it can carry out itself (`_meta` `life/carriesOut`, `cardForApp`; absent from an app older than the list), `isFromChat` his Send on a chat page's own draft (`_meta` `life/fromChat`, believed from his phone alone: `sentFromOf`) and `reader` who its answer is handed to (`readerOf`). */
export interface ToolCall {
  answerKey?: string;
  carriesOut?: readonly string[];
  isFromChat?: true;
  /** Aborts when the app that called went (its connection closed): what it started runs on. */
  left?: AbortSignal;
  reader: Reader;
  report: (progress: Progress & Record<string, unknown>) => void;
  traceId?: string;
}

/** Every step an action reports as it passes (the wire's `step`; his app's `ActionStepKind`): a card's answer's, an agent start's, a main-session line's kind, a to-do item's or a sign-in's. */
export type ProgressStep =
  | CardStep
  | "agent_service_accepted"
  | "session_open"
  | "turn_begun"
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
  mode: "connector" | "registered-agent-tools" | "reads";
}

/**
 * What a caller may do, declared once per surface (the connector's `capabilitiesAtConnector`, the agent tool server's
 * `capabilitiesOfRole`): a tool reads these, never a server's mode or an agent's role.
 */
export interface CallerCapabilities {
  /** Acts only on a turn of his words (the main session). */
  actsOnHisTurnOnly: boolean;
  /** His own read: his token on the connector, with no agent: every open request, every card of a matter. */
  isHisRead: boolean;
  /**
   * What an opened message gives of its files: a copy's path for a draft (`path`), and to an agent on this computer a
   * document's words too (`words`); none to a plugin's chat, which drafts nothing. An app paired over the network keeps
   * to what Life read off a file: whole documents stay here.
   */
  messageFiles?: "path" | "words";
  /** Opens a matter from his words in `said` (the main session); any other agent names the `ask` holding them. */
  requiresSaid: boolean;
  /** Whose word it acts on: `his` (his token, or the main session on his turn), else `agent`. */
  word: "agent" | "his";
  /** Shows a quiet line with its waits. */
  writesQuietLine: boolean;
}

/** Who calls a tool and what the call carries: `agent`, its grant's agent claim (none for a plain app, or the agent tool server's agent); `can`, what it may do; `isBudgeted`, its reads are kept within `READ_BUDGET` (an agent's on the reads-only server), and `wordsBudget`, the characters its answer in words may take there; `isHisPhone`, his phone's own app (`appKindOfAuth`); `server`, the server it called. */
export interface Caller<S extends ToolServer = ToolServer> extends ToolCall {
  agent?: string;
  can: CallerCapabilities;
  isBudgeted?: boolean;
  wordsBudget?: number;
  isHisPhone?: boolean;
  isMacApp?: boolean;
  /** Requested collection page; absent limit keeps owner reads whole. */
  page?: CollectionPage;
  server: S;
}

/** His paired Life apps may act on a tap. Device state always requires the phone itself. */
export function isOwnersApp(call: Pick<Caller, "isHisPhone" | "isMacApp">) {
  return call.isHisPhone === true || call.isMacApp === true;
}

/** What he hid in Life is his own apps' to show again: `includeHidden` from any agent is refused. */
export function refuseHiddenToAgent(
  call: Pick<Caller, "can">,
  includeHidden: boolean | undefined
) {
  if (includeHidden === true && !call.can.isHisRead) {
    throw new Refused(
      "invalid_arguments",
      "`includeHidden` is the owner's own apps' only: leave it out."
    );
  }
}
