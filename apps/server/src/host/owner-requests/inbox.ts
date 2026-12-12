import type { Database } from "bun:sqlite";
import {
  agentOf,
  beingFixedOf,
  complaintsAtWork,
  heldByAgents,
  heldStampOf,
  readAgentServiceStore,
  requestOwnersOf,
} from "../../agent-service-reads/agent-service-read";
import { clock } from "../../core/clock";
import { digest } from "../../core/hash";
import { NO_LONGER_OPEN } from "../../memory/owner-requests/answer-owner-request";
import {
  byAsked,
  ownerRequestsAndKeyNow,
  readRequestsForOwner,
  requestsOnMatterOf,
} from "../../memory/owner-requests/owner-request-model";
import type {
  HeldRead,
  RequestForOwner,
} from "../../memory/owner-requests/requests-for-owner";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import {
  inboxOf,
  isInboxRequestForOwner,
} from "../../memory/reads/opening-part";
import { readObservationSource } from "../../memory/reads/read-appointments";
import { withPayeeAccountsOf } from "../../memory/reads/your-move";
import { askDeepLinkOf } from "../../memory/refs/refs";
import { readEventZone, zoneNow } from "../../memory/time/zone-store";
import { readMessageById } from "../../memory/units/message-by-id";
import { readFiles, showFiles } from "../../memory/units/read-files";
import { monthBudgetOf } from "../outputs/spending";
import { withRequestChatFiles } from "./owner-request-chat-files";

// The open checks as every reader sees them (the connector, the app's answers, pushes, the nightly report, the status, the CLI):
// `readRequestsForOwner` over what registered agents hold, read from the agent service's store, which memory cannot read: a cheap stamp for
// its key, the facts only when the list is read again; and his complaints the caretaker holds (a few rows, in its key),
// shown with the caretaker's open card among the requests the list is read from.

/** Each registered agent's open card as its holder's (its assignment's agent, else its asker): who, and that agent's session now, if any (never a link the card was asked with). */
export const requestHoldersOf = (
  db: Database,
  open: readonly Pick<SubmittedRequestForOwner, "agent" | "id">[]
) => {
  const owners = requestOwnersOf(db, open);
  return open.flatMap((d) => {
    const holder = owners[d.id]?.holder ?? d.agent;
    const agent = holder ? agentOf(db, holder) : null;
    return agent
      ? [
          [
            d.id,
            { agent: agent.id, ...(agent.link ? { session: agent.link } : {}) },
          ] as const,
        ]
      : [];
  });
};

/** What agents hold (`HeldRead`); null while the agent service is off or unreadable (then no new matter is offered). */
function readHeld(): HeldRead | null {
  const stamp = readAgentServiceStore(heldStampOf, "");
  if (stamp.state !== "ok") {
    return null;
  }
  const complaints = readAgentServiceStore(complaintsAtWork, []);
  const atWork = complaints.state === "ok" ? complaints.value : [];
  return {
    cardHolders: (open) => {
      const r = readAgentServiceStore((db) => requestHoldersOf(db, open), []);
      return Object.fromEntries(r.state === "ok" ? r.value : []);
    },
    // Over the requests the list is read from, so a card answered since never shows; the agent service unreadable then, the
    // complaints still show as being fixed, without the card (they never block again on a failed read).
    complaints: (requests) => {
      const r = readAgentServiceStore((db) => beingFixedOf(db, requests), []);
      return r.state === "ok"
        ? r.value
        : atWork.map(({ ask, since }) => ({
            ask,
            context: null,
            line: null,
            since,
          }));
    },
    read: () => {
      const r = readAgentServiceStore(heldByAgents, []);
      return r.state === "ok" ? r.value : null;
    },
    stamp: JSON.stringify([stamp.value, atWork]),
  };
}

/** Every open check now (`readRequestsForOwner`), of every kind: his inbox, in its order (`inboxOrderOf`). The status's `left` counts them; the badge, what blocks (`nowCountOf`). */
export const readOpenRequests = () =>
  readRequestsForOwner(readHeld(), monthBudgetOf());

/** His inbox now: the open checks it shows (`isInboxRequestForOwner`: an ending check shows on its matter's page only). The badge, pushes, the status's `left`, the nightly and his phone's inbox read it. */
export const readInboxRequestsForOwner = async () =>
  (await readOpenRequests()).filter(isInboxRequestForOwner);

/** Every open check now with the key it was read from (`ownerRequestsAndKeyNow`): for the connector's versioned reads. */
export const readOpenRequestsAndKey = () =>
  ownerRequestsAndKeyNow(readHeld(), monthBudgetOf());

