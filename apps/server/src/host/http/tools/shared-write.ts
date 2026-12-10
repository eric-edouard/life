import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { clock } from "../../../core/clock";
import { OWNER_ASKER } from "../../../core/names";
import { decisionCursorOf } from "../../../events/events";
import { bubbleDigestsOf } from "../../../memory/decisions/agent-question-lines";
import { readAll } from "../../../memory/decisions/agent-question-state";
import { requestDecision } from "../../../memory/decisions/agent-questions";
import { askedOrPreviewOf } from "../../../memory/decisions/decision-preview";
import {
  DecisionRequest,
  TYPED_ONLY_REFUSAL,
  typedRequestOf,
} from "../../../memory/decisions/decision-request";
import type { Cursor, MessageDraft, StoredDraft } from "../../../memory/draft";
import { resolveDraft } from "../../../memory/draft-ask";
import { chatKeyOf } from "../../../memory/draft-contest";
import { findMessageIn } from "../../../memory/message-by-id";
import { askDeepLinkOf, parseRef } from "../../../memory/refs";
import { enabledSources } from "../../../memory/sources";
import type { MainSessionAct } from "../../../records/main-session-wire";
import { ConnectorDraft, withDraftFilesOf } from "../../draft-files";
import { readSuggestion } from "../../quick-suggestions";
import type { Caller } from "../../tool-call";
import type { ConnectorTool, Tool, ToolDefinition } from "../mcp-tool";

// A shared write: one of the writes both the connector and the desk's door offer (`correct_memory`, `tell_life`…), one
// definition with one `run`. Who calls it, and how his words are found, is its `WriteCaller`, which each surface builds
// once per call: the connector here (`connectorCallerOf`), the door in `desk/door/door-caller.ts`.

/** His typed card as his phone's composer sends it (`request_decision`'s connector-only `typed` part): its draft alone; Life fills the rest (`typedRequestOf`). */
export const TypedPart = z
  .object({
    draft: ConnectorDraft,
    /** The quick suggestion his composer started from (its `sug_…` id): stamped from Life's own file, refused once that is gone. */
    fromSuggestion: z.string().min(1).max(100).optional(),
    /** The read ids of the other messages the page showed stamped in `seenUpTo`'s second. */
    sameSecond: z.array(z.string().min(1).max(400)).max(100).optional(),
    /** The newest message the page showed when he started typing (its `msg:` ref): "someone wrote since" counts from it. A new message needs it; a reaction or an edit doesn't. */
    seenUpTo: z.string().min(1).max(500).optional(),
  })
  .strict()
  .describe(
    "His phone's Life app only: his own message from its composer, as `{draft, seenUpTo, sameSecond, fromSuggestion}`, alone. Life fills the card and asks it silently."
  );

/** A card as `request_decision` takes it: an asker's, or his phone's typed card (`typed`, the connector's alone). */
type Card = z.infer<typeof DecisionRequest> & {
  typed?: z.infer<typeof TypedPart>;
};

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

