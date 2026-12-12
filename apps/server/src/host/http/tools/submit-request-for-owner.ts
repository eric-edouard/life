import { notAsked, Refused } from "../../../core/refused";
import { bubbleDigestsOf } from "../../../memory/asks/draft";
// submit_request_for_owner's card flow at the connector: an asker's card, and his phone's typed card.
// Called through `connectorCallerOf` (`shared-write.ts`); `owner-request-tools.ts` declares the tool.

import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { clock } from "../../../core/clock";
import { OWNER_ASKER } from "../../../core/life-names";
import { ownerRequestCursorOf } from "../../../events/events";
import type {
  Cursor,
  MessageDraft,
  StoredDraft,
} from "../../../memory/asks/draft";
import { resolveDraft } from "../../../memory/owner-requests/draft-ask";
import { chatKeyOf } from "../../../memory/owner-requests/draft-contest";
import { askedOrPreviewOf } from "../../../memory/owner-requests/owner-request-preview";
import {
  OwnerRequestSubmission,
  TYPED_ONLY_REFUSAL,
  typedRequestOf,
} from "../../../memory/owner-requests/request-submission";
import { submitOwnerRequest } from "../../../memory/owner-requests/submit-owner-request";
import { readAll } from "../../../memory/owner-requests/submitted-request-state";
import { agentQuestionVersionOf } from "../../../memory/owner-requests/submitted-request-summary";
import { askDeepLinkOf, parseRef } from "../../../memory/refs/refs";
import { findMessageIn } from "../../../memory/units/message-by-id";
import { enabledSources } from "../../../memory/units/sources";
import type { Caller } from "../../connector/tool-call";
import { readSuggestion } from "../../messaging/quick-suggestions";
import {
  ConnectorDraft,
  withDraftFilesOf,
} from "../../owner-requests/draft-files";

/** His typed card as his phone's composer sends it (`submit_request_for_owner`'s connector-only `typed` part): its draft alone; Life fills the rest (`typedRequestOf`). */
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

/** A card as `submit_request_for_owner` takes it: an asker's, or his phone's typed card (`typed`, the connector's alone). */
export type Card = z.infer<typeof OwnerRequestSubmission> & {
  typed?: z.infer<typeof TypedPart>;
};

/** What a card is asked through: `submit_request_for_owner`'s one flow (`requestSubmitterOf`) leaves each surface only these. */
export interface AskCardHooks {
  /** What an asked card's answer adds (never a preview's): a withdraw or keep is `settled`. */
  addedTo: (
    asked: Record<string, unknown>,
    settled: boolean
  ) => Record<string, unknown>;
  /** Asks the card, or the withdraw or keep alone (`settled`), answering it asked or its preview. */
  ask: (
    card: z.infer<typeof OwnerRequestSubmission>,
    previewed: string | undefined,
    settled: boolean
  ) => Promise<Record<string, unknown>>;
  /** His phone's typed card, for the one caller that may ask it (his phone's token); else refused. */
  typed?: (
    typed: z.infer<typeof TypedPart>,
    rest: Record<string, unknown>
  ) => Promise<Record<string, unknown>>;
}

/**
 * `submit_request_for_owner`'s one flow, whoever asks: his typed card only through `typed`, refused to every other caller; a
 * withdraw or keep alone with its `why` (`withdrawOrKeepOf`), never previewed; else the card, its preview returned
 * as is, its answer with what the surface adds (`after`).
 */
export const requestSubmitterOf =
  ({ addedTo, ask, typed: askTyped }: AskCardHooks) =>
  async (
    { keep, withdraw, why, typed, ...card }: Card,
    previewed: string | undefined
  ): Promise<Record<string, unknown>> => {
    if (typed) {
      if (!askTyped) {
        throw new Refused("not_asked", TYPED_ONLY_REFUSAL);
      }
      return await askTyped(typed, { keep, why, withdraw, ...card });
    }
    const settled = withdrawOrKeepOf({ keep, why, withdraw });
    const asked = await ask(settled ?? card, previewed, settled !== undefined);
    return "preview" in asked
      ? asked
      : { ...asked, ...addedTo(asked, settled !== undefined) };
  };

/**
 * A card asked from the connector: his token's as his own (`owner`), at once; a paired agent's as its, previewed first
 * like any agent's (asked only when repeated unchanged with its preview's digest, `previewed`), with a `cursor` for its
 * answer; his phone's typed card (`typed`, alone) filled by `typedRequestOf` at one `now` and asked silently, from his
 * phone's token alone (`isHisPhone`). Its draft's uploads are copied to draft files first (`withDraftFilesOf`).
 */
export function submitRequestAtConnector(
  { agent, isHisPhone }: Caller,
  card: Card,
  previewed: string | undefined
): Promise<Record<string, unknown>> {
  // Taken before the ask, so its answer is past the cursor.
  const cursor =
    agent === undefined ? undefined : ownerRequestCursorOf(clock());
  return requestSubmitterOf({
    addedTo: (asked, settled): Record<string, unknown> => ({
      ...(!settled && typeof asked.id === "string"
        ? { deepLink: askDeepLinkOf(asked.id) }
        : {}),
      ...(cursor === undefined ? {} : { cursor }),
    }),
    ask: (ask, seen): Promise<Record<string, unknown>> => {
      const files = withDraftFilesOf(ask.draft, agent);
      return askedOrPreviewOf(
        submitOwnerRequest(
          agent ?? OWNER_ASKER,
          files ? { ...ask, draft: files } : ask,
          undefined,
          undefined,
          agent ? { seen: seen ?? null } : undefined
        )
      );
    },
    ...(isHisPhone ? { typed: submitOwnerComposedMessage } : {}),
  })(card, previewed);
}

/** A withdraw or keep alone with its `why`, as `submitOwnerRequest` takes it (`Withdrawal`, `Keep` are strict); none for a card to ask. */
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

/** What a card's fields read as when none is given (the defaults `OwnerRequestSubmission` fills in). */
const UNGIVEN: Record<string, unknown> = OwnerRequestSubmission.parse({});

/** His typed card (`submitRequestAtConnector`), his phone's alone: refused beside any other part of a card; answers its `ref` and the draft as stored (`shown`). */
async function submitOwnerComposedMessage(
  typed: z.infer<typeof TypedPart>,
  rest: Record<string, unknown>
): Promise<Record<string, unknown>> {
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
  // One instant: the deadline is an hour from the same `now` `submitOwnerRequest` checks it against.
  const now = clock();
  const draft = withDraftFilesOf(typed.draft, undefined) as MessageDraft;
  // The chat resolved first, so the card names it as he knows it ("To Mai"), never the phone's chat key; read once.
  const stored = await resolveDraft(draft, now);
  const { id } = await submitOwnerRequest(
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
