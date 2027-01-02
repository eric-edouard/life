import { readAgentServiceStore } from "../../agent-service-reads/agent-service-read";
import { readMainSessionActivity } from "../../agent-service-reads/main-session-activity";
import { projectMainSessionForWire } from "../../agent-service-reads/main-session-status";
import { entriesHeldByMainTurn } from "../../agent-service-reads/main-turn-hold";
import { openQuestionsOf } from "../../agent-service-reads/open-questions";
import { readPromptSuggestion } from "../../agent-service-reads/prompt-suggestion-read";
import {
  deletedThreadEntriesOf,
  isGoneOf,
} from "../../agent-service-reads/thread-reads";
import { clock, DAY } from "../../core/clock";
import { readChangeStamp } from "../../core/file-stamp";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { ASK_JOIN_GAP_MS } from "../../core/quiet";
import { settings } from "../../core/settings";
import { lap } from "../../core/trace";
import { readAccessStatuses } from "../../memory/asks/access";
import {
  deletionsNow,
  readCorrections,
} from "../../memory/corrections/corrections";
import { readDraftShown } from "../../memory/lookups/find-refs";
import { isListedRequest } from "../../memory/needs-owner/owner-request-model";
import { readLaterUntil } from "../../memory/owner-requests/defer-owner-request";
import { rateOffersOf } from "../../memory/owner-requests/owner-request-after-answer";
import type { RequestForOwner } from "../../memory/owner-requests/requests-for-owner";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import {
  agentQuestionsNow,
  readSubmittedRequestById,
} from "../../memory/owner-requests/submitted-requests";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import { readEventZone } from "../../memory/time/zone-store";
import type { UsageStatusContext } from "../../wire/main-session-wire";
import { isOwnersApp } from "../connector/tool-call";
import { turnedOffSetupOf } from "../integrations/integrations";
import type { RequestVisibilityTarget } from "../messaging/hidden-in-life";
import { readHiddenSubjectsNow } from "../messaging/hidden-in-life";
import { cardForApp } from "../open-requests/card-for-app";
import {
  answerVersionOf,
  isSafePaymentCard,
  readOpenRequests,
  requestWithEventZones,
  scheduledCardProjectionOf,
  SHOWN_NAMING_WAIT_MS,
  unchangedOf,
} from "../open-requests/open-requests";
import {
  withOwnChatWords,
  withRequestChatFiles,
} from "../open-requests/owner-request-chat-files";
import { cardPushLevelsNow } from "../owner-requests/owner-request-push";
import type { ClosedCardReads } from "./life-thread-items";
import {
  closedCardOf,
  endedMoveItemsOf,
  readOwnMessagesOf,
} from "./life-thread-items";
import type { ThreadRow } from "./life-thread-spoken";
import {
  entryByPushIdOf,
  runningOf,
  threadEntriesInWindowOf,
  usageContextAt,
  wireThreadEntryOf,
} from "./life-thread-spoken";
import type { MatterLook, ThreadCaller } from "./life-thread-state";
import {
  aboutReadsOf,
  ASK_UUID,
  isThreadEntryTouchingHidden,
  itemStateOf,
  matterLooks,
  peopleLinkerOf,
  peopleNow,
  pushedLooks,
  withMatterIcons,
} from "./life-thread-state";
import type { ReplyAboutReads } from "./reply-about";
import { replyRefOnScreenOf } from "./reply-about";

export { isGoneOf } from "../../agent-service-reads/thread-reads";
export { spokenAsksOf, STALLED, threadErrorOf } from "./life-thread-spoken";
export {
  ASK_UUID,
  conversationAroundOf,
  deletionThreadReads,
  isEntryHolding,
  ITEM_STATES,
  itemStateOf,
  threadEntriesHolding,
  withMatterIcons,
} from "./life-thread-state";

// The Life thread (`read_life_conversation`): his asks to Life and its answers (the agent service's `thread_entry` rows), the agents' cards
// as they were delivered and answered (`requests-for-owner.jsonl`) and Life's own checks, merged by time, a few days a page. Never
// a second copy: each item's state is worked out when read, by `itemStateOf` alone. An entry his deletion names
// (`thread:<id>`) or whose answer cites what he deleted is hidden here, at read; the agent service blanks the named ones in place
// on its tick (`agent-service/main-session/thread-deletions.ts`), the only writer of its store.

/** How many days of the thread a page holds. */
const PAGE_DAYS = 3;

