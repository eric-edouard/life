import type { Database } from "bun:sqlite";

import {
  agentOf,
  heldByAgents,
  heldStampOf,
  readAgentServiceStore,
  requestOwnersOf,
} from "../../agent-service-reads/agent-service-read";
import { clock } from "../../core/clock";
import { digest } from "../../core/hash";
import { settings } from "../../core/settings";
import { readAccessStatuses } from "../../memory/asks/access";
import {
  readDraftShown,
  readObservationSource,
} from "../../memory/lookups/find-refs";
import type { PaymentEvidenceCard } from "../../memory/lookups/payment-evidence";
import { readPaymentEvidenceProblem } from "../../memory/lookups/payment-evidence";
import { NO_LONGER_OPEN } from "../../memory/needs-owner/answer-owner-request";
import { withPayeeAccountsOf } from "../../memory/needs-owner/matter-list";
import {
  agentQuestionCheckOf,
  byAsked,
  isListedRequest,
  requestCountsOf,
  waitingCountOf,
  ownerRequestsAndKeyNow,
  readRequestsForOwner,
  readRequestMatters,
  readSingleOpenRequestForOwner,
  readVersionClosures,
  requestsOnMatterOf,
} from "../../memory/needs-owner/owner-request-model";
import { readLaterUntil } from "../../memory/owner-requests/defer-owner-request";
import type {
  HeldRead,
  RequestForOwner,
  RequestMatterSummary,
} from "../../memory/owner-requests/requests-for-owner";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import { readAll } from "../../memory/owner-requests/submitted-request-state";
import { readOpenSubmittedRequestsWithClosure } from "../../memory/owner-requests/submitted-requests";
import type { readPeople } from "../../memory/people/read-people";
import { withNetworkIdentity } from "../../memory/people/read-people";
import {
  hasAnyHidden,
  readHiddenSubjectsNow,
} from "../../memory/reads/hidden-visibility";
import { askDeepLinkOf, shownCardOf } from "../../memory/refs/refs";
import { dayNow, readEventZone, zoneNow } from "../../memory/time/zone-store";
import { readMessageById } from "../../memory/units/message-by-id";
import { readFiles, showFiles } from "../../memory/units/read-files";
import { readBroken } from "../health/broken-setup";
import { readSignIns } from "../health/networks-to-sign-in";
import { monthBudgetOf } from "../health/spending";
import { cardForApp } from "./card-for-app";
import {
  withOwnChatWords,
  withRequestChatFiles,
} from "./owner-request-chat-files";

// The open requests for the owner as every reader sees them (the connector, the app's answers, pushes, the nightly report, the status, the CLI):
// `readRequestsForOwner` over what registered agents hold, read from the agent service's store, which memory cannot read: a cheap stamp for
// its key, the facts only when the list is read again.

/** Each registered agent's open card as its holder's (its assignment's agent, else its asker): who, and that agent's session now, if any (never a link the card was asked with). */
export const requestHoldersOf = (
  db: Database,
  open: readonly Pick<SubmittedRequestForOwner, "agent" | "id">[]
) => {
  const owners = requestOwnersOf(db, open);
  return open.flatMap((d) => {
    const holder = owners[d.id]?.holder ?? d.agent;
    const agent =
      holder !== undefined && holder !== "" ? agentOf(db, holder) : null;
    return agent
      ? [
          [
            d.id,
            {
              agent: agent.id,
              ...(agent.link !== null && agent.link !== ""
                ? { session: agent.link }
                : {}),
            },
          ] as const,
        ]
      : [];
  });
};

/** What agents hold (`HeldRead`); null while the agent service is off or unreadable (then no card offers a Start). */
function readHeld(): HeldRead | null {
  const stamp = readAgentServiceStore(heldStampOf, "");
  if (stamp.state !== "ok") {
    return null;
  }
  return {
    cardHolders: (open) => {
      const r = readAgentServiceStore((db) => requestHoldersOf(db, open), []);
      return Object.fromEntries(r.state === "ok" ? r.value : []);
    },
    read: () => {
      const r = readAgentServiceStore(heldByAgents, []);
      return r.state === "ok" ? r.value : null;
    },
    stamp: stamp.value,
  };
}

