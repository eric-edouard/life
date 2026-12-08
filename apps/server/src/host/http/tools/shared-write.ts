import type { z } from "zod";
import { clock } from "../../../core/clock";
import { OWNER_ASKER } from "../../../core/names";
import { decisionCursorOf } from "../../../events/events";
import { requestDecision } from "../../../memory/decisions/agent-questions";
import { askedOrPreviewOf } from "../../../memory/decisions/decision-preview";
import type { DecisionRequest } from "../../../memory/decisions/decision-request";
import { askDeepLinkOf } from "../../../memory/refs";
import type { MainSessionAct } from "../../../records/main-session-wire";
import { withDraftFilesOf } from "../../draft-files";
import type { Caller, ConnectorTool, Tool, ToolDefinition } from "../mcp-tool";

// A shared write: one of the writes both the connector and the desk's door offer (`correct_memory`, `tell_life`…), one
// definition with one `run`. Who calls it, and how his words are found, is its `WriteCaller`, which each surface builds
// once per call: the connector here (`connectorCallerOf`), the door in `desk/door/door-caller.ts`.

/** A card as `request_decision` takes it. */
type Card = z.infer<typeof DecisionRequest>;

/**
 * Who calls a shared write: `surface`, the connector or the door; `word`, whose word it acts on (`his`: his own token,
 * or the main session on a turn of his words; `complaint`: the caretaker, on his complaint's; `agent`: anyone else);
 * `hisWords`, his words `said` holds, as he said them (the connector takes them as given; the door finds them in his
 * turn or complaint, refusing words he never said); `isSpoken`, whether they were spoken to Life; `acted`, the act kept
 * as the main session's answer (nothing elsewhere); `askCard`, a card asked as this caller asks it (`request_decision`);
 * `askLifeRefOf`, the ask a change is recorded under (the main session's alone); `agentNameOf`, an agent as he reads it.
 */
export interface WriteCaller extends Caller {
  acted: (act: MainSessionAct) => void;
  agentNameOf: (agent: string | null | undefined) => string;
  askCard: (ask: Card, previewed?: string) => Promise<Record<string, unknown>>;
  askLifeRefOf: (
    tool: string,
    detail: Record<string, unknown>
  ) => string | undefined;
  hisWords: (said: string | undefined) => string;
  isSpoken: (said: string) => boolean;
  surface: "connector" | "door";
  word: "agent" | "complaint" | "his";
}

/** Which agents' door lists a tool: the main session's, the caretaker's, or a worker's (every other agent). */
export type DoorRole = "caretaker" | "main" | "worker";

/** What one surface shows of a shared write's `input`: without the fields in `omit`, with `fields` as that surface declares them. */
interface SurfaceInput {
  fields?: z.ZodRawShape;
  omit?: readonly string[];
}

/**
 * A shared write: its `input`, every field its `run` reads (one only a surface shows optional there), and what each
 * surface shows of it (`connector`, `door`: `inputAt`); `says`, its one text: the connector shows its line and opens its
 * page, the door shows its role line then its whole text (`wholeTextOf`); a clause true at one surface alone says so
 * ("Ask Life only", "the connector only"); `access`, the connector's (every tool at the door but a read is a `write`);
 * `doorRoles`, the agents whose door lists it.
 */
export interface SharedWrite<S extends z.ZodObject>
  extends Omit<ToolDefinition<S>, "isData" | "run"> {
  connector?: SurfaceInput;
  door?: SurfaceInput;
  doorRoles: readonly DoorRole[];
  run: (args: z.infer<S>, caller: WriteCaller) => ReturnType<Tool<S>>;
}

/** A shared write's whole text: its page, else its one line (a write with no page). */
export const wholeTextOf = ({ says }: SharedWrite<z.ZodObject>) => {
  if (typeof says === "string") {
    return says;
  }
  const [, page] = says;
  return typeof page === "string" ? page : page();
};

/** `def` as its family lists it, its `run` typed by its own `input`. */
export const sharedWrite = <S extends z.ZodObject>(
  def: SharedWrite<S>
): SharedWrite<z.ZodObject> => def as unknown as SharedWrite<z.ZodObject>;

/** The schema one surface shows of `input` (`SurfaceInput`). */
export const inputAt = (input: z.ZodObject, at?: SurfaceInput) =>
  at
    ? input
        .omit(
          Object.fromEntries((at.omit ?? []).map((k) => [k, true])) as never
        )
        .extend(at.fields ?? {})
    : input;

/**
 * A card asked from the connector: his token's as his own (`owner`), at once; a paired agent's as its, previewed first
 * like any agent's (asked only when repeated unchanged with its preview's digest, `previewed`), with a `cursor` for its
 * answer. Its draft's uploads are copied to draft files first (`withDraftFilesOf`). A withdraw or keep is never previewed.
 */
async function askCardAtConnector(
  agent: string | undefined,
  { keep, withdraw, why, draft, ...card }: Card,
  previewed: string | undefined
) {
  const files = withDraftFilesOf(draft, agent);
  const ask = files ? { ...card, draft: files } : card;
  // Taken before the ask, so its answer is past the cursor.
  const cursor = agent && decisionCursorOf(clock());
  const asked = await askedOrPreviewOf(
    requestDecision(
      agent ?? OWNER_ASKER,
      withdraw || keep ? { ...(keep ? { keep } : { withdraw }), why } : ask,
      undefined,
      undefined,
      agent ? { seen: previewed ?? null } : undefined
    )
  );
  if ("preview" in asked) {
    return asked;
  }
  return {
    ...asked,
    ...(!(withdraw || keep) && "id" in asked && typeof asked.id === "string"
      ? { deepLink: askDeepLinkOf(asked.id) }
      : {}),
    ...(cursor ? { cursor } : {}),
  };
}

/** The connector's caller: his token's word, or a paired agent's; `said` as given; no turn to keep an act on. */
export const connectorCallerOf = (call: Caller): WriteCaller => ({
  ...call,
  acted: () => undefined,
  // No desk here to read its name from: its id.
  agentNameOf: (agent) => agent ?? "A new agent",
  askCard: (ask, previewed) => askCardAtConnector(call.agent, ask, previewed),
  askLifeRefOf: () => undefined,
  hisWords: (said) => said ?? "",
  isSpoken: () => false,
  surface: "connector",
  word: call.agent ? "agent" : "his",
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
  says: w.says,
  surfaces: ["connector"],
  ...(w.isHisOnly ? { isHisOnly: true } : {}),
});