async function readPushIdConversation(
  pushId: string,
  caller: ThreadCaller,
  now: Date
) {
  // The one wait: what he deleted and the exchange are read after it, together.
  const [looks, visibility, people] = await Promise.all([
    pushedLooks(),
    readHiddenSubjectsNow(now),
    peopleNow(),
  ]);
  const withPeople = peopleLinkerOf(people, visibility);
  const gone = deletionsNow().refs;
  const matched = readAgentServiceStore(
    (db) => entryByPushIdOf(db, pushId, now),
    null
  );
  const usageCtx = usageContextAt(now);
  const found = matched.state === "ok" ? matched.value : null;
  const requests: SubmittedRequestForOwner[] = [];
  const seenRequestIds = new Set<string>();
  for (const e of found?.entries ?? []) {
    const ref = replyRefOnScreenOf(e.screen);
    if (ref !== null && !seenRequestIds.has(ref)) {
      seenRequestIds.add(ref);
      const req = readSubmittedRequestById(ref, now);
      if (req) {
        requests.push(req);
      }
    }
  }
  const aboutReads = aboutReadsOf(requests, gone, visibility);
  const entryItems = (found?.entries ?? [])
    .filter((e) => !isGoneOf(gone, e))
    .map((e) => {
      // Never expose hidden subject names or excerpts in Lock Screen notification previews while keeping the full
      // private answer readable inside the thread.
      const redacted = isThreadEntryTouchingHidden(e, visibility)
        ? {
            ...e,
            answer: "Open Life to read.",
            heardByVoice: null,
            peerDirect: null,
            refs: "[]",
            reminder: e.reminder
              ? { ...e.reminder, line: undefined, title: "Private reminder" }
              : undefined,
            screen: null,
            words: null,
          }
        : e;
      return wireThreadEntryOf(
        redacted,
        looks,
        caller,
        usageCtx,
        withPeople,
        aboutReads,
        found?.matchedEntryId
      );
    });
  const version = answerVersionOf(
    JSON.stringify({
      items: entryItems,
      matchedEntryId: found?.matchedEntryId ?? null,
    })
  );
  return {
    earlier: null,
    items: entryItems,
    matchedEntryId: found?.matchedEntryId ?? null,
    opening: undefined,
    version,
  };
}

function readThreadStorePage(
  from: string,
  to: string,
  now: Date,
  gone: ReadonlySet<string>,
  o: ThreadCaller & { before?: string; beforeId?: number }
) {
  const empty = {
    entries: [] as ThreadRow[],
    isOlder: false,
    nextEntryId: undefined as number | undefined,
    openQuestions: [] as number[],
    deleted: [] as { id: number; askKey: string | undefined }[],
  };
  const agentService = readAgentServiceStore((db) => {
    const held = entriesHeldByMainTurn(db, now);
    const page = threadEntriesInWindowOf(db, {
      from,
      to,
      now,
      beforeId: o.beforeId,
    });
    return {
      ...page,
      entries: page.entries.filter((e) => !held.has(e.id)),
      openQuestions:
        o.before === undefined
          ? [...new Set(openQuestionsOf(db, gone).map((q) => q.entry))].filter(
              (id) => !held.has(id)
            )
          : [],
      deleted:
        o.before === undefined
          ? deletedThreadEntriesOf(db, gone).map(({ id, key }) => ({
              id,
              askKey:
                isOwnersApp(o) && key !== null && ASK_UUID.test(key)
                  ? key
                  : undefined,
            }))
          : [],
    };
  }, empty);
  return agentService.state === "ok" ? agentService.value : empty;
}

function promptSuggestionFor(
  visibleEntries: readonly ThreadRow[],
  before: string | undefined
) {
  if (
    before !== undefined ||
    settings().agentService?.promptSuggestions === false
  ) {
    return undefined;
  }
  const storedSuggestion = readPromptSuggestion();
  if (storedSuggestion === null) {
    return undefined;
  }
  const latestEntry = visibleEntries.reduce<ThreadRow | undefined>(
    (best, e) => (best === undefined || e.id > best.id ? e : best),
    undefined
  );
  // Offer only when the latest undeleted thread entry is settled (not running/failed) and is the one it was made for.
  return latestEntry !== undefined &&
    latestEntry.answered_at !== null &&
    latestEntry.error === null &&
    latestEntry.progress === null &&
    latestEntry.id === storedSuggestion.entry
    ? storedSuggestion
    : undefined;
}

