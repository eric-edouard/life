import { isDeepStrictEqual } from "node:util";
// submit_request_for_owner's card flow at the connector: an asker's card, and his own typed card.
// Called through `connectorCallerOf` (`shared-write.ts`); `owner-request-tools.ts` declares the tool.

import { z } from "zod";

import { clock } from "../../../core/clock";
import { OWNER_ASKER } from "../../../core/life-names";
import { notAsked, Refused } from "../../../core/refused";
import { ownerRequestCursorOf } from "../../../events/events";
import type {
  Cursor,
  MessageDraft,
  StoredDraft,
} from "../../../memory/asks/draft";
import { readSubmittedRequestVersion } from "../../../memory/needs-owner/owner-request-model";
import { submitOwnerRequest } from "../../../memory/needs-owner/submit-owner-request";
import {
  cardAgeOf,
  chatKeyOf,
} from "../../../memory/owner-requests/draft-contest";
import { askFieldsProblemOf } from "../../../memory/owner-requests/owner-request-problems";
import {
  OwnerRequestSubmission,
  TYPED_ONLY_REFUSAL,
  typedRequestOf,
} from "../../../memory/owner-requests/request-submission";
import {
  askedOrRecentMailWarningOf,
  resolveDraft,
} from "../../../memory/owner-requests/requests-for-owner";
import {
  isPendingOrHeld,
  readAll,
} from "../../../memory/owner-requests/submitted-request-state";
import { agentQuestionsNow } from "../../../memory/owner-requests/submitted-requests";
import { askDeepLinkOf, parseRef } from "../../../memory/refs/refs";
import { findMessageIn } from "../../../memory/units/message-by-id";
import { enabledSources } from "../../../memory/units/sources";
import { notifyPluginEvent } from "../../../plugins/loader";
import { clientNameOf } from "../../connector/oauth-store";
import { isOwnersApp } from "../../connector/tool-call";
import type { Caller } from "../../connector/tool-call";
import {
  ConnectorDraft,
  withDraftFilesOf,
} from "../../owner-requests/draft-files";

/** His typed card as his app’s composer sends it (`submit_request_for_owner`'s connector-only `typed` part): its draft alone; Life fills the rest (`typedRequestOf`). */
export const TypedPart = z
  .object({
    draft: ConnectorDraft,
    /** The read ids of the other messages the page showed stamped in `seenUpTo`'s second. */
    sameSecond: z.array(z.string().min(1).max(400)).max(100).optional(),
    /** The newest message the page showed when he started typing (its `msg:` ref), when it knows it. */
    seenUpTo: z.string().min(1).max(500).optional(),
  })
  .strict()
  .describe(
    "{{owner}}'s phone or Mac app only: {{owner}}'s own message from its composer, as `{draft, seenUpTo, sameSecond}`, alone. Life fills the card and asks it silently."
  );

/** A card as `submit_request_for_owner` takes it: an asker's, or his own typed card (`typed`, the connector's alone). */
export type OwnerRequestCard = z.infer<typeof OwnerRequestSubmission> & {
  typed?: z.infer<typeof TypedPart>;
};

/** What a card is asked through: `submit_request_for_owner`'s one flow (`requestSubmitterOf`) leaves each surface only these. */
export interface AskCardHooks {
  /** What an asked card's answer adds (never a warning's): a withdraw or keep is `settled`. */
  addedTo: (
    asked: Record<string, unknown>,
    settled: boolean
  ) => Record<string, unknown>;
  /** Asks the card, or the withdraw or keep alone (`settled`), answering it asked or a recent-mail warning. */
  ask: (
    card: z.infer<typeof OwnerRequestSubmission>,
    isRecentMailAcknowledged: boolean | undefined,
    settled: boolean,
    requestId?: string
  ) => Promise<Record<string, unknown>>;
  /** His typed card, for his paired phone or Mac app; else refused. */
  typed?: (
    typed: z.infer<typeof TypedPart>,
    rest: Record<string, unknown>
  ) => Promise<Record<string, unknown>>;
}

/**
 * `submit_request_for_owner`'s one flow, whoever asks: his typed card only through `typed`, refused to every other caller; a
 * withdraw or keep alone with its `why` (`withdrawOrKeepOf`); else the card, asked directly (or returning a targeted
 * recent-owner-mail warning as is), its answer with what the surface adds (`addedTo`).
 */
export const requestSubmitterOf =
  ({ addedTo, ask, typed: askTyped }: AskCardHooks) =>
  async (
    { keep, withdraw, why, typed, ...card }: OwnerRequestCard,
    isRecentMailAcknowledged: boolean | undefined,
    requestId?: string
  ): Promise<Record<string, unknown>> => {
    if (typed) {
      if (!askTyped) {
        throw new Refused("not_asked", TYPED_ONLY_REFUSAL);
      }
      return await askTyped(typed, { keep, why, withdraw, ...card });
    }
    const settled = withdrawOrKeepOf({ keep, why, withdraw });
    const asked = await ask(
      settled ?? card,
      isRecentMailAcknowledged,
      settled !== undefined,
      requestId
    );
    return "warning" in asked
      ? asked
      : { ...asked, ...addedTo(asked, settled !== undefined) };
  };

