import type { Database } from "bun:sqlite";

import { readAgentServiceStore } from "../../agent-service-reads/agent-service-read";
import { estimateOf } from "../../agent-service-reads/agent-service-turn-reads";
import { shownAskFilesOf } from "../../agent-service-reads/ask-files";
import { readPromptSuggestion } from "../../agent-service-reads/prompt-suggestion-read";
import type { ThreadEntryRow } from "../../agent-service-reads/thread-reads";
import {
  deletedThreadEntriesOf,
  handedActivityOf,
  handedWorkOfEntry,
  hasPendingEventMatching,
  hasThreadEntryBefore,
  isEntryUnderWay,
  quietLineOf,
  quietLineRefOf,
  quietLinesOf,
  recentThreadEntryIds,
  SPOKEN_KEY,
  THREAD_PAGE,
  threadEntriesAskedIn,
  threadEntriesUpTo,
  threadEntryOf,
  threadEntryProgressOf,
  threadEntryWithRepliesOf,
  undeletedThreadEntriesOf,
} from "../../agent-service-reads/thread-reads";
import { clock, DAY } from "../../core/clock";
import { pushIdOf } from "../../core/push-id";
import { settings } from "../../core/settings";
import { requestAnswerEventMatchOf } from "../../events/events";
import type { AccessStatuses } from "../../memory/asks/access";
import { readAccessStatuses } from "../../memory/asks/access";
import {
  deletionsNow,
  readCorrections,
} from "../../memory/corrections/corrections";
import type {
  DeletionCopy,
  DeletionThreadReads,
} from "../../memory/corrections/delete-from-memory";
import {
  ICON_PICKS,
  iconNow,
  readIconPicks,
} from "../../memory/ledger/icon-picks";
import { readLedgerAsksByIds } from "../../memory/ledger/ledger-store";
import { isMoveEndBack } from "../../memory/matters/matter-controls";
import type { MatterView } from "../../memory/matters/matters";
import {
  matterBookStampOf,
  readMatterBook,
} from "../../memory/matters/matters";
import type { MoveEnded } from "../../memory/matters/move-ended";
import { shownMoveEndsOf } from "../../memory/matters/move-ended";
import { readLaterUntil } from "../../memory/owner-requests/defer-owner-request";
import { rateOffersOf } from "../../memory/owner-requests/owner-request-after-answer";
import type { RequestForOwner } from "../../memory/owner-requests/requests-for-owner";
import { LIFE_OWNER_REQUESTS } from "../../memory/owner-requests/requests-for-owner";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import { shownOutcomeOf } from "../../memory/owner-requests/submitted-request-events";
import { actOutcomeOf } from "../../memory/owner-requests/submitted-request-state";
import { agentQuestionCheckOf } from "../../memory/owner-requests/submitted-request-summary";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { withNetworkIdentity } from "../../memory/people/network-identity";
import { readPeopleStamp } from "../../memory/people/people-stamp";
import { readPeople } from "../../memory/people/read-people";
import { readDraftShown } from "../../memory/reads/draft-shown";
import type { OpeningPart } from "../../memory/reads/opening-part";
import {
  isInboxRequestForOwner,
  openingPartOf,
} from "../../memory/reads/opening-part";
import { withoutUnsafePaymentDetails } from "../../memory/reads/payment-evidence";
import { shownCardOf, threadEntryRefOf } from "../../memory/refs/refs";
import { dayNow, readEventZone } from "../../memory/time/zone-store";
import type { Correction } from "../../records/correction";
import { answerIconOf } from "../../wire/answer-icon";
import { isInterrupted, receiptOfStored } from "../../wire/main-session-wire";
import { undoOf } from "./answer-undo";
import { GAP_MS } from "./asks";
import {
  answerVersionOf,
  isSafePaymentCard,
  readOpenRequests,
  requestWithEventZones,
  SHOWN_NAMING_WAIT_MS,
  unchangedOf,
} from "./inbox";
import { withRequestChatFiles } from "./owner-request-chat-files";