const hostChecksNow = () => ({
  budget: monthBudgetOf(),
  readBroken,
  readSignIns,
});

/**
 * Every open check now (`readRequestsForOwner`), of every kind, excluding agent payment cards whose cited evidence
 * fails live provenance. An agent's card shows by the one visibility rule (`DRAFT_READERS.openRequests`), so the open requests and
 * every screen read the same card the same way.
 */
export const readOpenRequests = async (
  o: { coldNamingWaitMs?: number; now?: Date } = {}
) => {
  const open = await readRequestsForOwner(readHeld(), hostChecksNow(), o);
  return open.filter(readIsRequestShownTo("openRequests", o.now));
};

/**
 * Whether reader `reader` shows open request `c` now: an agent's card by the one visibility rule (`readDraftShown`,
 * its payment check included), any other by its payment check alone (`isSafePaymentCard`).
 */
const readIsRequestShownTo = (
  reader: "openRequests" | "readMatter",
  now = clock()
) => {
  const stored = readAll();
  const isShown = readDraftShown(reader, now);
  return (
    c: { group?: string | null; ref?: string } & PaymentEvidenceCard
  ): boolean => {
    const d =
      c.group === "agent question" && c.ref !== undefined
        ? stored.get(c.ref)
        : undefined;
    // Each card here is open by the open requests' own reading (an answer whose look never finished is voided); the rule
    // judges the rest.
    return d === undefined
      ? isSafePaymentCard(c)
      : isShown({ ...d, state: "open" });
  };
};

/**
 * How long a screen waits for the voice server's first naming queue (`readNamingQueue`): then it shows the rest, and a
 * later read the voices. For reads that only show: one that answers a card or names a voice waits for the whole queue.
 */
export const SHOWN_NAMING_WAIT_MS = 3000;

/** Whether a card's payment needs (if an agent supplied any) still pass live non-deleted provenance. */
export const isSafePaymentCard = (
  c: { group?: string | null } & PaymentEvidenceCard
): boolean =>
  c.group !== "agent question" || readPaymentEvidenceProblem(c) === undefined;

/** The open requests now, the whole list (`isListedRequest`): pushes, the status, the overview and the nightly read it. */
export const readListedRequests = async () =>
  (await readOpenRequests()).filter(isListedRequest);

/** Until when his Later holds an open request, read once for a whole list. */
const readRequestLater = () => {
  const laterUntil = readLaterUntil();
  return (c: Pick<RequestForOwner, "deadline" | "ref">) =>
    laterUntil(c.ref, c.deadline);
};

/** How many requests wait on him now (`waitingCountOf`): the number on his phone's badge. */
export const readWaitingCount = async () =>
  waitingCountOf(await readListedRequests(), readRequestLater());

/** Every open check now with the key it was read from (`ownerRequestsAndKeyNow`): for the connector's versioned reads, the cards the open requests show (`readIsRequestShownTo`), the refs it hides folded into the key (a deletion or a Later changes no request line). */
export const readOpenRequestsAndKey = async (
  o: { coldNamingWaitMs?: number; forMatters?: boolean } = {}
): ReturnType<typeof ownerRequestsAndKeyNow> => {
  const { generation, key, requestsForOwner } = await ownerRequestsAndKeyNow(
    readHeld(),
    hostChecksNow(),
    o
  );
  const isShown = readIsRequestShownTo("openRequests");
  const shown: typeof requestsForOwner = [];
  const hidden: string[] = [];
  for (const c of requestsForOwner) {
    if (isShown(c)) {
      shown.push(c);
    } else if (c.ref) {
      hidden.push(c.ref);
    }
  }
  return {
    generation,
    key: hidden.length > 0 ? `${key}|hidden:${hidden.join(",")}` : key,
    requestsForOwner: shown,
  };
};

/** The open request `ref`; throws when none is open. */
export async function readOpenRequestForOwner(ref: string) {
  const request = await readSingleOpenRequestForOwner(
    ref,
    readHeld(),
    hostChecksNow()
  );
  if (!request || !readIsRequestShownTo("openRequests")(request)) {
    throw new Error(NO_LONGER_OPEN);
  }
  return request;
}

