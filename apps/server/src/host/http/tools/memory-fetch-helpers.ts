import { readFileSync } from "node:fs";
import { join } from "node:path";

import { PUSH_ID } from "@life/push-relay/push";
import { z } from "zod";

import { readAgentServiceStore } from "../../../agent-service-reads/agent-service-read";
import { readOpenQuestionFromStore } from "../../../agent-service-reads/open-questions";
import {
  entriesOfCards,
  readThreadVisualFromStore,
} from "../../../agent-service-reads/thread-reads";
import { notDone, refusalOfWords } from "../../../core/refused";
import { readAccessStatuses } from "../../../memory/asks/access";
import { deletionsNow } from "../../../memory/corrections/corrections";
import { messageRefOf } from "../../../memory/corrections/deletions";
import {
  hiddenRecordWordsOf,
  isSourceHidden,
} from "../../../memory/corrections/hidden-sources";
import { PERSON_PICTURES, pictureFileOf } from "../../../memory/identity/party";
import { readsOnce } from "../../../memory/lookups/find-refs";
import { readPaymentEvidenceProblem } from "../../../memory/lookups/payment-evidence";
import { standingInstructionsFor } from "../../../memory/matters/instructions";
import { readLaterUntil } from "../../../memory/owner-requests/defer-owner-request";
import { shownOutcomeOf } from "../../../memory/owner-requests/submitted-request-events";
import {
  isHiddenByDeletion,
  STEP_DELETED,
} from "../../../memory/owner-requests/submitted-request-state";
import { readSubmittedRequestById } from "../../../memory/owner-requests/submitted-requests";
import { readPeople } from "../../../memory/people/read-people";
import { offersOf, openById } from "../../../memory/reads/memory-holdings";
import {
  SubmittedRequestId,
  askDeepLinkOf,
  chatRefOf,
  parseRef,
} from "../../../memory/refs/refs";
import { openScreenWords } from "../../../memory/search/search";
import { asData } from "../../../memory/units/unit-lines";
import { personalParts } from "../../../personal/person-parts";
import { situationDescriptionSuffix } from "../../../personal/personal-add-ons";
import { annotationsForEntities } from "../../../plugins/plugin-annotations";
import { isoDateTime } from "../../../records/fields";
import { isOwnersApp, type Caller } from "../../connector/tool-call";
import { isGoneOf } from "../../life-thread/life-thread";
import { closedCardOf } from "../../life-thread/life-thread-items";
import {
  readExactAlertById,
  readExactAlerts,
} from "../../matters/exact-alerts";
import { readPeopleAndOrganizations } from "../../matters/matter-rows";
import { withPhoneParts } from "../../matters/person-now-inputs";
import { messagingNow } from "../../messaging/chat-marks";
import { cardForApp } from "../../open-requests/card-for-app";
import {
  readOpenRequests,
  requestWithEventZones,
  scheduledCardProjectionOf,
  SHOWN_NAMING_WAIT_MS,
} from "../../open-requests/open-requests";
import {
  withOwnChatWords,
  withRequestChatFiles,
} from "../../open-requests/owner-request-chat-files";
import { readPublishedMeeting } from "../../outputs/appointments-calendar";
import { messageFilesForAgent } from "../../owner-requests/message-files-for-agent";
import type { LifeServer } from "../mcp-tool";
import { namingOwner } from "../mcp-tool";

/** `fetch`'s arguments: an id, and a recording's page or cut. */
export const FetchArgs = z.object({
  at: isoDateTime
    .optional()
    .describe("A recording cut from this instant (a call's `at`)"),
  fromTurn: z.int().min(0).optional(),
  id: z
    .string()
    .describe(
      "Conversation id, unit id or turn ref from another tool, or a read part ref from Next reads"
    ),
  limit: z.int().min(1).max(500).optional(),
  until: isoDateTime
    .optional()
    .describe("A recording cut before this instant (a call's `until`)"),
  waitSeconds: z
    .int()
    .min(1)
    .max(120)
    .optional()
    .describe(
      "When fetching a live recording whose transcript is still in progress, wait up to this many seconds for new turns or completion"
    ),
});

