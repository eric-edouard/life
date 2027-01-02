import type { z } from "zod";

import { OWNER_ASKER } from "../../../core/life-names";
import { notDone } from "../../../core/refused";
import { submitOwnerRequest } from "../../../memory/needs-owner/submit-owner-request";
import type { SubmittedRequestForOwner } from "../../../memory/owner-requests/submitted-request-events";
import { askDeepLinkOf } from "../../../memory/refs/refs";
import type { MainSessionAct } from "../../../wire/main-session-wire";
import { isOwnersApp } from "../../connector/tool-call";
import type { Caller } from "../../connector/tool-call";
import type { ChatMarksBy } from "../../messaging/chat-marks";
import type { FaceIdCaller } from "../../owner-requests/face-id-check";
import type { ConnectorTool, Tool, ToolDefinition } from "../mcp-tool";
import type { OwnerRequestCard } from "./submit-request-for-owner";
import { submitRequestAtConnector } from "./submit-request-for-owner";

// A shared write: one of the writes both the connector and the agent tool server offer (`correct_memory`, `save_owner_words_to_memory`…), one
// definition with one `run`. Who calls it, and how his words are found, is its `WriteCaller`, which each surface builds
// once per call: the connector here (`connectorCallerOf`), the agent tool server in `agent-service/registered-agent-tools/agent-tool-caller.ts`.

/**
 * Who calls a shared write, as what it may do (never which surface it came through; whose word it acts on is its
 * `can.word`): `hisWords`, his words `said` holds, as he said them (the connector takes them as given; the agent tool server finds them in his
 * current or recent asks, requiring a match for a literal save, and refusing as `consent` an answer he only tapped); `isSpoken`, whether they were spoken to Life; `acted`, the act kept
 * as the main session's answer (nothing elsewhere); `submitRequestForOwner`, a request submitted on behalf of this caller (`submit_request_for_owner`);
 * `askLifeRefOf`, the ask a change is recorded under (the main session's alone); `agentNameOf`, an agent as he reads it;
 * `needsTapConfirm`, a revoke waits on his
 * "Are you sure?" tap (the connector's); `byOf`, who a chat mark is by (an app, or his words); `askedVia`, how a to-do
 * change was asked (a chat at the connector, or Ask Life).
 */
export interface WriteCaller extends Caller {
  acted: (act: MainSessionAct) => void;
  agentNameOf: (agent: string | null | undefined) => string;
  askedVia: { via: "connector" | "session"; why: string };
  askLifeRefOf: (
    tool: string,
    detail: Record<string, unknown> & { words: string }
  ) => string | undefined;
  byOf: (said: string | undefined) => ChatMarksBy;
  /** His thread entry the words `hisWords` found are in, typed, spoken or tapped; none at the connector. */
  hisWordsEntryOf: (words: string) => number | undefined;
  /** His words of THIS VERY TURN (never tapped, never an earlier ask), for `sendNow` and `send-on-schedule`; main session alone. */
  hisWordsOfThisTurn?: (said: string | undefined) => string;
  hisWords: (
    said: string | undefined,
    mode?: "act" | "consent" | "quote"
  ) => string;
  /** Whether consent words `said` on a main-session turn came from a connected assistant's `ask_life` call. */
  isAssistantWords?: (said: string) => boolean;
  /** Whether agent `agent` is the main session. */
  isMainSession: (agent: string | undefined) => boolean;
  isSpoken: (said: string) => boolean;
  needsTapConfirm: boolean;
  ownsFaceIdRequest: (
    d: Pick<SubmittedRequestForOwner, "agent" | "asker">
  ) => boolean;
  submitFaceIdRequest: FaceIdCaller["submitFaceIdRequest"];
  submitRequestForOwner: (
    ask: OwnerRequestCard,
    isRecentMailAcknowledged?: boolean,
    requestId?: string
  ) => Promise<Record<string, unknown>>;
  /** The main session's alone (`agentToolCallerOf`): asks its card and sends it at once on his words of this turn (`sendCardOnHisAsk`); absent for every other caller. */
  sendOnHisAsk?: (
    ask: OwnerRequestCard,
    said: string | undefined
  ) => Promise<Record<string, unknown>>;
}

const authorizationFromOf = (
  caller: WriteCaller,
  words: string
): "agent" | "spoken" | "typed" => {
  if (caller.can.word === "agent") {
    return "agent";
  }
  return caller.isSpoken(words) ? "spoken" : "typed";
};

/** Only a phone or Mac app token proves a UI tap. Other callers must carry his words and cannot manufacture a confirmation. */
export function writeAuthorizationOf(
  caller: WriteCaller,
  said?: string,
  confirmed?: boolean
) {
  if (said === undefined) {
    if (!isOwnersApp(caller)) {
      throw notDone(
        "only his phone or Mac app may claim a tap; provide his words in `said`."
      );
    }
    return {
      confirmed: confirmed ? { by: "tap" as const } : undefined,
      from: "tap" as const,
      isPhoneTap: caller.isHisPhone === true,
      words: "his tap in his app",
    };
  }
  if (confirmed && !isOwnersApp(caller)) {
    throw notDone("only his phone or Mac app may claim a confirmation.");
  }
  const words = caller.hisWords(said).trim();
  if (!words) {
    throw notDone("provide his words in `said`.");
  }
  return {
    confirmed: undefined,
    isPhoneTap: false,
    from: authorizationFromOf(caller, words),
    words,
  };
}

/**
 * Which agents' agent tool server lists a tool: the main session's, a worker's (every other agent), or a reader's (a
 * worker's turn of read-only power: Life's reads, a card and its own assignment's lifecycle alone), or the reserved
 * `reminders` agent's: Life's reads and `settle_reminder` alone.
 */