/** Where a clip or quoted message was recorded. Only the read copy is enriched; the draft he approves stays as stamped. */
export function requestWithEventZones<C extends Partial<RequestForOwner>>(
  c: C
): C {
  const stamped = <T extends { at: string | null }>(value: T) => {
    const timeZone = readEventZone(value.at);
    return timeZone !== undefined && timeZone !== ""
      ? { ...value, timeZone }
      : value;
  };
  const draftOf = (draft: NonNullable<RequestForOwner["draft"]>) =>
    draft.recent ? { ...draft, recent: draft.recent.map(stamped) } : draft;
  return {
    ...c,
    ...((c.clips?.length ?? 0) > 0 && { clips: c.clips?.map(stamped) }),
    ...(c.said && { said: stamped(c.said) }),
    ...(c.since && { since: stamped(c.since) }),
    ...(c.draft && { draft: draftOf(c.draft) }),
    ...((c.confirm?.length ?? 0) > 0 && {
      confirm: c.confirm?.map(requestWithEventZones),
    }),
  };
}

/** A connector read's `version`: a short digest of what it answers from (the open requests' list, the matters' answer). */
export const answerVersionOf = (text: string) => digest("sha256", text, 16);

/** A versioned read's answer when the caller already holds its `version` (`ifNot`). */
export const unchangedOf = (version: string) => ({
  unchanged: true as const,
  version,
});

/** Attaches each connector request card's `deepLink` (`life://open?kind=requestForOwner&ref=…`), never on `read_life_conversation`. */
const withRequestDeepLink = <C extends Partial<RequestForOwner>>(c: C) => {
  const shown = withRequestChatFiles(c);
  return shown.ref !== undefined && shown.ref !== ""
    ? { ...shown, deepLink: askDeepLinkOf(shown.ref) }
    : shown;
};

/**
 * `read_pending_owner_requests`: `limit` requests from the open requests, after the card `after` (else from the first), what blocks first, then most
 * pressing, with how many there are of each group and how many block, and the open requests' `version`: its order holds while
 * the version does. Answered ones leave, so reading again shows the next. With `pushId` (a push's), only that card, or
 * none when it is answered; the counts stay every open request's. With `ifNot` its version, only `unchangedOf` it.
 */
export async function readPendingOwnerRequests(
  limit: number,
  o: {
    after?: string;
    his?: boolean;
    ifNot?: string;
    includeHidden?: boolean;
    pushId?: string;
  } & Parameters<typeof cardForApp>[0] = {}
) {
  const now = clock();
  let shown = requestsForReaderOf(
    (
      await readOpenRequestsAndKey({ coldNamingWaitMs: SHOWN_NAMING_WAIT_MS })
    ).requestsForOwner
      .filter(isListedRequest)
      .map(requestWithEventZones),
    o.his
  )
    .map(cardForApp(o))
    .map(withOwnChatWords(o));
  let hiddenStamp = "";
  if (o.his === true && o.includeHidden !== true) {
    const visibility = await readHiddenSubjectsNow(now);
    hiddenStamp = visibility.stamp;
    if (hasAnyHidden(visibility.hidden)) {
      shown = shown.filter((c) => !visibility.isRequestHidden(c));
    }
  }
  const hasAfter = o.after !== undefined && o.after !== "";
  const from = hasAfter ? shown.findIndex((c) => c.ref === o.after) + 1 : 0;
  if (from === 0 && hasAfter) {
    throw new Error(
      `No open request ${o.after}: the open requests changed, read it from the start.`
    );
  }
  // The answer's own version, never the key's: under the lock a card can change under the same files' stamp (life#779),
  // checked enrichment and payment withholding included, and the counts change with his day and his Laters while the cards stay the same.
  const counts = requestCountsOf(shown, now, zoneNow(), readRequestLater());
  const version = answerVersionOf(
    JSON.stringify([
      shown,
      counts.deadlinesToday,
      counts.waiting,
      hiddenStamp,
      o.includeHidden === true,
    ])
  );
  if (o.ifNot === version) {
    return unchangedOf(version);
  }
  const page =
    o.pushId !== undefined && o.pushId !== ""
      ? shown.filter((c) => c.pushId === o.pushId)
      : shown.slice(from, from + limit);
  return {
    requestsForOwner: page.map(withRequestDeepLink),
    ...counts,
    version,
  };
}