const readExactAlertFetch = (
  id: string
): Record<string, unknown> | undefined => {
  if (!(id.startsWith("alrt_") || PUSH_ID.test(id))) {
    return undefined;
  }
  const alert = readExactAlertById(id);
  if (alert !== undefined) {
    const messageRef: string = messageRefOf(alert.channel, alert.eventId);
    const messaging =
      alert.chat === undefined ? undefined : messagingNow(alert.channel);
    const chatRef: string | undefined =
      alert.chat !== undefined && messaging !== undefined
        ? chatRefOf(alert.channel, messaging.readChatKeyOf()(alert.chat))
        : undefined;
    return {
      ...alert,
      ...(chatRef === undefined ? {} : { chatRef }),
      messageRef,
    };
  }
  if (id.startsWith("alrt_")) {
    throw notDone(`alert ${id} was not found.`);
  }
  return undefined;
};

type FetchedRequest = NonNullable<ReturnType<typeof readSubmittedRequestById>>;

/** Send outcome of a fetched submitted request. */
const fetchedRequestSendOf = (send: NonNullable<FetchedRequest["send"]>) =>
  send.kind === "sent"
    ? {
        at: send.at,
        eventId: send.eventId,
        ...(send.moreEventIds === undefined
          ? {}
          : { moreEventIds: send.moreEventIds }),
        state: "sent" as const,
      }
    : {
        at: send.at,
        ...(send.canRetry === false ? { canRetry: false } : {}),
        error: send.error,
        ...(send.stopped === undefined ? {} : { stopped: send.stopped }),
        state:
          refusalOfWords(send.error) === "not_sent"
            ? ("not_sent" as const)
            : ("may_have_gone" as const),
      };

/** Safe lifecycle and outcome fields of a fetched submitted request (never raw admin output). */
const fetchedRequestOutcomeOf = (d: FetchedRequest) => ({
  added: d.answer ? (shownOutcomeOf(d.added, "eventId") ?? null) : null,
  answer: d.answer
    ? {
        at: d.answer.at,
        note: d.answer.note ?? null,
        options: d.answer.options,
        via: d.answer.via,
      }
    : null,
  matter: d.matter ?? null,
  ...(d.answer?.purchase?.kind === "automatic"
    ? {
        purchase: {
          seller: d.answer.purchase.seller,
          item: d.answer.purchase.item,
          amount: d.answer.purchase.amount,
          currency: d.answer.purchase.currency,
          outcome: d.purchaseResult?.outcome ?? "unknown",
        },
      }
    : {}),
  ran:
    d.answer && d.ran
      ? {
          at: d.ran.at,
          error: d.ran.error ?? null,
          lastLine: d.ran.lastLine ?? null,
          result: d.ran.result,
        }
      : null,
  send: d.send === undefined ? null : fetchedRequestSendOf(d.send),
  state: d.state,
  withdrawn: d.withdrawn
    ? {
        ...(d.withdrawn.answeredInChatAt === undefined
          ? {}
          : { answeredInChatAt: d.withdrawn.answeredInChatAt }),
        at: d.withdrawn.at,
        ...(d.withdrawn.byOwner === true ? { byOwner: true } : {}),
        ...(d.withdrawn.replacedBy === undefined
          ? {}
          : { replacedBy: d.withdrawn.replacedBy }),
        why: d.withdrawn.why,
      }
    : null,
});

