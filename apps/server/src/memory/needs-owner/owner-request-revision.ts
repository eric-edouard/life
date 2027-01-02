import { clock } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { LIFE_ASKER, OWNER_ASKER } from "../../core/life-names";
import { cardMoved, notDone } from "../../core/refused";
import type { RequestVersionClosure } from "../owner-requests/owner-request-version";
import {
  isStaleVersion,
  STALE_WORDS,
} from "../owner-requests/owner-request-version";
import { inOwnerRequestsTurn } from "../owner-requests/owner-requests-lock";
import type { SubmittedRequestForOwner } from "../owner-requests/submitted-request-events";
import {
  OWNER_REQUESTS,
  OWNER_REQUESTS_VERSION,
  SubmittedRequestEvent,
} from "../owner-requests/submitted-request-events";
import { requireOpenSubmittedRequest } from "./hand-edit";
import { agentQuestionVersionOf } from "./submitted-request-summary";

// His "Change something…" on a draft card (his ruling of 4 Dec 2026): his words go to the agent that asked it, never
// to Ask Life, and the card stays where it is, being redone, until its asker's card `revises` it in its place
// (`contestOfAskIn`), he stops it (`stopRevision`) or `REVISION_WAIT` passes. Only this gesture revises a card: his other words never do.

/** Whether his change can go to card `d`'s asker: a draft an agent asked (never his own app's, never Life's). */
export const isRevisableOf = (
  d: Pick<SubmittedRequestForOwner, "asker" | "draft">
) => d.draft !== undefined && d.asker !== OWNER_ASKER && d.asker !== LIFE_ASKER;

/**
 * His words `words` asking card `id`'s asker to change its draft: one `revision-asked` line; its asker hears
 * `requestForOwner.revision_asked` (a paired agent's poll, the agent service's wake). Refused on a card not open, with no draft,
 * or asked by no agent (his own app's, Life's). `version.named`, the `cardVersion` he saw: a card changed since (his hand
 * edit elsewhere keeps its ref) is refused (`card_moved`), never asked to change words he didn't see; his connector's
 * door (`reviseDraftWithVersion`) always names one.
 */
export function askRevision(
  id: string,
  words: string,
  explicitNow?: Date,
  version?: { closures?: readonly RequestVersionClosure[]; named?: string }
) {
  // The open check and the line in one turn: an answer or a replacement landing between them is never asked to change.
  return inOwnerRequestsTurn(() => {
    const atNow = explicitNow ?? clock();
    const d = requireOpenSubmittedRequest(id, atNow);
    if (
      version?.named !== undefined &&
      isStaleVersion(
        version.named,
        agentQuestionVersionOf(d, version.closures),
        d.draft !== undefined
      )
    ) {
      throw cardMoved(STALE_WORDS);
    }
    if (!d.draft) {
      throw notDone("only one draft can be changed this way.");
    }
    if (!isRevisableOf(d)) {
      throw notDone("no agent asked it: edit its draft by hand.");
    }
    appendJsonl(OWNER_REQUESTS, SubmittedRequestEvent, [
      {
        at: atNow.toISOString(),
        id,
        kind: "revision-asked",
        schemaVersion: OWNER_REQUESTS_VERSION,
        words,
      },
    ]);
    return { kind: "revising" as const, ref: id };
  });
}

/**
 * His Stop of that change on card `id`: its words stand as they are, his Send is back, and its asker's late `revises` is
 * refused. Nothing being changed (it landed first, or never came) writes nothing.
 */
export function stopRevision(id: string, explicitNow?: Date) {
  return inOwnerRequestsTurn(() => {
    const atNow = explicitNow ?? clock();
    const d = requireOpenSubmittedRequest(id, atNow);
    if (d.revision) {
      appendJsonl(OWNER_REQUESTS, SubmittedRequestEvent, [
        {
          at: atNow.toISOString(),
          id,
          kind: "revision-stopped",
          schemaVersion: OWNER_REQUESTS_VERSION,
        },
      ]);
    }
    return { kind: "revision_stopped" as const, ref: id };
  });
}
