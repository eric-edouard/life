import { notAsked, Refused } from "../../../core/refused";
import { bubbleDigestsOf } from "../../../memory/asks/draft";
// request_decision's card flow at the connector: an asker's card, and his phone's typed card.
// Called through `connectorCallerOf` (`shared-write.ts`); `decision-tools.ts` declares the tool.

import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { clock } from "../../../core/clock";
import { OWNER_ASKER } from "../../../core/life-names";
import { decisionCursorOf } from "../../../events/events";
import type {
  Cursor,
  MessageDraft,
  StoredDraft,
} from "../../../memory/asks/draft";
import { agentQuestionVersionOf } from "../../../memory/decisions/agent-question-card";
import { readAll } from "../../../memory/decisions/agent-question-state";
import { requestDecision } from "../../../memory/decisions/decision-ask";
import { askedOrPreviewOf } from "../../../memory/decisions/decision-preview";
import {
  DecisionRequest,
  TYPED_ONLY_REFUSAL,
  typedRequestOf,
} from "../../../memory/decisions/decision-request";
import { resolveDraft } from "../../../memory/decisions/draft-ask";
import { chatKeyOf } from "../../../memory/decisions/draft-contest";
import { askDeepLinkOf, parseRef } from "../../../memory/refs/refs";
import { findMessageIn } from "../../../memory/units/message-by-id";
import { enabledSources } from "../../../memory/units/sources";
import { ConnectorDraft, withDraftFilesOf } from "../../cards/draft-files";
import type { Caller } from "../../connector/tool-call";
import { readSuggestion } from "../../messaging/quick-suggestions";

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
export type Card = z.infer<typeof DecisionRequest> & {
  typed?: z.infer<typeof TypedPart>;
};

/**
 * A card asked from the connector: his token's as his own (`owner`), at once; a paired agent's as its, previewed first
 * like any agent's (asked only when repeated unchanged with its preview's digest, `previewed`), with a `cursor` for its
 * answer; his phone's typed card (`typed`, alone) filled by `typedRequestOf` at one `now` and asked silently, from his
 * phone's token alone (`isHisPhone`). Its draft's uploads are copied to draft files first (`withDraftFilesOf`). A
 * withdraw or keep is never previewed.
 */
export async function askCardAtConnector(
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
  const settled = withdrawOrKeepOf({ keep, why, withdraw });
  const asked = await askedOrPreviewOf(
    requestDecision(
      agent ?? OWNER_ASKER,
      settled ?? ask,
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
    ...(!settled && "id" in asked && typeof asked.id === "string"
      ? { deepLink: askDeepLinkOf(asked.id) }
      : {}),
    ...(cursor ? { cursor } : {}),
  };
}

/** A withdraw or keep alone with its `why`, as `requestDecision` takes it (`Withdrawal`, `Keep` are strict); none for a card to ask. */
export const withdrawOrKeepOf = ({
  keep,
  why,
  withdraw,
}: Pick<Card, "keep" | "why" | "withdraw">) => {
  if (keep) {
    return { keep, why };
  }
  return withdraw ? { why, withdraw } : undefined;
};

/** What a card's fields read as when none is given (the defaults `DecisionRequest` fills in). */
const UNGIVEN: Record<string, unknown> = DecisionRequest.parse({});

/** His typed card (`askCardAtConnector`): refused to any caller but his phone, and beside any other part of a card; answers its `ref` and the draft as stored (`shown`). */
async function askTypedCard(
  isHisPhone: boolean,
  typed: z.infer<typeof TypedPart>,
  rest: Record<string, unknown>
) {
  if (!isHisPhone) {
    throw new Refused("not_asked", TYPED_ONLY_REFUSAL);
  }
  const given = Object.entries(rest).filter(
    ([k, v]) => v !== undefined && !isDeepStrictEqual(v, UNGIVEN[k])
  );
  if (given.length > 0) {
    throw notAsked("`typed` comes alone.");
  }
  // Only Life's own file stamps a suggestion, never the phone's bubbles: its words never teach his style.
  const picked = typed.fromSuggestion && readSuggestion(typed.fromSuggestion);
  if (typed.fromSuggestion && !picked) {
    throw notAsked("that suggestion is gone; read suggestions again.");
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
  // What his phone shows of it: the draft as Life stored it (the chat's name, the files as read) and its `cardVersion`.
  const created = readAll().get(id);
  return {
    cardVersion: created ? agentQuestionVersionOf(created) : "",
    ref: id,
    shown: created?.draft ?? null,
  };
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
    throw notAsked(`\`seenUpTo\` names no message of ${draft.to} Life reads.`);
  }
  if (!sameSecond.every(inChat)) {
    throw notAsked(
      `\`sameSecond\` names something other than a message of ${draft.to}.`
    );
  }
  return {
    at: seen.at,
    id: seen.id,
    sameSecond: sameSecond.flatMap((r) => messageOfRef(r)?.message ?? []),
  };
}