/** Whether request `d` must be withheld from `fetch` for deletions, hidden sources, unsafe open payment evidence, or an unreadable/deleted origin thread entry. */
const hiddenRequestMessageOf = (
  bare: string,
  d: FetchedRequest | undefined
): string | undefined => {
  if (
    d === undefined ||
    d.state === "sent_back" ||
    d.state === "held" ||
    d.delivered?.verdict === "send_back" ||
    d.withdrawn?.why === STEP_DELETED
  ) {
    return asData([`(no request ${bare})`]);
  }
  const gone = deletionsNow().refs;
  if (isHiddenByDeletion(gone, d)) {
    return asData([`(no request ${bare})`]);
  }
  if (isSourceHidden(d.draft?.channel)) {
    return asData([`(${hiddenRecordWordsOf(bare)})`]);
  }
  if (
    (d.state === "open" || d.state === "waiting") &&
    readPaymentEvidenceProblem(d) !== undefined
  ) {
    return asData([`(no request ${bare})`]);
  }
  const originDeleted = readAgentServiceStore(
    (db) =>
      entriesOfCards(db, [d.id], d.at).some(
        (e) => e.deleted_at !== null || isGoneOf(gone, e)
      ),
    false,
    true
  );
  return originDeleted.state !== "ok" || originDeleted.value
    ? asData([`(no request ${bare})`])
    : undefined;
};

/**
 * Read-only view of one submitted owner request (`dec_…`) for the owner's app or main session alone (`answersHim`).
 */
async function readOwnerRequestFetch(
  id: string,
  caller: Parameters<typeof cardForApp>[0]
): Promise<string | Record<string, unknown> | undefined> {
  const bare = id.startsWith("life:") ? id.slice(5) : id;
  if (!SubmittedRequestId.safeParse(bare).success) {
    return undefined;
  }
  const d = readSubmittedRequestById(bare);
  const withheld = hiddenRequestMessageOf(bare, d);
  if (withheld !== undefined || d === undefined) {
    return withheld;
  }
  const withOwnWords = withOwnChatWords(caller);
  const isSending =
    d.answer !== undefined &&
    d.sendStarted !== undefined &&
    d.send === undefined;
  const meta = {
    ...(d.assignment === undefined ? {} : { assignment: d.assignment }),
    ...(d.handEditedAt === undefined ? {} : { handEditedAt: d.handEditedAt }),
    ...(d.remainderOf === undefined ? {} : { remainderOf: d.remainderOf }),
    ...(d.supersededBy === undefined ? {} : { supersededBy: d.supersededBy }),
    ...(isSending ? { sending: true as const } : {}),
    ...fetchedRequestOutcomeOf(d),
  };
  if (d.state === "open") {
    const open = (
      await readOpenRequests({ coldNamingWaitMs: SHOWN_NAMING_WAIT_MS })
    ).find((c) => c.ref === d.id);
    if (open === undefined) {
      return asData([`(no request ${bare})`]);
    }
    const shown = cardForApp(caller)(
      withOwnWords(withRequestChatFiles(requestWithEventZones(open)))
    );
    const laterUntil = readLaterUntil()(d.id, d.deadline);
    return {
      ...shown,
      deepLink: askDeepLinkOf(d.id),
      ...(laterUntil === undefined ? {} : { laterUntil }),
      ...meta,
      matter: shown.matter ?? d.matter ?? null,
    };
  }
  if (d.state === "scheduled") {
    const shown = withOwnWords(
      withRequestChatFiles(
        await scheduledCardProjectionOf(
          d,
          await readPeople(),
          readAccessStatuses()
        )
      )
    );
    return {
      ...shown,
      deepLink: askDeepLinkOf(d.id),
      ...meta,
      matter: shown.matter ?? d.matter ?? null,
    };
  }
  const {
    cardVersion: _closedVersion,
    confirm: _closedConfirm,
    rate: _rate,
    sent: _sent,
    undo: _undo,
    ...closed
  } = withOwnWords(
    withRequestChatFiles(
      closedCardOf(d, {
        access: readAccessStatuses(),
        offers: new Map(),
        ownMessages: new Map(),
        people: await readPeople(),
      })
    )
  );
  return {
    ...closed,
    deepLink: askDeepLinkOf(d.id),
    ...meta,
  };
}