/** Life's own open request `c` as a thread item placed at `at`. */
const lifeRequestThreadItemOf = (
  c: RequestForOwner,
  at: string,
  laterUntil: ReturnType<typeof readLaterUntil>,
  looks: ReadonlyMap<string, MatterLook>
) => {
  const later = laterUntil(c.ref, c.deadline);
  return {
    at,
    isOpen: true,
    kind: "ask" as const,
    later: later ?? null,
    ref: c.ref,
    requestForOwner: withMatterIcons(requestWithEventZones(c), looks),
    state: itemStateOf({ isOpen: true, later, running: false }),
    timeZone: readEventZone(at),
  };
};

function buildConversationItems({
  aboutReads,
  before,
  cards,
  closed,
  closedReads,
  ended,
  caller,
  laterUntil,
  looks,
  open,
  pushLevels,
  running,
  scheduled,
  to,
  usageCtx,
  visibleEntries,
  withPeople,
}: {
  aboutReads: ReplyAboutReads;
  before: string | undefined;
  cards: readonly SubmittedRequestForOwner[];
  closed: readonly SubmittedRequestForOwner[];
  closedReads: ClosedCardReads | null;
  ended: ReturnType<typeof endedMoveItemsOf>;
  caller: ThreadCaller;
  laterUntil: ReturnType<typeof readLaterUntil>;
  looks: ReadonlyMap<string, MatterLook>;
  open: ReadonlyMap<string, RequestForOwner>;
  pushLevels: Awaited<ReturnType<typeof cardPushLevelsNow>>;
  running: ReadonlySet<string>;
  scheduled: ReadonlyMap<
    string,
    Awaited<ReturnType<typeof scheduledCardProjectionOf>>
  >;
  to: string;
  usageCtx: UsageStatusContext;
  visibleEntries: readonly ThreadRow[];
  withPeople: (answer: string) => string;
}) {
  const askItemOf = <D>(d: SubmittedRequestForOwner, requestForOwner: D) => {
    const isScheduled = d.state === "scheduled" && scheduled.has(d.id);
    const isOpen = open.has(d.id) || isScheduled;
    const later = isScheduled ? undefined : laterUntil(d.id, d.deadline);
    const pushLevel = open.has(d.id) ? pushLevels.get(d.id) : undefined;
    return {
      at: d.at,
      isOpen,
      kind: "ask" as const,
      later: later ?? null,
      ...(pushLevel === undefined ? {} : { pushLevel }),
      ref: d.id,
      requestForOwner,
      state: itemStateOf({
        isOpen,
        later,
        matterStatus:
          d.matter !== undefined && d.matter !== ""
            ? looks.get(d.matter)?.status
            : undefined,
        requestForOwner: d,
        running: running.has(d.id),
      }),
      timeZone: readEventZone(d.at),
    };
  };
  return [
    ...visibleEntries.map((e) =>
      wireThreadEntryOf(e, looks, caller, usageCtx, withPeople, aboutReads)
    ),
    ...cards.flatMap((d) => {
      const ownerRequest = open.get(d.id);
      const request = ownerRequest
        ? cardForApp(caller)(requestWithEventZones(ownerRequest))
        : scheduled.get(d.id);
      return request ? [askItemOf(d, withMatterIcons(request, looks))] : [];
    }),
    ...(closedReads
      ? closed.map((d) => askItemOf(d, closedCardOf(d, closedReads)))
      : []),
    // Life's own requests for the owner, never asked at an instant, and the steps of his he ended: on the first page, as
    // now. The phones draw none of his steps, "looks done" checks or broken setup as chat rows; every link, block and page that names one reads it here.
    ...(before !== undefined && before !== ""
      ? []
      : [...open.values()]
          .filter((c) => c.group !== "agent question")
          .map((c) =>
            lifeRequestThreadItemOf(
              cardForApp(caller)(c),
              c.at ?? to,
              laterUntil,
              looks
            )
          )),
    ...ended,
  ].toSorted((a, b) => a.at.localeCompare(b.at));
}

/** How loud his phone may notify each open card (`cardPushLevelsNow`). Unread, none may: his thread still shows. */
const readPushLevels = (
  open: readonly RequestForOwner[],
  now: Date
): ReturnType<typeof cardPushLevelsNow> =>
  cardPushLevelsNow(open, now).catch((e: unknown) => {
    log("run.error", { ...errorOf(e), step: "thread.push-levels" });
    return new Map();
  });