// The Life thread (`read_life_conversation`): his asks to Life and its answers (the agent service's `thread_entry` rows), the agents' cards
// as they were delivered and answered (`requests-for-owner.jsonl`) and Life's own checks, merged by time, a few days a page. Never
// a second copy: each item's state is worked out when read, by `itemStateOf` alone. An entry his deletion names
// (`thread:<id>`) or whose answer cites what he deleted is hidden here, at read; the agent service blanks the named ones in place
// on its tick (`agent-service/main-session/thread-deletions.ts`), the only writer of its store.

/** How many days of the thread a page holds. */
const PAGE_DAYS = 3;
const ASK_UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/iu;

/** A thread item's state, the only place that names one. The phone alone adds `queued` (answered while offline). */
export const ITEM_STATES = [
  "later",
  "needs_you",
  "outdated",
  "settled",
  "under_way",
  "waiting_on_someone",
] as const;
export type ItemState = (typeof ITEM_STATES)[number];

/**
 * Where a thread item stands: an open check needs him, unless his Later holds it (`later`, its until); a card he
 * answered is under way while its asker's turn runs on it (`running`; handed work too), waiting on someone when its
 * matter is (`matterStatus`), else settled; a withdrawn or lapsed card is outdated. Pure.
 */
export function itemStateOf(x: {
  isOpen: boolean;
  later?: string;
  matterStatus?: MatterView["status"];
  requestForOwner?: Pick<SubmittedRequestForOwner, "state">;
  running: boolean;
}): ItemState {
  if (x.isOpen) {
    return x.later ? "later" : "needs_you";
  }
  if (
    x.requestForOwner?.state === "withdrawn" ||
    x.requestForOwner?.state === "lapsed"
  ) {
    return "outdated";
  }
  if (x.running) {
    return "under_way";
  }
  return x.matterStatus === "waiting_on_someone"
    ? "waiting_on_someone"
    : "settled";
}

type ThreadRow = NonNullable<
  ReturnType<typeof entryByPushIdOf>
>["entries"][number];
type HandedWire = ThreadRow["handed"][number] & { matterStatus?: string };

function enrichHanded(
  handed: readonly HandedWire[],
  looks: ReadonlyMap<string, { status?: string }>
): HandedWire[] {
  const out: HandedWire[] = [];
  for (const h of handed) {
    const matterStatus = h.matter ? looks.get(h.matter)?.status : undefined;
    out.push(matterStatus ? { ...h, matterStatus } : h);
  }
  return out;
}

function wireThreadEntryOf(
  e: ThreadRow,
  looks: ReadonlyMap<string, { status?: string }>,
  isHisPhone: boolean | undefined,
  matchedEntryId?: number
) {
  return {
    answer: e.answer,
    answeredAt: e.answered_at,
    askKey:
      isHisPhone === true &&
      e.askKey !== null &&
      (ASK_UUID.test(e.askKey) ||
        (matchedEntryId === e.id && SPOKEN_KEY.test(e.askKey)))
        ? e.askKey
        : undefined,
    at: e.asked_at,
    canContinue: isInterrupted(e.error) || undefined,
    error: e.error,
    files: e.files,
    follows: e.follows,
    handed: enrichHanded(e.handed, looks),
    id: e.id,
    kind: "entry" as const,
    memoryReceipt: receiptOfStored(e.acts),
    progress: e.progress ?? undefined,
    replyEntry: isHisPhone === true ? (e.replyEntry ?? undefined) : undefined,
    reactions: JSON.parse(e.reactions) as unknown[],
    refs: JSON.parse(e.refs) as string[],
    timeZone: readEventZone(e.asked_at),
    wakeStart: e.wakeStart,
    words: e.words,
  };
}

/** How long an ask with neither answer nor error nor a turn at work on it (`isEntryUnderWay`) is taken to be on its way: past it, it ended unanswered (`STALLED`). */
const UNDER_WAY_FOR = 10 * 60_000;
/** The error an ask past `UNDER_WAY_FOR` with no answer reads with. */
export const STALLED = "Life did not answer.";

/**
 * Each spoken entry's matched on-device wake start (`wakeStart` on its ask, `hear-wake-words.ts`): the key his phone
 * ends that wake's "Listening…" by, so an older entry landing after a newer wake never clears it.
 */