/**
 * Whether this caller is the owner's own app or his main session, whose answers are his: what was seen on his screen is
 * found for them alone. A registered agent, which an event can wake, is told of none.
 */
export const answersHim = ({
  can,
  server,
}: Pick<Caller<LifeServer>, "can" | "server">) =>
  can.isHisRead || server.isMainSession === true;

/** Whether `id` is a person's or organization's `now`, linked as `life:` or not. */
const isPersonNow = (id: string) => {
  const ref = parseRef(id.startsWith("life:") ? id.slice(5) : id);
  return !("error" in ref) && ref.kind === "person" && ref.read.part === "now";
};

function withPersonAnnotations(
  read: string | Record<string, unknown>
): string | Record<string, unknown> {
  if (typeof read !== "object") {
    return read;
  }
  if ("ref" in read && typeof read.ref === "string") {
    const annotations =
      annotationsForEntities("person", [read.ref]).get(read.ref) ?? [];
    return annotations.length > 0 ? { ...read, annotations } : read;
  }
  if (
    "now" in read &&
    typeof read.now === "object" &&
    read.now !== null &&
    "ref" in read.now &&
    typeof read.now.ref === "string"
  ) {
    const ref = read.now.ref;
    const annotations = annotationsForEntities("person", [ref]).get(ref) ?? [];
    return annotations.length > 0
      ? { ...read, now: { ...read.now, annotations } }
      : read;
  }
  return read;
}

export const readPeopleAndOrganizationsAnnotated: typeof readPeopleAndOrganizations =
  async (name, o) =>
    withPersonAnnotations(await readPeopleAndOrganizations(name, o));

/**
 * Opens any `fetch` ref with per-request appointment calendar bounds, the server's tool pages among the ask pages.
 */
export const openFetched = async (
  { at, fromTurn, id, limit, until, waitSeconds }: z.infer<typeof FetchArgs>,
  caller: Pick<
    Caller<LifeServer>,
    | "can"
    | "carriesOut"
    | "isHisPhone"
    | "isMacApp"
    | "left"
    | "server"
    | "wordsBudget"
  >
) => {
  const { server } = caller;
  const messageFiles = isOwnersApp(caller)
    ? undefined
    : caller.can.messageFiles;
  if (id === "guide:personal") {
    return standingInstructionsFor({ step: "main" });
  }
  if (id === "alerts:exact") {
    return { alerts: readExactAlerts() };
  }
  const exactAlert = readExactAlertFetch(id);
  if (exactAlert !== undefined) {
    return exactAlert;
  }
  if (answersHim(caller)) {
    if (at === undefined && until === undefined) {
      const request = await readOwnerRequestFetch(id, caller);
      if (request !== undefined) {
        return request;
      }
    }
    const screen = openScreenWords(id);
    if (screen !== undefined) {
      return screen;
    }
  }
  const opened = await openById(
    id,
    fromTurn,
    limit,
    readPeopleAndOrganizationsAnnotated,
    readsOnce(
      readPublishedMeeting,
      answersHim(caller) ? readThreadVisualFromStore : undefined,
      answersHim(caller) ? readOpenQuestionFromStore : undefined
    ),
    {
      at,
      maxChars: caller.wordsBudget,
      signal: caller.left,
      spokenEvidence: server.spokenEvidence,
      until,
      waitSeconds,
      withMessageRefs: messageFiles !== undefined,
    },
    // A page names him as he is called now (`namingOwner`).
    new Map([...server.pages].map(([name, page]) => [name, namingOwner(page)]))
  );
  if (messageFiles !== undefined && typeof opened === "string") {
    const files = await messageFilesForAgent(id, {
      room:
        caller.wordsBudget === undefined
          ? undefined
          : caller.wordsBudget - opened.length,
      signal: caller.left,
      withWords: messageFiles === "words",
    });
    return [opened, ...files].join("\n");
  }
  return caller.isHisPhone === true && isPersonNow(id)
    ? await withPhoneParts(opened)
    : opened;
};

