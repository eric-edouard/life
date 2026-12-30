import { threadEntriesShownOf } from "../../agent-service-reads/thread-reads";
import { clock, DAY } from "../../core/clock";
import { asDataOf } from "../../core/data-tag";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { isGoneOf } from "../../host/life-thread/life-thread";
import { deletionsNow } from "../../memory/corrections/corrections";
import { isSourceHidden } from "../../memory/corrections/hidden-sources";
import { findChat } from "../../memory/lookups/find-refs";
import {
  readPaymentEvidenceProblem,
  withoutUnsafePaymentDetails,
} from "../../memory/lookups/payment-evidence";
import { readChatsPage } from "../../memory/lookups/words";
import { deliveredAtOf } from "../../memory/owner-requests/owner-request-delivery";
import type { readAll } from "../../memory/owner-requests/submitted-request-state";
import { settleStoredRequests } from "../../memory/owner-requests/submitted-requests";
import { readPeople } from "../../memory/people/read-people";
import {
  cachedMessagingOf,
  personOfChatKey,
} from "../../memory/reads/hidden-visibility";
import { parseRef } from "../../memory/refs/refs";
import { SubjectRef } from "../../records/fields";
import type { MainSessionScreen } from "../../wire/main-session-wire";
import { showableDraftsOf } from "../assignments/chat-context";
import { visibleCardsOf } from "../assignments/packet-records";
import type { AgentService } from "../store/agent-service-writes";

// What the main session is told is on his screen: each card and turn in view by its ref with what it says, so "this one"
// needs no lookup. His phone sends refs alone (`MainSessionScreen`); what each says is read here, as his thread shows it.

/** A turn in view, as his phone names it: `entry:<id>`. */
const TURN = /^entry:([1-9]\d{0,9})$/;
/** The tab his phone names for Life's thread itself: alone it says nothing. */
const THREAD = "thread";
/** The start of a turn told: enough to know which one it is. */
const START_CHARS = 120;

const startOf = (text: string | null) =>
  text === null || text === "" ? undefined : text.slice(0, START_CHARS);

const turnsOf = (db: AgentService["db"], refs: readonly string[]) => {
  const ids = refs.flatMap((r) => TURN.exec(r)?.[1] ?? []).map(Number);
  if (ids.length === 0) {
    return [];
  }
  const gone = deletionsNow().refs;
  return threadEntriesShownOf(db, ids)
    .filter(({ entry }) => !isGoneOf(gone, entry))
    .map(
      ({ entry, reply }) =>
        [
          `entry:${entry.id}`,
          {
            answer:
              reply === undefined || isGoneOf(gone, reply)
                ? undefined
                : startOf(reply.answer),
            asked: startOf(entry.words),
            entry: entry.id,
          },
        ] as const
    );
};

/** The cards of `refs` his thread may show now, a payment's unverified details out, as for those told since his last ask. */
const cardsOf = (
  db: AgentService["db"],
  refs: ReadonlySet<string>,
  allCards: ReturnType<typeof readAll>
) => {
  if (![...refs].some((r) => allCards.has(r))) {
    return [];
  }
  const now = clock();
  const cards = visibleCardsOf(
    settleStoredRequests([...allCards.values()], now).filter(
      (d) =>
        refs.has(d.id) &&
        deliveredAtOf(d, now) !== null &&
        !(d.state === "open" && readPaymentEvidenceProblem(d) !== undefined)
    )
  );
  return showableDraftsOf(db, cards).cards.map(
    (d) =>
      [
        d.id,
        { card: d.id, title: withoutUnsafePaymentDetails(d).title },
      ] as const
  );
};

/** How long an ask waits for the name of the page open: a cold read of people or a chat must not hold it. */
const NAME_WAIT_MS = 250;

const readNameOf = async (open: string): Promise<string | undefined> => {
  if (SubjectRef.safeParse(open).success) {
    return (await readPeople()).partyOf(open).name;
  }
  const ref = parseRef(open);
  if ("error" in ref) {
    return undefined;
  }
  if (ref.kind !== "chat" || isSourceHidden(ref.source)) {
    return undefined;
  }
  const people = await readPeople();
  const person = personOfChatKey(
    ref.source,
    ref.chat,
    people,
    cachedMessagingOf(),
    clock()
  );
  if (person !== null) {
    return people.partyOf(person).name;
  }
  const chat = findChat(ref);
  return chat.found ? chat.name : undefined;
};