/** The open request `ref`; throws when none is open. */
export async function readOpenRequestForOwner(ref: string) {
  const request = (await readOpenRequests()).find((c) => c.ref === ref);
  if (!request) {
    throw new Error(NO_LONGER_OPEN);
  }
  return request;
}

/** Where a clip or quoted message was recorded. Only the read copy is enriched; the draft he approves stays as stamped. */
export function checkWithEventZones<C extends Partial<RequestForOwner>>(
  c: C
): C {
  const stamped = <T extends { at: string | null }>(value: T) => {
    const timeZone = readEventZone(value.at);
    return timeZone ? { ...value, timeZone } : value;
  };
  const draftOf = (draft: NonNullable<RequestForOwner["draft"]>) =>
    draft.recent ? { ...draft, recent: draft.recent.map(stamped) } : draft;
  return {
    ...c,
    ...(c.clips?.length && { clips: c.clips.map(stamped) }),
    ...(c.said && { said: stamped(c.said) }),
    ...(c.since && { since: stamped(c.since) }),
    ...(c.draft && { draft: draftOf(c.draft) }),
    ...(c.confirm?.length && { confirm: c.confirm.map(checkWithEventZones) }),
  };
}

/** A connector read's `version`: a short digest of what it answers from (the inbox's list, the matters' answer). */
export const answerVersionOf = (text: string) => digest("sha256", text, 16);

/** A versioned read's answer when the caller already holds its `version` (`ifNot`). */
export const unchangedOf = (version: string) => ({
  unchanged: true as const,
  version,
});

/** Attaches each connector request card's `deepLink` (`life://open?kind=decision&ref=…`), never on `read_life_conversation`. */
const withRequestDeepLink = <C extends Partial<RequestForOwner>>(c: C) => {
  const shown = withRequestChatFiles(c);
  return shown.ref ? { ...shown, deepLink: askDeepLinkOf(shown.ref) } : shown;
};

/**
 * `read_pending_owner_requests`: `limit` checks of his inbox, after the card `after` (else from the first), what blocks first, then most
 * pressing, with how many there are of each group and how many block, and the inbox's `version`: its order holds while
 * the version does. Answered ones leave, so reading again shows the next. With `pushId` (a push's), only that card, or
 * none when it is answered; the counts stay the whole inbox's. With `ifNot` its version, only `unchangedOf` it.
 */
export async function readInbox(
  limit: number,
  o: { after?: string; his?: boolean; ifNot?: string; pushId?: string } = {}
) {
  const shown = (await readOpenRequestsAndKey()).checks
    .filter(isInboxRequestForOwner)
    .map(checkWithEventZones);
  const from = o.after ? shown.findIndex((c) => c.ref === o.after) + 1 : 0;
  if (from === 0 && o.after) {
    throw new Error(
      `No open request ${o.after}: the inbox changed, read it from the start.`
    );
  }
  // The answer's own version, never the key's: under the lock a card can change under the same files' stamp (life#779),
  // and the counts change with his day (what is due today) while the cards stay the same.
  const counts = inboxOf(shown, clock(), zoneNow());
  const version = answerVersionOf(
    JSON.stringify([shown, counts.deadlinesToday])
  );
  if (o.ifNot === version) {
    return unchangedOf(version);
  }
  const page = o.pushId
    ? shown.filter((c) => c.pushId === o.pushId)
    : shown.slice(from, from + limit);
  return {
    decisions: requestsForReaderOf(page, o.his).map(withRequestDeepLink),
    ...counts,
    version,
  };
}

/** A step observation's source message as Life read it, its files as lines, unredacted (`withPayeeAccountsOf`'s only reader). */
function readStepSourceText(step: string) {
  const source = readObservationSource(step);
  const found =
    source && readMessageById({ message: source.ref, source: source.channel });
  return found?.found
    ? showFiles([found.event], readFiles())[0]?.text
    : undefined;
}

/** Checks as a reader sees them; `his` (his own app's read: `read_pending_owner_requests`, `read_matter` on his token) adds the payee's IBAN to his payment cards (`withPayeeAccountsOf`). */
export const requestsForReaderOf = <
  C extends Parameters<typeof withPayeeAccountsOf>[0][number],
>(
  requests: readonly C[],
  his = false
) => (his ? withPayeeAccountsOf(requests, readStepSourceText) : requests);

/** A matter's open requests for the owner as shown to this reader, oldest first. */
export const matterRequestsForOwnerOf = (
  open: RequestForOwner[],
  id: string,
  his: boolean
) =>
  requestsForReaderOf(
    requestsOnMatterOf(open, id).map(checkWithEventZones),
    his
  )
    .map(withRequestDeepLink)
    .toSorted(byAsked);