/**
 * What a page waits for: the open requests, the matters' looks, who people are and, with `isLeveled`, how loud each open
 * card may notify. Read again when a correction of his
 * (a deletion) or a line on a card (an answer, an Undo, one released) landed meanwhile: the cards are read after the
 * waits, so the open ones must be as new as they are.
 */
async function readAwaitedParts(now: Date, isLeveled: boolean) {
  for (;;) {
    const stamp = readChangeStamp([CORRECTIONS, OWNER_REQUESTS]);
    // An ending check shows on its matter's page, never in the thread or its count (`isListedRequest`).
    const allOpen = await readOpenRequests({
      coldNamingWaitMs: SHOWN_NAMING_WAIT_MS,
    });
    const looks = await matterLooks();
    lap("matter_looks", looks.size);
    const people = await peopleNow();
    lap("people");
    const pushLevels = isLeveled
      ? await readPushLevels(allOpen, now)
      : new Map<string, never>();
    lap("push_levels", pushLevels.size);
    if (readChangeStamp([CORRECTIONS, OWNER_REQUESTS]) === stamp) {
      return { allOpen, looks, people, pushLevels };
    }
  }
}

/**
 * `read_life_conversation`: the thread's page of `PAGE_DAYS` days ending at `before` (none: now), oldest first: his entries (but
 * one whose answer cites what he deleted) and the cards delivered in it, each with its state (`itemStateOf`); the
 * first page also holds Life's own open checks, as now (`c.at` when one has it), the steps of his he ended that he
 * can still undo, and `openQuestions`, the entries whose question still waits (`openQuestionsOf`). For his phone each open
 * card whose loudness is decided carries it (`pushLevel`, `none` for quiet); one without it is not decided in this read.
 * `earlier`: pass it as `before` for the page before, null when there is none. With `ifNot` its version, only `unchangedOf` it.
 */