export type AgentToolRole =
  | "plugin_chat"
  | "host_update"
  | "main"
  | "peers"
  | "reader"
  | "reminders"
  | "worker";

/**
 * What a registered agent tool is to its agent's turn (`refusalOf` reads it, never a tool's name): `isActOf`, its call is an act
 * that waits on his words (`finish_assignment`; a card asked, not a withdrawal or a keep); `waitsForQuestion`, it ends or parks the
 * turn, so it waits until his question to it is read (`set_assignment_wake_conditions`, `finish_assignment`); `waitsForNews`, it closes the assignment, so it
 * waits until a turn was handed its matter's news (`isHoldingNews`); `whileInactive`, it answers an agent that
 * is not active (`read_agent_turn_context`).
 */
export interface TurnRules {
  isActOf?: (args: {
    keep?: unknown;
    ref?: unknown;
    withdraw?: unknown;
  }) => boolean;
  waitsForNews?: true;
  waitsForQuestion?: true;
  whileInactive?: true;
}

/** A worker's shared write rests on his words: it waits until the worker read the newest ones. */
export const ACTS_ON_HIS_WORDS: TurnRules = { isActOf: () => true };
/** Asks a card, an act on his words unless it withdraws or keeps one (`submit_request_for_owner`). */
export const SUBMITS_OWNER_REQUEST: TurnRules = {
  isActOf: (args) => !(args.withdraw || args.keep),
};
/** Asks a Face ID card, an act on his words unless resuming an existing `ref` (`request_owner_face_id`, `ask_owner_to_unlock_host`). */
export const REQUESTS_FACE_ID: TurnRules = {
  isActOf: (args) => args.ref === undefined,
};

/** What one surface shows of a shared write's `input`: without the fields in `omit`, with `fields` as that surface declares them. */
interface SurfaceInput {
  fields?: z.ZodRawShape;
  omit?: readonly string[];
}

/**
 * A shared write: its `input`, every field its `run` reads (one only a surface shows optional there), and what each
 * surface shows of it (`connector`, `agentTool`: `inputAt`); `says`, its one text: the connector shows its line and opens its
 * tool page, the agent tool server shows its role line then the same (`readsServerOf`, `agent-service/registered-agent-tools/agent-tool-mcp.ts`), or its whole text
 * to an agent with no reads beside its agent tool server; a clause true at one surface alone says so
 * ("Ask Life only", "the connector only"); `access`, the connector's (every tool through the agent tool server but a read is a `write`);
 * `allowedAgentRoles`, the agents whose agent tool server lists it; `turnRules`, what it is to an agent tool server agent's turn (`TurnRules`).
 */
export interface SharedWrite<S extends z.ZodObject> extends Omit<
  ToolDefinition<S>,
  "isData" | "run"
> {
  agentTool?: SurfaceInput;
  allowedAgentRoles: readonly AgentToolRole[];
  connector?: SurfaceInput;
  isLoadedAtStartForMain?: boolean;
  /** Extra input fields omitted for specific agent roles (e.g. `withdraw` on `reader`). */
  omitForRole?: Partial<Record<AgentToolRole, readonly string[]>>;
  run: (args: z.infer<S>, caller: WriteCaller) => ReturnType<Tool<S>>;
  turnRules?: TurnRules;
}

/** `def` as its family lists it, its `run` typed by its own `input`. */
export const sharedWrite = <S extends z.ZodObject>(
  def: SharedWrite<S>
): SharedWrite<z.ZodObject> => def;

/** The schema one surface shows of `input` (`SurfaceInput`). */
export const inputAt = (input: z.ZodObject, at?: SurfaceInput) =>
  at
    ? input.clone({
        ...input.def,
        shape: {
          ...Object.fromEntries(
            Object.entries(input.shape).filter(([k]) => !at.omit?.includes(k))
          ),
          ...at.fields,
        },
      })
    : input;

/** The connector's caller: his token's word, or a paired agent's; `said` as given; no turn to keep an act on. */
export const connectorCallerOf = (call: Caller): WriteCaller => ({
  ...call,
  acted: () => undefined,
  // No agent service here to read its name from: its id.
  agentNameOf: (agent) => agent ?? "A new agent",
  ownsFaceIdRequest: (d) =>
    d.asker === (call.agent ?? OWNER_ASKER) && d.agent === undefined,
  submitFaceIdRequest: async (ask) => {
    const { id } = await submitOwnerRequest(
      call.agent ?? OWNER_ASKER,
      ask,
      undefined,
      undefined,
      { verifiesOwner: true }
    );
    return { deepLink: askDeepLinkOf(id), id };
  },
  submitRequestForOwner: (ask, isRecentMailAcknowledged, requestId) =>
    submitRequestAtConnector(call, ask, isRecentMailAcknowledged, requestId),
  askedVia: { via: "connector", why: "asked in a chat" },
  askLifeRefOf: () => undefined,
  byOf: () => ({
    clientId: call.reader.kind === "app" ? call.reader.clientId : "",
  }),
  hisWordsEntryOf: () => undefined,
  hisWords: (said) => said ?? "",
  isMainSession: () => false,
  isSpoken: () => false,
  needsTapConfirm: true,
});

/** A shared write as the connector registers it. */
export const connectorWriteOf = (
  w: SharedWrite<z.ZodObject>
): ConnectorTool => ({
  access: w.access,
  input: inputAt(w.input, w.connector),
  isOffered: w.isOffered,
  name: w.name,
  run: (args, call) => w.run(args, connectorCallerOf(call)),
  get says() {
    return w.says;
  },
  surfaces: ["connector"],
  ...(w.isHisOnly ? { isHisOnly: true } : {}),
});