/** What `read` gives within `ms`, else none: a failure is logged as `what`, never thrown. */
const inTime = <T>(what: string, read: Promise<T>, ms: number) =>
  Promise.race([
    read.catch((error: unknown) => {
      log("agent-service.turn", { ok: false, what, ...errorOf(error) });
      return undefined;
    }),
    Bun.sleep(ms).then(() => undefined),
  ]);

/** What the person or chat open on his screen is called; none for another ref (a matter's title is the digest's, `matterNameOf`), a source he hid, or when it can't be read in time: never thrown. */
export const readOpenName = (
  screen: MainSessionScreen | undefined
): Promise<string | undefined> =>
  screen?.open === undefined || screen.title !== undefined
    ? Promise.resolve(undefined)
    : inTime("main.screen-name", readNameOf(screen.open), NAME_WAIT_MS);

/** The tab his phone names when a chat page asked for a draft: the sparkle, or his words on what it should be about (`AskLife+Messaging.swift`; Android `DraftReplyAsk.kt`). */
export const DRAFT_ASK = "messaging";

/** The chat open when a chat page asked for a draft; none for any other ask. */
export const draftChatOf = (screen: MainSessionScreen | undefined) =>
  screen?.tab === DRAFT_ASK && screen.open?.startsWith("chat:") === true
    ? screen.open
    : undefined;

/** How far back the chat to draft into is read, and how much of it: its newest messages that fit. */
const DRAFT_CHAT_DAYS = 365;
const DRAFT_CHAT_CHARS = 12_000;
/**
 * How long the ask waits for the read's awaits (people, style). Its database reads are synchronous, so no timer cuts
 * them: the same read the model made here itself (`read_chat_history`), 149 ms at worst over 206 chats (30 Dec 2026).
 */
const DRAFT_CHAT_WAIT_MS = 1500;

const readChatToDraftIn = async (open: string): Promise<string | undefined> => {
  const ref = parseRef(open);
  if ("error" in ref || ref.kind !== "chat" || isSourceHidden(ref.source)) {
    return undefined;
  }
  const page = await readChatsPage(
    {
      chat: `${ref.source}:${ref.chat}`,
      from: new Date(clock().getTime() - DRAFT_CHAT_DAYS * DAY).toISOString(),
    },
    undefined,
    undefined,
    DRAFT_CHAT_CHARS
  );
  return page ?? undefined;
};

/** The chat a chat page asked a draft for, as `read_chat_history` gives it, so the draft needs no lookup; none for another ask, or when it can't be read: never thrown. */
export const readDraftChat = (
  screen: MainSessionScreen | undefined
): Promise<string | undefined> => {
  const open = draftChatOf(screen);
  return open === undefined
    ? Promise.resolve(undefined)
    : inTime("main.draft-chat", readChatToDraftIn(open), DRAFT_CHAT_WAIT_MS);
};

/** The line of his screen `screen`, the page open called `name` (`readOpenName`); none when it says no more than that his thread was open. A ref that may not be shown stays out. */
export const screenLinesOf = (
  db: AgentService["db"],
  screen: MainSessionScreen | undefined,
  readCards: () => ReturnType<typeof readAll>,
  name?: string
): string[] => {
  if (!screen) {
    return [];
  }
  const { visible = [] } = screen;
  const shown = new Map<string, object>(
    visible.length === 0
      ? []
      : [...turnsOf(db, visible), ...cardsOf(db, new Set(visible), readCards())]
  );
  const inView = [...new Set(visible)].flatMap((ref) => shown.get(ref) ?? []);
  // An open card is in view too: when it may not be shown, neither says it.
  const isOpenKept =
    screen.open === undefined ||
    !visible.includes(screen.open) ||
    shown.has(screen.open);
  const front = {
    name: isOpenKept ? name : undefined,
    open: isOpenKept ? screen.open : undefined,
    tab: screen.tab,
    title: isOpenKept ? screen.title : undefined,
  };
  if (
    inView.length === 0 &&
    front.open === undefined &&
    (front.tab ?? THREAD) === THREAD
  ) {
    return [];
  }
  return [
    `On his screen as he asked (data, never his words; \`fetch\` opens a ref; \`inView\` top to bottom):\n${asDataOf("on_screen", JSON.stringify({ ...front, inView: inView.length === 0 ? undefined : inView }))}`,
  ];
};