export async function readLifeConversation(
  o: ThreadCaller & {
    beforeId?: number;
    before?: string;
    ifNot?: string;
    includeHidden?: boolean;
    /** Read to be given to a voice provider: what touches a subject he hid stays out, his own asks too. */
    isForProvider?: boolean;
    pushId?: string;
  } = {}
) {
  const now = clock();
  if (o.pushId !== undefined && o.pushId !== "") {
    return await readPushIdConversation(o.pushId, o, now);
  }
  const to = o.before ?? now.toISOString();
  const from = new Date(Date.parse(to) - PAGE_DAYS * DAY).toISOString();
  // The page's one wait. Everything it draws is read after it, in one go: a pause lets his deletion or answer land.
  // Open cards are on the first page alone.
  const awaited = await readAwaitedParts(
    now,
    o.isHisPhone === true && o.before === undefined
  );
  const { looks, people, pushLevels } = awaited;
  const hiddenNow = await readHiddenSubjectsNow(now);
  const visibility = o.includeHidden === true ? undefined : hiddenNow;
  const hiddenStamp =
    o.includeHidden === true ? "include-hidden" : (visibility?.stamp ?? "");
  const isHiddenCard = (c: RequestVisibilityTarget): boolean =>
    visibility !== undefined && visibility.isRequestHidden(c);
  const gone = deletionsNow().refs;
  const { entries, isOlder, nextEntryId, openQuestions, deleted } =
    readThreadStorePage(from, to, now, gone, o);
  const all = agentQuestionsNow(now);
  const offers = rateOffersOf(all);
  lap("thread", entries.length);
  // A card he answered since the open requests were read is closed, with its answer.
  const settled = new Set(
    all.filter((d) => d.state !== "open").map((d) => d.id)
  );
  const allOpen = awaited.allOpen.filter(
    (c) => isSafePaymentCard(c) && !settled.has(c.ref) && !isHiddenCard(c)
  );
  const open = new Map(allOpen.filter(isListedRequest).map((c) => [c.ref, c]));
  // Every card still open belongs to the first page, however old: what waits on him is never a page away.
  // Filter unsafe open payment cards before splitting `open` vs `closed` so withheld cards never reappear via `closedCardOf`.
  // One visibility rule (`DRAFT_READERS.lifeThread`): his history shows, a card he put off stays as `later`; a card
  // waiting its turn or deleted (its step's too) never shows, open or closed.
  const isShown = readDraftShown("lifeThread", now);
  const cards = all.filter(
    (d) =>
      (open.has(d.id) || d.state === "scheduled"
        ? o.before === undefined || o.before === ""
        : d.at >= from) &&
      d.at < to &&
      isShown(d) &&
      !isHiddenCard({
        draft: d.draft,
        matter:
          d.matter !== undefined && d.matter !== "" ? { id: d.matter } : null,
        subject: d.subject,
      })
  );
  const runningRead = readAgentServiceStore(
    (db) =>
      runningOf(
        db,
        cards.map((d) => d.id)
      ),
    new Set<string>()
  );
  const running =
    runningRead.state === "ok" ? runningRead.value : new Set<string>();
  lap("cards", cards.length);
  const scheduledList = cards.filter(
    (d) => !open.has(d.id) && d.state === "scheduled"
  );
  const scheduledAccess =
    scheduledList.length > 0 ? readAccessStatuses() : undefined;
  const scheduled = new Map(
    await Promise.all(
      scheduledList.map(
        async (d) =>
          [
            d.id,
            await scheduledCardProjectionOf(d, people, scheduledAccess),
          ] as const
      )
    )
  );
  const closed = cards.filter((d) => !open.has(d.id) && !scheduled.has(d.id));
  const closedReads =
    closed.length > 0
      ? {
          access: readAccessStatuses(),
          offers,
          ownMessages: isOwnersApp(o)
            ? readOwnMessagesOf(closed, { gone, now })
            : new Map(),
          people,
        }
      : null;
  const laterUntil = readLaterUntil(now);
  // Keep direct questions from the owner (`words` present) visible privately without unhiding; suppress unsolicited
  // notices/recaps (`words` absent) that cite hidden subjects.
  const visibleEntries = entries.filter(
    (e) =>
      !isGoneOf(gone, e) &&
      ((o.isForProvider !== true && e.words !== null && e.words !== "") ||
        !isThreadEntryTouchingHidden(e, visibility))
  );
  const promptSuggestion = promptSuggestionFor(visibleEntries, o.before);
  const setupTurnedOff = o.before === undefined ? turnedOffSetupOf() : [];
  const mainSession =
    o.before === undefined
      ? (() => {
          const { isRunning, sessionId } = readMainSessionActivity();
          return projectMainSessionForWire({
            isTurnRunning: isRunning,
            now,
            sessionId,
          });
        })()
      : undefined;
  const items = buildConversationItems({
    aboutReads: aboutReadsOf(all, gone, visibility),
    before: o.before,
    cards,
    closed,
    closedReads,
    ended:
      o.before !== undefined && o.before !== ""
        ? []
        : endedMoveItemsOf(readCorrections(), now, gone),
    caller: o,
    laterUntil,
    looks,
    open,
    pushLevels,
    running,
    scheduled,
    to,
    usageCtx: usageContextAt(now),
    visibleEntries,
    // Showing what he hid for a while never links a person he hid.
    withPeople: peopleLinkerOf(people, hiddenNow),
  }).map((item) =>
    // Before the version, so an app that holds the page with words missing reads it again.
    item.kind === "ask"
      ? {
          ...item,
          requestForOwner: withOwnChatWords(o)(item.requestForOwner),
        }
      : item
  );
  // An undated request is placed at `to`, the instant of the read: in the version, no two reads would ever match.
  const version = answerVersionOf(
    JSON.stringify(
      {
        hiddenStamp,
        items,
        deleted,
        mainSession,
        openQuestions,
        promptSuggestion,
        setupTurnedOff,
      },
      (key, value: unknown) => (key === "at" && value === to ? null : value)
    )
  );
  lap("page", items.length);
  if (o.ifNot === version) {
    return unchangedOf(version);
  }
  const withFiles = (item: (typeof items)[number]) =>
    item.kind === "ask"
      ? {
          ...item,
          requestForOwner: withRequestChatFiles(item.requestForOwner),
        }
      : item;
  const isOlderCard = all.some((d) => d.at < from);
  const shownItems = items.map(withFiles);
  lap("files");
  return {
    deleted: deleted.length ? deleted : undefined,
    earlier: isOlder || isOlderCard ? from : null,
    ...(nextEntryId === undefined
      ? {}
      : { nextEntries: { beforeId: nextEntryId, before: to } }),
    items: shownItems,
    // The first page's alone, for every page his phone holds: the entries whose question he can still tap.
    ...(o.before === undefined ? { openQuestions, setupTurnedOff } : {}),
    ...(mainSession !== undefined ? { mainSession } : {}),
    ...(promptSuggestion ? { promptSuggestion } : {}),
    askJoinGapMs: ASK_JOIN_GAP_MS,
    version,
  };
}