/** A step observation's source message as Life read it, its files as lines, unredacted (`withPayeeAccountsOf`'s only reader); none once deleted. */
function readStepSourceText(step: string) {
  const source = readObservationSource(step);
  const found =
    source && readMessageById({ message: source.ref, source: source.channel });
  return found?.found === true && found.event.deleted !== true
    ? showFiles([found.event], readFiles())[0]?.text
    : undefined;
}

/** Checks as a reader sees them; withholds open agent payment cards whose cited evidence became deleted or unreadable, and when `his` (`read_pending_owner_requests`, `read_matter` on his token) adds the payee's IBAN to his payment cards (`withPayeeAccountsOf`). */
export const requestsForReaderOf = <
  C extends Parameters<typeof withPayeeAccountsOf>[0][number] & {
    group?: string | null;
  } & PaymentEvidenceCard,
>(
  requests: readonly C[],
  his = false
) => {
  const safe = requests.filter(isSafePaymentCard);
  return his ? withPayeeAccountsOf(safe, readStepSourceText) : safe;
};

/** Full open-card projection for a scheduled card (options with marks, `cardVersion`, `draft`, `networkIdentity`, `scheduledFor`). */
export async function scheduledCardProjectionOf(
  d: SubmittedRequestForOwner,
  people: Awaited<ReturnType<typeof readPeople>>,
  access = readAccessStatuses()
) {
  const closures = await readVersionClosures(d);
  const base = agentQuestionCheckOf(
    d,
    access,
    settings().payments?.payWith,
    [],
    closures
  );
  const held =
    d.matter === undefined
      ? undefined
      : (await readRequestMatters(dayNow())).find((m) => m.id === d.matter);
  const matter: RequestMatterSummary | null = held
    ? { id: held.id, important: held.important || undefined, name: held.name }
    : null;
  const shown = { ...shownCardOf({ ...base, confirm: [] }), matter };
  const identified = withNetworkIdentity(shown, new Map(), people);
  return requestWithEventZones(identified);
}

/** Scheduled cards on matter `id`, projected as full open cards (shown by `DRAFT_READERS.readMatter`). */
export async function readScheduledMatterRequests(
  id: string,
  people: Awaited<ReturnType<typeof readPeople>>,
  now = clock()
) {
  const isShown = readDraftShown("readMatter", now);
  const scheduled = readOpenSubmittedRequestsWithClosure(now).all.filter(
    (d) => d.state === "scheduled" && d.matter === id && isShown(d)
  );
  if (scheduled.length === 0) {
    return [];
  }
  const access = readAccessStatuses();
  return await Promise.all(
    scheduled.map(async (d) =>
      withRequestDeepLink(await scheduledCardProjectionOf(d, people, access))
    )
  );
}

/** A matter's open requests for the owner as shown to this reader, oldest first. */
export const matterRequestsForOwnerOf = (
  open: RequestForOwner[],
  id: string,
  his: boolean
) => {
  const laterOf = readLaterUntil();
  return requestsForReaderOf(
    requestsOnMatterOf(open, id)
      .filter(readIsRequestShownTo("readMatter"))
      .map(requestWithEventZones),
    his
  )
    .map(withRequestDeepLink)
    .map(withLaterUntilOf(laterOf))
    .toSorted(byAsked);
};

/** A card with when his Later on it ends (`laterUntil`), while it stands: `read_matter` keeps such a card on its matter (`DRAFT_READERS.readMatter`). */
const withLaterUntilOf =
  (laterOf: (ref: string) => string | undefined) =>
  <C extends Pick<RequestForOwner, "ref">>(
    c: C
  ): C & { laterUntil?: string } => {
    const laterUntil = laterOf(c.ref);
    return laterUntil === undefined ? c : { ...c, laterUntil };
  };