/** What `read_people_and_organizations` returns (its page): the parts on offer are only those whose add-on is on (`personalParts()`), so a client is never told of one that is not there. */
export function peopleAndOrganizationsPage() {
  const offers = offersOf(personalParts()).map(
    (o) => `, \`${o.part}\` (${o.about})`
  );
  return [
    "{{owner}}'s own current situation: `read_current_situation`. With a `name` (a name, alias or id), JSON, `now`: who they are (`ref`, `name`, `kind`, `line`, `picture`), `level` (how close), `lastExchangeAt`, `needsYou` (a running matter of theirs needs {{owner}}, or a pending request about them has no matter); `requestsForOwner` (the same requests as `read_pending_owner_requests` gives, answered with `answer_request_for_owner`: answered anywhere, gone from both); `reach` (per app, the accounts that open, last used first, with links; a `life://` one opens the chat in Life's own Messaging); `details` (birthday,",
    `home, work, family, handles: {{owner}}'s directory, then {{owner}}'s Contacts); \`communicationStyle\` (how each writes to the other: draft {{owner}}'s messages to them in it, as the thread now stands) (\`communicationStyleState.digest\`: a draft's \`styleDigest\`); \`episodes\` (what their time together was about, by month); \`situation\` (Life's reading of who they are to {{owner}} and where things stand${situationDescriptionSuffix()}: Markdown \`parts\` written to {{owner}} as "you", each with the refs it \`cites\`); an organization's \`domains\` and \`people\` (their`,
    `role, \`until\` once they left); \`open\` (their running matters as \`read_matters\` gives them, the most pressing first); \`knows\` (the parts Life holds, each with its ref for \`fetch\` and its first sentence): \`page\` (who they are to the owner, as Life's page says)${offers.join("")}, \`evidence\` (the observations linked to them, the episodes and the recorded conversations, newest first; \`before\` a day pages back), \`latest\` (their newest exchanges with {{owner}}, five a`,
    "page, JSON; `before` a day pages back), `reach` (every account they are reached on, JSON, paged: `fetch` its `next` ref; `now`'s `moreReach` opens it). Within about 6,000 characters: `more` counts what each list left out (`requestsForOwner`': `read_pending_owner_requests`; `open`'s: `read_matters` with `person`; `episodes`': the `evidence` part); `reach` keeps to a third of the room, the accounts it has no room for listed in `details` (`from` reach). A name two",
    "people go by: `candidates` (`more.candidates` counts those left out: the list with `query` gives them all) and the first's `now`; someone only heard: `heard` and their `evidence` (`nextBefore` pages back); a name no one goes by: `noOne` and who is `near` it. With no name, the list (`people`): {{owner}}'s directory's people and organizations and everyone with a page, closest first, unjudged last; with `query`, those it matches, and `others` (people {{owner}}'s Contacts",
    "name or Life inferred, near it). Old chats: `read_chat_history` (`who`).",
  ].join(" ");
}

/** The kept pictures `ids` name, as base64 JPEGs, and the ids no picture is kept for (gone since, or never kept). */
export function readPeopleAndOrganizationPictures(ids: readonly string[]) {
  const pictures: { data: string; id: string; mime: "image/jpeg" }[] = [];
  const missing: string[] = [];
  const uniqueIds = new Set(ids);
  for (const id of uniqueIds) {
    try {
      const data = readFileSync(
        join(PERSON_PICTURES, pictureFileOf(id))
      ).toString("base64");
      pictures.push({ data, id, mime: "image/jpeg" });
    } catch {
      missing.push(id);
    }
  }
  return { missing, pictures };
}