function wakeStartsOf(rows: readonly ThreadEntryRow[]) {
  const keys = rows.flatMap((e) =>
    e.askKey !== null && SPOKEN_KEY.test(e.askKey) ? [e.askKey] : []
  );
  const starts = new Map<string, string>();
  // Newest line first: an ask's own line wins over any later reading of it.
  for (const a of keys.length > 0 ? readLedgerAsksByIds(keys) : []) {
    const start = a.after.wakeStart;
    if (typeof start === "string" && !starts.has(a.id)) {
      starts.set(a.id, start);
    }
  }
  return starts;
}

/** Shapes raw thread_entry rows with files, handed work, and grounded in-flight progress. */
function shapeEntries(db: Database, rows: ThreadEntryRow[], now: Date) {
  const wakeStarts = wakeStartsOf(rows);
  return rows.map((e) => {
    const error =
      e.error ??
      (e.answer === null &&
      now.getTime() - Date.parse(e.asked_at) > UNDER_WAY_FOR &&
      !isEntryUnderWay(db, e.id)
        ? STALLED
        : null);
    const progress =
      e.answer === null && error === null
        ? threadEntryProgressOf(db, e.id)
        : null;
    return {
      ...e,
      error,
      wakeStart: e.askKey === null ? undefined : wakeStarts.get(e.askKey),
      files: shownAskFilesOf(db, e.id),
      handed: handedWorkOfEntry(db, e.id).map((h) => {
        const activity = handedActivityOf(
          db,
          e.id,
          h.assignment_id,
          h.handed_at
        );
        const running = activity === "running";
        const q = running ? quietLineOf(db, h.assignment_id) : undefined;
        const line = q && q.at >= h.handed_at ? q : undefined;
        const etaMs = line?.eta
          ? Date.parse(line.eta) - Date.parse(h.handed_at)
          : Number.NaN;
        return {
          doing: line?.doing ?? null,
          estimateMs:
            Number.isFinite(etaMs) && etaMs >= 0
              ? etaMs
              : estimateOf(db, h.kind),
          kind: h.kind,
          matter: h.matter,
          running,
          ...(activity !== "running" && activity !== "assigned"
            ? { activity }
            : {}),
          since: h.handed_at,
        };
      }),
      progress,
    };
  });
}

/** Finds the exact thread entry matching an opaque thread notification `pushId` (`thread:<id>`), including its shared `replyEntry` when steered. */
function entryByPushIdOf(db: Database, pushId: string, now: Date) {
  const id = recentThreadEntryIds(db).find(
    (entryId) => pushIdOf(`thread:${entryId}`) === pushId
  );
  if (id === undefined) {
    return null;
  }
  const rows = threadEntryWithRepliesOf(db, id);
  const matched = rows.find((r) => r.id === id);
  const replyEntry = matched?.replyEntry ?? null;
  const shared =
    replyEntry === null ? [] : threadEntryWithRepliesOf(db, replyEntry);
  const combined = [
    ...new Map([...shared, ...rows].map((r) => [r.id, r])).values(),
  ];
  return { entries: shapeEntries(db, combined, now), matchedEntryId: id };
}

/** The entries asked in [`from`, `to`) with their handed work (its kind, since when, whether it runs, its quiet line, its estimate and its assignment's matter), and whether any is older. */
function entriesOf(
  db: Database,
  {
    from,
    to,
    now,
    beforeId,
  }: {
    from: string;
    to: string;
    now: Date;
    beforeId?: number;
  }
) {
  const rows = threadEntriesAskedIn(db, from, to, { beforeId });
  const isOlder = hasThreadEntryBefore(db, from);
  return {
    entries: shapeEntries(db, rows, now),
    isOlder,
    nextEntryId: rows.length === THREAD_PAGE ? rows[0]?.id : undefined,
  };
}

/** The cards whose `requestForOwner.answered` an asker's turn has not ended on yet. */
const runningOf = (db: Database, ids: readonly string[]) =>
  new Set(
    ids.filter((id) => {
      const { base, glob } = requestAnswerEventMatchOf(id);
      return hasPendingEventMatching(db, base, glob);
    })
  );

interface MatterLook {
  /** Its icon's key (`iconNow`: his pick, else Life's), the ask row's face when no one is behind the card. */
  icon?: string;
  status: MatterView["status"];
}