/** Label for an outside connector client (neither a paired agent nor his own Life app), from what the connector already knows. */
function connectorCallerClientOf(caller: Caller): string | undefined {
  if (
    caller.agent !== undefined ||
    isOwnersApp(caller) ||
    caller.reader.kind !== "app" ||
    caller.reader.clientId === ""
  ) {
    return undefined;
  }
  const { clientId } = caller.reader;
  let name: string | undefined;
  try {
    name = clientNameOf(clientId);
  } catch {
    name = undefined;
  }
  return name !== undefined && name !== "" && name !== clientId
    ? `${name} (${clientId})`
    : clientId;
}

/**
 * A card asked from the connector: his token's as his own (`owner`) or a paired agent's as its, submitted directly with
 * a `cursor` for its answer (with a targeted warning if the owner recently emailed the draft's recipients); his phone's
 * typed card (`typed`, alone) filled by `typedRequestOf` at one `now` and asked silently, from his phone or Mac app
 * (`isOwnersApp`). Its draft's uploads are copied to draft files first (`withDraftFilesOf`).
 */
export function submitRequestAtConnector(
  caller: Caller,
  card: OwnerRequestCard,
  isRecentMailAcknowledged: boolean | undefined,
  requestId?: string
): Promise<Record<string, unknown>> {
  const { agent } = caller;
  const callerClient = connectorCallerClientOf(caller);
  // Taken before the ask, so its answer is past the cursor.
  const cursor =
    agent === undefined ? undefined : ownerRequestCursorOf(clock());
  return requestSubmitterOf({
    addedTo: (asked, settled): Record<string, unknown> => {
      const now = clock();
      const ownOpen =
        !settled && callerClient !== undefined && typeof asked.id === "string"
          ? agentQuestionsNow(now)
              .filter(
                (d) =>
                  d.id !== asked.id &&
                  isPendingOrHeld(d) &&
                  d.callerClient === callerClient
              )
              .map((d) => ({
                age: cardAgeOf(d.at, now),
                id: d.id,
                pastDeadline: Date.parse(d.deadline) <= now.getTime(),
                title: d.title,
              }))
          : [];
      return {
        ...(!settled && typeof asked.id === "string"
          ? { deepLink: askDeepLinkOf(asked.id) }
          : {}),
        ...(cursor === undefined ? {} : { cursor }),
        ...(ownOpen.length > 0 ? { ownOpenCards: ownOpen } : {}),
      };
    },
    ask: async (
      ask,
      isAcknowledged,
      _settled,
      reservedId
    ): Promise<Record<string, unknown>> => {
      const files = await withDraftFilesOf(ask.draft, agent);
      const asked = await askedOrRecentMailWarningOf(
        submitOwnerRequest(
          agent ?? OWNER_ASKER,
          files ? { ...ask, draft: files } : ask,
          undefined,
          undefined,
          agent
            ? {
                requestId: reservedId,
                acknowledgeRecentMail: isAcknowledged,
                alsoRefuses: askFieldsProblemOf,
                refuseOwnerSteered: true,
              }
            : {
                ...(callerClient === undefined ? {} : { callerClient }),
                requestId: reservedId,
              }
        )
      );
      if (
        ask.draft !== undefined &&
        !("warning" in asked) &&
        typeof asked.id === "string"
      ) {
        void notifyPluginEvent({
          at: clock().toISOString(),
          entityId: asked.id,
          type: "draft.created",
        });
      }
      return asked;
    },
    ...(isOwnersApp(caller) ? { typed: submitOwnerComposedMessage } : {}),
  })(card, isRecentMailAcknowledged, requestId);
}

/** A withdraw or keep alone with its `why`, as `submitOwnerRequest` takes it (`Withdrawal`, `Keep` are strict); none for a card to ask. */
export const withdrawOrKeepOf = ({
  keep,
  why,
  withdraw,
}: Pick<OwnerRequestCard, "keep" | "why" | "withdraw">) => {
  if (keep) {
    return { keep, why };
  }
  return withdraw ? { why, withdraw } : undefined;
};

/** What a card's fields read as when none is given (the defaults `OwnerRequestSubmission` fills in). */
const UNGIVEN: Record<string, unknown> = OwnerRequestSubmission.parse({});

/** His typed card (`submitRequestAtConnector`), owner apps only: refused beside any other part of a card; answers its `ref` and the draft as stored (`shown`). */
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
  // One instant: the deadline is an hour from the same `now` `submitOwnerRequest` checks it against.
  const now = clock();
  const draft = (await withDraftFilesOf(
    typed.draft,
    undefined
  )) as MessageDraft;
  // The chat resolved first, so the card names it as he knows it ("To Mai"), never the phone's chat key; read once.
  const stored = await resolveDraft(draft, now, undefined, undefined, "typed");
  const { id } = await submitOwnerRequest(
    OWNER_ASKER,
    typedRequestOf({ draft, name: stored.to }, now),
    now,
    () => Promise.resolve(stored),
    {
      ...(typed.seenUpTo
        ? { seenUpTo: seenUpToOf(stored, typed.seenUpTo, typed.sameSecond) }
        : {}),
      typed: true,
    }
  );
  // What his phone shows of it: the draft as Life stored it (the chat's name, the files as read) and its `cardVersion`.
  const created = readAll().get(id);
  return {
    cardVersion: created ? await readSubmittedRequestVersion(created) : "",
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
