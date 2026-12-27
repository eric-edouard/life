import { threadEntriesShownOf } from "../../agent-service-reads/thread-reads";
import { clock } from "../../core/clock";
import { asDataOf } from "../../core/data-tag";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { isGoneOf } from "../../host/life-thread/life-thread";
import { deletionsNow } from "../../memory/corrections/corrections";
import { findChat } from "../../memory/lookups/find-refs";
import {
  readPaymentEvidenceProblem,
  withoutUnsafePaymentDetails,
} from "../../memory/lookups/payment-evidence";
import { readMatterById } from "../../memory/matters/matter-index-reads";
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
import { titleOfMatter } from "../../records/matter-event";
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
  if (ref.kind === "matter") {
    const matter = readMatterById(ref.id);
    return matter ? titleOfMatter(matter) : undefined;
  }
  if (ref.kind !== "chat") {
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

/** What the matter, person or chat open on his screen is called; none for another ref, or when it can't be read in time: never thrown. */
export const readOpenName = (
  screen: MainSessionScreen | undefined
): Promise<string | undefined> =>
  screen?.open === undefined || screen.title !== undefined
    ? Promise.resolve(undefined)
    : Promise.race([
        readNameOf(screen.open).catch((error: unknown) => {
          log("agent-service.turn", {
            ok: false,
            what: "main.screen-name",
            ...errorOf(error),
          });
          return undefined;
        }),
        Bun.sleep(NAME_WAIT_MS).then(() => undefined),
      ]);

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