/** Each matter's status and its icon's key (`iconNow`). */
async function readMatterLooks() {
  const b = await readMatterBook(await readPeople(), dayNow());
  const picks = readIconPicks();
  return new Map<string, MatterLook>(
    b.map((m) => [m.id, { icon: iconNow(m, picks)?.key, status: m.status }])
  );
}

/** `read`'s answer, read again only when `keyOf()` moves; a read that fails is read again next time. */
function readOnChange<T>(keyOf: () => string, read: () => Promise<T>) {
  let last: { key: string; value: Promise<T> } | undefined;
  return () => {
    const key = keyOf();
    if (last?.key !== key) {
      const entry = { key, value: read() };
      last = entry;
      entry.value.catch(() => {
        if (last === entry) {
          last = undefined;
        }
      });
      return entry.value;
    }
    return last.value;
  };
}

/** Each matter's status and icon, read again only when what the book reads changed, his day did or an icon pick landed. */
const matterLooks = readOnChange(
  () => JSON.stringify([matterBookStampOf([ICON_PICKS]), dayNow()]),
  readMatterLooks
);

/** Who people are, read again only when what `readPeople` reads moved (the people stamp): a poll reads stats, not truth/. */
const peopleNow = readOnChange(readPeopleStamp, () => readPeople());

/** An open check with its matters' icons (`MatterLook`), for the row's face. Pure. */
export const withMatterIcons = <
  C extends {
    matter: { id: string } | null;
    onMatters: readonly { id: string }[];
  },
>(
  c: C,
  looks: ReadonlyMap<string, MatterLook>
) => {
  const iconOf = <M extends { id: string }>(m: M) => {
    const icon = looks.get(m.id)?.icon;
    return icon ? { ...m, icon } : m;
  };
  return {
    ...c,
    matter: c.matter && iconOf(c.matter),
    onMatters: c.onMatters.map(iconOf),
  };
};

/** When his answer's send ended with the draft sent; null when it sent nothing. */
const sentAtOf = (d: SubmittedRequestForOwner) =>
  actOutcomeOf(d, "send")?.kind === "sent" ? { at: d.send?.at } : null;

/** What every closed card of one thread read is drawn with, read once. */
interface ClosedCardReads {
  access: AccessStatuses;
  offers: ReturnType<typeof rateOffersOf>;
  people: Awaited<ReturnType<typeof readPeople>>;
}

/** A card he no longer needs to answer, as the thread shows it: the card as he was asked it (`agentQuestionCheckOf`, its chat's head and who it goes to), then his answer and what came of it, and his Undo while there is one. */
const closedCardOf = (
  d: SubmittedRequestForOwner,
  { access, offers, people }: ClosedCardReads
) => {
  const safe = withoutUnsafePaymentDetails(d);
  const card = withNetworkIdentity(
    requestWithEventZones({
      ...agentQuestionCheckOf(safe, access, settings().payments?.payWith),
      confirm: [],
    }),
    new Map(),
    people
  );
  return {
    ...shownCardOf(card),
    /** What his answer's `adds` option made, as the answer's proof says them (`ownerRequestResult`); only of the answer that stands: one a `not sent:` or his Undo voided made nothing shown. */
    added: (d.answer && shownOutcomeOf(d.added, "eventId")) ?? null,
    answer: d.answer
      ? {
          at: d.answer.at,
          note: d.answer.note ?? null,
          options: d.answer.options,
        }
      : null,
    /** "How am I doing?" on it (`rateOffersOf`): his mark so far, null when none; null when not asked. */
    rate: offers.has(d.id) ? { mark: offers.get(d.id)?.mark ?? null } : null,
    sent: sentAtOf(d),
    undo: undoOf(d),
    withdrawn: closedWhyOf(d),
  };
};

/** Why a card closed without his answer, and the card that took its place when one did: withdrawn, or past its deadline with a newer card in its place (`supersededBy`). */
const closedWhyOf = (d: SubmittedRequestForOwner) => {
  if (d.withdrawn) {
    return { replacedBy: d.withdrawn.replacedBy ?? null, why: d.withdrawn.why };
  }
  return d.supersededBy
    ? { replacedBy: d.supersededBy, why: "Replaced by a newer card" }
    : null;
};