/** Only a phone token proves a UI tap. Other callers must carry his words and cannot manufacture a confirmation. */
export function writeAuthorizationOf(
  caller: WriteCaller,
  said?: string,
  confirmed?: boolean
) {
  if (said === undefined) {
    if (!caller.isHisPhone) {
      throw new Error(
        "Not done: only his phone may claim a tap; provide his words in `said`."
      );
    }
    return {
      confirmed: confirmed ? { by: "tap" as const } : undefined,
      from: "tap" as const,
      words: "his tap in his app",
    };
  }
  if (confirmed && !caller.isHisPhone) {
    throw new Error("Not done: only his phone may claim a confirmation.");
  }
  const words = caller.hisWords(said);
  return {
    confirmed: undefined,
    from: caller.isSpoken(words) ? ("spoken" as const) : ("typed" as const),
    words,
  };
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
 * tool page, the door shows its role line then the same (`readsServerOf`, `desk/door/door-mcp.ts`), or its whole text
 * to an agent with no reads beside its door; a clause true at one surface alone says so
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
 * answer; his phone's typed card (`typed`, alone) filled by `typedRequestOf` at one `now` and asked silently, from his
 * phone's token alone (`isHisPhone`). Its draft's uploads are copied to draft files first (`withDraftFilesOf`). A
 * withdraw or keep is never previewed.
 */
async function askCardAtConnector(
  { agent, isHisPhone }: Caller,
  { keep, withdraw, why, draft, typed, ...card }: Card,
  previewed: string | undefined
) {
  if (typed) {
    return await askTypedCard(isHisPhone === true, typed, {
      draft,
      keep,
      why,
      withdraw,
      ...card,
    });
  }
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

/** What a card's fields read as when none is given (the defaults `DecisionRequest` fills in). */
const UNGIVEN: Record<string, unknown> = DecisionRequest.parse({});

/** His typed card (`askCardAtConnector`): refused to any caller but his phone, and beside any other part of a card; answers its `ref` and the draft as stored (`shown`). */
async function askTypedCard(
  isHisPhone: boolean,
  typed: z.infer<typeof TypedPart>,
  rest: Record<string, unknown>
) {
  if (!isHisPhone) {
    throw new Error(TYPED_ONLY_REFUSAL);
  }
  const given = Object.entries(rest).filter(
    ([k, v]) => v !== undefined && !isDeepStrictEqual(v, UNGIVEN[k])
  );
  if (given.length > 0) {
    throw new Error("Not asked: `typed` comes alone.");
  }
  // Only Life's own file stamps a suggestion, never the phone's bubbles: its words never teach his style.
  const picked = typed.fromSuggestion && readSuggestion(typed.fromSuggestion);
  if (typed.fromSuggestion && !picked) {
    throw new Error(
      "Not asked: that suggestion is gone; read suggestions again."
    );
  }
  // One instant: the deadline is an hour from the same `now` `requestDecision` checks it against.
  const now = clock();
  const draft = withDraftFilesOf(typed.draft, undefined) as MessageDraft;
  // The chat resolved first, so the card names it as he knows it ("To Mai"), never the phone's chat key; read once.
  const stored = await resolveDraft(draft, now);
  const { id } = await requestDecision(
    OWNER_ASKER,
    typedRequestOf({ draft, name: stored.to }, now),
    now,
    () => Promise.resolve(stored),
    {
      ...(typed.seenUpTo
        ? { seenUpTo: seenUpToOf(stored, typed.seenUpTo, typed.sameSecond) }
        : {}),
      ...(picked
        ? {
            fromSuggestion: {
              digest: bubbleDigestsOf(picked.bubbles),
              id: picked.id,
            },
          }
        : {}),
      typed: true,
    }
  );
  // What his phone shows of it: the draft as Life stored it (the chat's name, the files as read).
  return { ref: id, shown: readAll().get(id)?.draft ?? null };
}

/** A `msg:` ref as the message it names, else undefined. */
const messageOfRef = (ref: string) => {
  const r = parseRef(ref);
  return "error" in r || r.kind !== "message" ? undefined : r;
};

/**
 * His phone's `seenUpTo` and `sameSecond` (`msg:` refs) as the cursor it stores: by the ids `read` gives, as
 * `wroteSince` compares them. Each must be a message of the draft's own chat (`chatKeyOf`), else the cursor could skip
 * what was written there.
 */
function seenUpToOf(
  draft: StoredDraft,
  ref: string,
  sameSecond: string[] = []
): Cursor {
  const source = enabledSources().find((s) => s.name === draft.channel);
  const key = chatKeyOf({ draft });
  const inChat = (r: string) => {
    const m = messageOfRef(r);
    if (!(source && key && m && m.source === draft.channel)) {
      return;
    }
    const found = findMessageIn(source, m.message);
    return found.found &&
      chatKeyOf({ draft: { ...draft, chat: found.event.chat } }) === key
      ? found.event
      : undefined;
  };
  const seen = inChat(ref);
  if (!seen) {
    throw new Error(
      `Not asked: \`seenUpTo\` names no message of ${draft.to} Life reads.`
    );
  }
  if (!sameSecond.every(inChat)) {
    throw new Error(
      `Not asked: \`sameSecond\` names something other than a message of ${draft.to}.`
    );
  }
  return {
    at: seen.at,
    id: seen.id,
    sameSecond: sameSecond.flatMap((r) => messageOfRef(r)?.message ?? []),
  };
}

/** The connector's caller: his token's word, or a paired agent's; `said` as given; no turn to keep an act on. */
export const connectorCallerOf = (call: Caller): WriteCaller => ({
  ...call,
  acted: () => undefined,
  // No desk here to read its name from: its id.
  agentNameOf: (agent) => agent ?? "A new agent",
  askCard: (ask, previewed) => askCardAtConnector(call, ask, previewed),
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