/**
 * `read_life_conversation`: the thread's page of `PAGE_DAYS` days ending at `before` (none: now), oldest first: his entries (but
 * one whose answer cites what he deleted) and the cards delivered in it, each with its state (`itemStateOf`); the
 * first page also holds Life's own open checks, as now (`c.at` when one has it), never a your move card
 * (his pick of 4 Dec 2026: on his opening screen and its matter's page only) or a request. `earlier`: pass it as
 * `before` for the page before, null when there is none. The first page also holds `opening`, what his phone's opening
 * screen shows (`openingOf`). With `ifNot` its version, only `unchangedOf` it.
 */
export async function readLifeConversation(
  o: {
    beforeId?: number;
    before?: string;
    ifNot?: string;
    isHisPhone?: boolean;
    pushId?: string;
  } = {}
) {
  const now = clock();
  const gone = deletionsNow().refs;
  if (o.pushId) {
    const matched = readAgentServiceStore(
      (db) => entryByPushIdOf(db, o.pushId ?? "", now),
      null
    );
    const looks = await matterLooks();
    const found = matched.state === "ok" ? matched.value : null;
    const entryItems = (found?.entries ?? [])
      .filter((e) => !isGoneOf(gone, e))
      .map((e) =>
        wireThreadEntryOf(e, looks, o.isHisPhone, found?.matchedEntryId)
      );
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
  const to = o.before ?? now.toISOString();
  const from = new Date(Date.parse(to) - PAGE_DAYS * DAY).toISOString();
  const empty = {
    entries: [],
    isOlder: false,
    nextEntryId: undefined,
    deleted: [],
  };
  const agentService = readAgentServiceStore(
    (db) => ({
      ...entriesOf(db, { from, to, now, beforeId: o.beforeId }),
      deleted:
        o.before === undefined
          ? deletedThreadEntriesOf(db, gone).map(({ id, key }) => ({
              id,
              askKey:
                o.isHisPhone === true && key !== null && ASK_UUID.test(key)
                  ? key
                  : undefined,
            }))
          : [],
    }),
    empty
  );
  const { entries, isOlder, nextEntryId, deleted } =
    agentService.state === "ok" ? agentService.value : empty;
  const all = agentQuestionsNow(now);
  const offers = rateOffersOf(all);
  // An ending check shows on its matter's page, never in the thread or its count (`isInboxRequestForOwner`).
  const allOpen = (
    await readOpenRequests({ coldNamingWaitMs: SHOWN_NAMING_WAIT_MS })
  ).filter(isSafePaymentCard);
  const open = new Map(
    allOpen.filter(isInboxRequestForOwner).map((c) => [c.ref, c])
  );
  // Every card still open belongs to the first page, however old: what waits on him is never a page away.
  // Filter unsafe open payment cards before splitting `open` vs `closed` so withheld cards never reappear via `closedCardOf`.
  // One visibility rule (`DRAFT_READERS.lifeThread`): his history shows, a card he put off stays as `later`; a card
  // waiting its turn or deleted (its step's too) never shows, open or closed.
  const isShown = readDraftShown("lifeThread", now);
  const cards = all.filter(
    (d) =>
      (open.has(d.id) ? !o.before : d.at >= from) && d.at < to && isShown(d)
  );
  const running = readAgentServiceStore(
    (db) =>
      runningOf(
        db,
        cards.map((d) => d.id)
      ),
    new Set<string>()
  );
  const looks = await matterLooks();
  const closed = cards.filter((d) => !open.has(d.id));
  // People and Mac access draw only a closed card: a page without one reads neither.
  const closedReads =
    closed.length > 0
      ? { access: readAccessStatuses(), offers, people: await peopleNow() }
      : null;
  const laterUntil = readLaterUntil(now);
  const askItemOf = <D>(d: SubmittedRequestForOwner, requestForOwner: D) => {
    const isOpen = open.has(d.id);
    const later = laterUntil(d.id, d.deadline);
    return {
      at: d.at,
      isOpen,
      kind: "ask" as const,
      later: later ?? null,
      ref: d.id,
      requestForOwner,
      state: itemStateOf({
        isOpen,
        later,
        matterStatus: d.matter ? looks.get(d.matter)?.status : undefined,
        requestForOwner: d,
        running: running.state === "ok" && running.value.has(d.id),
      }),
      timeZone: readEventZone(d.at),
    };
  };
  const visibleEntries = entries.filter((e) => !isGoneOf(gone, e));
  const latestEntry = visibleEntries.reduce<ThreadRow | undefined>(
    (best, e) => (best === undefined || e.id > best.id ? e : best),
    undefined
  );
  const storedSuggestion =
    o.before !== undefined ||
    settings().agentService?.promptSuggestions === false
      ? null
      : readPromptSuggestion();
  // Offer only when the latest undeleted thread entry is settled (not running/failed) and shares this reply entry.
  const promptSuggestion =
    storedSuggestion !== null &&
    latestEntry !== undefined &&
    latestEntry.answered_at !== null &&
    latestEntry.error === null &&
    latestEntry.progress === null &&
    (latestEntry.replyEntry ?? latestEntry.id) === storedSuggestion.entry
      ? storedSuggestion
      : undefined;
  const items = [
    ...visibleEntries.map((e) => wireThreadEntryOf(e, looks, o.isHisPhone)),
    ...cards.flatMap((d) => {
      const ownerRequest = open.get(d.id);
      return ownerRequest
        ? [
            askItemOf(
              d,
              withMatterIcons(requestWithEventZones(ownerRequest), looks)
            ),
          ]
        : [];
    }),
    ...(closedReads
      ? closed.map((d) => askItemOf(d, closedCardOf(d, closedReads)))
      : []),
    // Life's own requests for the owner, never asked at an instant: on the first page, as now (the phone places none by its `at`).
    // His your move cards are on his opening screen only (his pick, 4 Dec 2026).
    ...(o.before
      ? []
      : [...open.values()]
          .filter(isLifeThreadRequest)
          .map((c) =>
            lifeRequestThreadItemOf(c, c.at ?? to, laterUntil, looks)
          )),
  ].toSorted((a, b) => a.at.localeCompare(b.at));
  const opening = o.before
    ? undefined
    : openingOf(
        allOpen,
        new Set(items.flatMap((i) => (i.kind === "ask" ? [i.ref] : []))),
        (c) => !laterUntil(c.ref, c.deadline),
        (c) => lifeRequestThreadItemOf(c, c.at ?? to, laterUntil, looks),
        endedMoveItemsOf(readCorrections(), now, gone)
      );
  const version = answerVersionOf(
    JSON.stringify({ items, opening, deleted, promptSuggestion })
  );
  if (o.ifNot === version) {
    return unchangedOf(version);
  }
  type Item =
    | (typeof items)[number]
    | NonNullable<typeof opening>["asks"][number];
  const withFiles = (item: Item) =>
    item.kind === "ask"
      ? {
          ...item,
          requestForOwner: withRequestChatFiles(item.requestForOwner),
        }
      : item;
  const isOlderCard = all.some((d) => d.at < from);
  return {
    deleted: deleted.length ? deleted : undefined,
    earlier: isOlder || isOlderCard ? from : null,
    ...(nextEntryId === undefined
      ? {}
      : { nextEntries: { beforeId: nextEntryId, before: to } }),
    items: items.map(withFiles),
    opening: opening && { ...opening, asks: opening.asks.map(withFiles) },
    ...(promptSuggestion ? { promptSuggestion } : {}),
    askJoinGapMs: GAP_MS,
    version,
  };
}

/** His your move cards he ended, settled on his opening screen while their Undo shows (`shownMoveEndsOf`). */
function endedMoveItemsOf(
  corrections: readonly Correction[],
  now: Date,
  gone: ReadonlySet<string>
) {
  // ponytail: any deletion from when its words were read hides its stored words (`said`, `context`); match its refs if that hides too much.
  const lastDeleted = Date.parse(
    corrections.findLast((c) => c.kind === "deleted")?.at ?? ""
  );
  return shownMoveEndsOf(corrections, now, isMoveEndBack, gone).map((e) =>
    endedMoveItemOf(
      lastDeleted >= Date.parse(e.wordsReadAt ?? e.at)
        ? { ...e, context: null, said: null }
        : e
    )
  );
}

/** His your move card he ended (`move-ended`), settled: its title, context and the line that raised it as he saw them. */
const endedMoveItemOf = (e: MoveEnded) => ({
  at: e.at,
  isOpen: false,
  kind: "ask" as const,
  later: null,
  ref: e.ref,
  requestForOwner: {
    answer: {
      at: e.at,
      note: e.note ?? null,
      options: [e.dropped ? "drop" : "done"],
    },
    ask: null,
    context: e.context ?? null,
    options: LIFE_OWNER_REQUESTS["your move"].options
      .filter((o) => "ends" in o)
      .map((o) => ({ icon: answerIconOf(o), id: o.id, label: o.label })),
    question: e.title,
    rate: null,
    said: e.said ?? null,
    sent: null,
    title: e.title,
    undo: { line: null },
    withdrawn: null,
  },
  state: "settled" as const,
  timeZone: readEventZone(e.at),
});

/** Life's own request that shows in his thread: every one but an agent's request (its card is placed by its delivery) and his your move card. */
const isLifeThreadRequest = (c: RequestForOwner) =>
  c.group !== "agent question" && c.group !== "your move";

/** Life's own open request `c` as a thread item placed at `at`. */
const lifeRequestThreadItemOf = (
  c: RequestForOwner,
  at: string,
  laterUntil: ReturnType<typeof readLaterUntil>,
  looks: Awaited<ReturnType<typeof matterLooks>>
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

/** His opening screen's parts, in the order Life says them, each with its line (his words of 4 Dec 2026; the last, 6 Dec 2026). */
const OPENING_PARTS: readonly { part: OpeningPart; says: string }[] = [
  { part: "now", says: "Here's what's waiting on you right now:" },
  {
    part: "questions",
    says: "When you have a moment, I have a few questions:",
  },
  { part: "done", says: "Done, or still on?" },
];

/**
 * What his phone's opening screen shows (his ask of 4 Dec 2026), as Life says it: `greeting` ("Hi", his pick of 5 Dec 2026);
 * `subtitle` ("Nothing's waiting on you." when `parts` is empty, omitted otherwise);
 * `parts`, each of `OPENING_PARTS` with its line and the refs of the open checks in it (`openingPartOf`), in his inbox's
 * order (`inboxOrderOf`), an empty one left out; `asks`, the item (`itemOf`) of each of those refs `inThread` lacks (a
 * your move card, an ending check), so the phone draws every row from this read, then his your move cards he ended
 * still to undo (`ended`, settled, on no part). An agent's request shows only once
 * delivered (in the thread): the gate may hold it; an ask his Later holds (`isWaiting` false) shows on no part, so
 * with every ask held he hears that nothing waits. Pure.
 */
const openingOf = <I, E>(
  requestsForOwner: readonly RequestForOwner[],
  inThread: ReadonlySet<string>,
  isWaiting: (c: RequestForOwner) => boolean,
  itemOf: (c: RequestForOwner) => I,
  ended: readonly E[] = []
) => {
  const byPart = Map.groupBy(
    requestsForOwner.filter(
      (c) =>
        isWaiting(c) && (c.group !== "agent question" || inThread.has(c.ref))
    ),
    (c) => openingPartOf(c)
  );
  // What Life has evidence is done (an ending check) before the steps only he can say are.
  const inPart = (part: OpeningPart) =>
    (byPart.get(part) ?? []).toSorted(
      (a, b) => Number(a.group !== "ending") - Number(b.group !== "ending")
    );
  const parts = OPENING_PARTS.flatMap(({ part, says }) => {
    const refs = inPart(part).map((c) => c.ref);
    return refs.length ? [{ part, refs, says }] : [];
  });
  return {
    asks: OPENING_PARTS.flatMap(({ part }) => inPart(part))
      .filter((c) => !inThread.has(c.ref))
      .map((c): I | E => itemOf(c))
      .concat(ended),
    greeting: "Hi",
    parts,
    ...(parts.length === 0 ? { subtitle: "Nothing's waiting on you." } : {}),
  };
};

/** Whether a thread entry is hidden: a deletion (`gone`, its refs) names it, or its answer cites what one removed. */
export const isGoneOf = (
  gone: ReadonlySet<string>,
  e: Pick<ThreadEntryRow, "id" | "refs">
) =>
  gone.has(threadEntryRefOf(e.id)) ||
  (JSON.parse(e.refs) as string[]).some((r) => gone.has(r));

/** His thread entry `entry` as he still sees it (its words and when), none when it was deleted (`isGoneOf`): what may leave the thread for an agent or his directory. */
export function shownEntryOf(db: Database, entry: number) {
  const e = threadEntryOf(db, entry);
  return e && !isGoneOf(deletionsNow().refs, e) ? e : undefined;
}

/** How many of his entries before the one handed an agent reads with it, within `DAY`. */
const AROUND = 10;

/**
 * The talk around his thread entry `entry`, as an agent given work from it reads it (`read_assignment_origin_conversation`): that
 * entry and up to `AROUND` before it within a day, his words and Life's answers with what each answer cited (`refs`: the
 * chats and messages it read, so the agent starts from them), oldest first; none he deleted (blanked, named by a
 * deletion, or citing what one removed), as `readLifeConversation` hides them.
 */
export function conversationAroundOf(db: Database, entry: number) {
  const at = shownEntryOf(db, entry)?.asked_at;
  if (!at) {
    return [];
  }
  const gone = deletionsNow().refs;
  return threadEntriesUpTo(
    db,
    entry,
    new Date(Date.parse(at) - DAY).toISOString(),
    at,
    AROUND
  )
    .filter((e) => !isGoneOf(gone, e))
    .reverse()
    .map((e) => ({
      answer: e.answer,
      at: e.asked_at,
      id: e.id,
      refs: JSON.parse(e.refs) as string[],
      words: e.words,
    }));
}

/** Every string an entry's stored acts hold, whatever their kind (a receipt's line, saved words, words told an agent). */
const actTextsOf = (acts: string): string[] => {
  const texts: string[] = [];
  const walk = (v: unknown): void => {
    if (typeof v === "string") {
      texts.push(v);
    } else if (Array.isArray(v)) {
      v.forEach(walk);
    } else if (typeof v === "object" && v !== null) {
      Object.values(v).forEach(walk);
    }
  };
  walk(JSON.parse(acts));
  return texts;
};

/** Whether a deletion's `holds` finds its words in entry `e`: its words, answer, refs, and every text its acts hold, which can quote an earlier entry (saved words, words told an agent). */
export const isEntryHolding = (
  holds: Parameters<DeletionThreadReads["holding"]>[0],
  e: Pick<ThreadEntryRow, "acts" | "answer" | "refs" | "words">
): boolean =>
  holds(
    [e.words, e.answer, ...actTextsOf(e.acts)],
    JSON.parse(e.refs) as string[]
  );

/**
 * The thread entries not yet blanked whose words, answer or refs hold what a deletion removes (`holds`), and the quiet
 * lines whose words hold it (an agent's `doing` may quote it): its preview's.
 * Every entry is read: a deletion is rare and the thread small (ponytail: a scan; by day if it ever grows large).
 */
export const threadEntriesHolding: DeletionThreadReads["holding"] = (holds) => {
  const read = readAgentServiceStore(
    (db) => ({
      entries: undeletedThreadEntriesOf(db),
      quiet: quietLinesOf(db),
    }),
    { entries: [], quiet: [] },
    // A deletion finds its copies while the agent service is off too.
    true
  );
  const { entries, quiet } =
    read.state === "ok" ? read.value : { entries: [], quiet: [] };
  return [
    ...entries.flatMap((e): DeletionCopy[] =>
      isEntryHolding(holds, e)
        ? [{ id: threadEntryRefOf(e.id), kind: "thread entry" }]
        : []
    ),
    ...quiet.flatMap((q): DeletionCopy[] =>
      holds([q.doing], [])
        ? [{ id: quietLineRefOf(q), kind: "quiet line" }]
        : []
    ),
  ];
};

/** What a deletion reads of the thread (`DeletionThreadReads`): the entries holding its words, and one entry's words while he still sees it. */
export const deletionThreadReads: DeletionThreadReads = {
  entryWords: (entry) => {
    const read = readAgentServiceStore(
      (db) => {
        const e = shownEntryOf(db, entry);
        return e ? (e.words ?? "") : undefined;
      },
      undefined,
      true
    );
    return read.state === "ok" ? read.value : undefined;
  },
  holding: threadEntriesHolding,
};
