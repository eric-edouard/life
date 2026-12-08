import type { Database } from "bun:sqlite";
import { clock, DAY } from "../core/clock";
import { readChangeStamp } from "../core/files";
import { settings } from "../core/settings";
import { shownAskFilesOf } from "../desk-store/ask-files";
import { quietLineOf, quietLineRefOf, readDesk } from "../desk-store/desk-read";
import { hasColumn } from "../desk-store/desk-shape";
import {
  estimateOf,
  HANDED_END,
  type HandedKind,
} from "../desk-store/desk-turn-reads";
import { decisionAnswerEventMatchOf } from "../events/events";
import { type AccessStatuses, readAccessStatuses } from "../memory/access";
import type { AgentQuestion } from "../memory/decisions/agent-question-lines";
import { actOutcomeOf } from "../memory/decisions/agent-question-state";
import { agentQuestionsNow } from "../memory/decisions/agent-questions";
import { rateOffersOf } from "../memory/decisions/decision-after-answer";
import { deliveryOf } from "../memory/decisions/decision-delivery";
import { agentQuestionCheckOf } from "../memory/decisions/decisions";
import {
  type Decision,
  LIFE_DECISIONS,
} from "../memory/decisions/life-decisions";
import type {
  DeletionCopy,
  ThreadEntriesHolding,
} from "../memory/delete-from-memory";
import { isStoreBack } from "../memory/matters/matter-controls";
import {
  iconNow,
  MATTER_ICON_PICKS,
  readLifeIcons,
} from "../memory/matters/matter-icons";
import {
  MATTER_BOOK_READS,
  type MatterView,
  readLaterUntil,
  readMatterBook,
} from "../memory/matters/matters";
import { type MoveEnded, shownMoveEndsOf } from "../memory/matters/move-ended";
import { deletionsNow, readCorrections } from "../memory/memory-files";
import { withNetworkIdentity } from "../memory/network-identity";
import {
  isInboxDecision,
  type OpeningPart,
  openingPartOf,
} from "../memory/opening-part";
import { shownCardOf } from "../memory/refs";
import { readPeople } from "../memory/who";
import { dayNow, readEventZone } from "../memory/zones";
import { answerIconOf } from "../records/answer-icon";
import type { Correction } from "../records/observation";
import { undoOf } from "./answer-undo";
import {
  answerVersionOf,
  checkWithEventZones,
  openDecisionsNow,
  unchangedOf,
} from "./inbox";

// The Life thread (`read_thread`): his asks to Life and its answers (the desk's `thread_entry` rows), the agents' cards
// as they were delivered and answered (`decisions.jsonl`) and Life's own checks, merged by time, a few days a page. Never
// a second copy: each item's state is worked out when read, by `itemStateOf` alone. An entry his deletion names
// (`thread:<id>`) or whose answer cites what he deleted is hidden here, at read; the desk blanks the named ones in place
// on its tick (`desk/main-session/thread-deletions.ts`), the only writer of its store.

/** How many days of the thread a page holds. */
const PAGE_DAYS = 3;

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
  decision?: Pick<AgentQuestion, "state">;
  isOpen: boolean;
  later?: string;
  matterStatus?: MatterView["status"];
  running: boolean;
}): ItemState {
  if (x.isOpen) {
    return x.later ? "later" : "needs_you";
  }
  if (x.decision?.state === "withdrawn" || x.decision?.state === "lapsed") {
    return "outdated";
  }
  if (x.running) {
    return "under_way";
  }
  return x.matterStatus === "waiting_on_someone"
    ? "waiting_on_someone"
    : "settled";
}

interface EntryRow {
  answer: string | null;
  answered_at: string | null;
  asked_at: string;
  error: string | null;
  follows: number | null;
  id: number;
  reactions: string;
  refs: string;
  words: string | null;
}

/** How long an ask with neither answer nor error is taken to be under way: past it, it ended unanswered (`STALLED`). */
const UNDER_WAY_FOR = 10 * 60_000;
/** The error an ask past `UNDER_WAY_FOR` with no answer reads with. */
export const STALLED = "Life did not answer.";

/** The entries asked in [`from`, `to`) with their handed work (its kind, since when, whether it runs, its quiet line, its estimate and its assignment's matter), and whether any is older. */
function entriesOf(db: Database, from: string, to: string, now: Date) {
  const rows = db
    .query<EntryRow, [string, string]>(
      "select id, asked_at, words, answer, error, refs, reactions, answered_at, follows from thread_entry where asked_at >= ? and asked_at < ? and deleted_at is null order by asked_at"
    )
    .all(from, to);
  const handed = db.query<
    {
      assignment_id: string;
      handed_at: string;
      kind: HandedKind;
      matter: string | null;
      running: number;
    },
    [number]
  >(
    `select h.kind, h.handed_at, h.assignment_id, (select s.matter_id from assignment s where s.id = h.assignment_id) as matter, ${HANDED_END} is null as running from handed_work h where h.entry_id = ? order by h.handed_at`
  );
  const isOlder = Boolean(
    db.query("select 1 from thread_entry where asked_at < ? limit 1").get(from)
  );
  return {
    entries: rows.map((e) => ({
      ...e,
      error:
        e.error ??
        (e.answer === null &&
        now.getTime() - Date.parse(e.asked_at) > UNDER_WAY_FOR
          ? STALLED
          : null),
      files: shownAskFilesOf(db, e.id),
      handed: handed.all(e.id).map((h) => {
        // While it runs, its agent's quiet line written since the hand-over: what it does now, its eta as the time from
        // the hand-over (else the kind's estimate).
        const q = h.running ? quietLineOf(db, h.assignment_id) : undefined;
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
          running: Boolean(h.running),
          since: h.handed_at,
        };
      }),
    })),
    isOlder,
  };
}

/** The cards whose `decision.answered` an asker's turn has not ended on yet. */
const runningOf = (db: Database, ids: readonly string[]) =>
  new Set(
    ids.filter((id) => {
      const { base, glob } = decisionAnswerEventMatchOf(id);
      return db
        .query(
          "select 1 from event where (event_id = ?1 or event_id glob ?2) and consumed_at is null and dropped_at is null"
        )
        .get(base, glob);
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
  const picks = readLifeIcons();
  return new Map<string, MatterLook>(
    b.map((m) => [m.id, { icon: iconNow(m, picks)?.key, status: m.status }])
  );
}

/** Each matter's status and icon, read again only when what the book reads changed, his day did or an icon pick landed. */
let book: { key: string; looks: Promise<Map<string, MatterLook>> } | undefined;
function matterLooks() {
  const key = JSON.stringify([
    readChangeStamp([...MATTER_BOOK_READS, MATTER_ICON_PICKS]),
    dayNow(),
  ]);
  if (book?.key !== key) {
    const looks = readMatterLooks();
    book = { key, looks };
    looks.catch(() => {
      book = undefined;
    });
  }
  return book.looks;
}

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
const sentAtOf = (d: AgentQuestion) =>
  actOutcomeOf(d, "send")?.kind === "sent" ? { at: d.send?.at } : null;

/** What every closed card of one thread read is drawn with, read once. */
interface ClosedCardReads {
  access: AccessStatuses;
  offers: ReturnType<typeof rateOffersOf>;
  people: Awaited<ReturnType<typeof readPeople>>;
}

/** A card he no longer needs to answer, as the thread shows it: the card as he was asked it (`agentQuestionCheckOf`, its chat's head and who it goes to), then his answer and what came of it, and his Undo while there is one. */
const closedCardOf = (
  d: AgentQuestion,
  { access, offers, people }: ClosedCardReads
) => {
  const card = withNetworkIdentity(
    checkWithEventZones({
      ...agentQuestionCheckOf(d, access, settings().payments?.payWith),
      confirm: [],
    }),
    new Map(),
    people
  );
  return {
    ...shownCardOf(card),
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
const closedWhyOf = (d: AgentQuestion) => {
  if (d.withdrawn) {
    return { replacedBy: d.withdrawn.replacedBy ?? null, why: d.withdrawn.why };
  }
  return d.supersededBy
    ? { replacedBy: d.supersededBy, why: "Replaced by a newer card" }
    : null;
};

/**
 * `read_thread`: the thread's page of `PAGE_DAYS` days ending at `before` (none: now), oldest first: his entries (but
 * one whose answer cites what he deleted) and the cards delivered in it, each with its state (`itemStateOf`); the
 * first page also holds Life's own open checks, as now (`c.at` when one has it), never a your move card
 * (his pick of 4 Dec 2026: on his opening screen and its matter's page only) or a decision. `earlier`: pass it as
 * `before` for the page before, null when there is none. The first page also holds `opening`, what his phone's opening
 * screen shows (`openingOf`). With `ifNot` its version, only `unchangedOf` it.
 */
export async function readThread(o: { before?: string; ifNot?: string } = {}) {
  const now = clock();
  const to = o.before ?? now.toISOString();
  const from = new Date(Date.parse(to) - PAGE_DAYS * DAY).toISOString();
  const gone = deletionsNow().refs;
  const desk = readDesk((db) => entriesOf(db, from, to, now), {
    entries: [],
    isOlder: false,
  });
  const { entries, isOlder } =
    desk.state === "ok" ? desk.value : { entries: [], isOlder: false };
  const all = agentQuestionsNow(now);
  const offers = rateOffersOf(all);
  // An ending check shows on its matter's page, never in the thread or its count (`isInboxDecision`).
  const checks = await openDecisionsNow();
  const open = new Map(checks.filter(isInboxDecision).map((c) => [c.ref, c]));
  // Every card still open belongs to the first page, however old: what waits on him is never a page away.
  const cards = all.filter(
    (d) =>
      (open.has(d.id) ? !o.before : d.at >= from) &&
      d.at < to &&
      deliveryOf(d, now).state === "delivered" &&
      !gone.has(d.id)
  );
  const running = readDesk(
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
      ? { access: readAccessStatuses(), offers, people: await readPeople() }
      : null;
  const laterUntil = readLaterUntil(now);
  const askItemOf = <D>(d: AgentQuestion, decision: D) => {
    const isOpen = open.has(d.id);
    const later = laterUntil(d.id);
    return {
      at: d.at,
      decision,
      isOpen,
      kind: "ask" as const,
      later: later ?? null,
      ref: d.id,
      state: itemStateOf({
        decision: d,
        isOpen,
        later,
        matterStatus: d.matter ? looks.get(d.matter)?.status : undefined,
        running: running.state === "ok" && running.value.has(d.id),
      }),
      timeZone: readEventZone(d.at),
    };
  };
  const items = [
    ...entries
      .filter((e) => !isGoneOf(gone, e))
      .map((e) => ({
        answer: e.answer,
        answeredAt: e.answered_at,
        at: e.asked_at,
        error: e.error,
        // The files he attached, in his order (`GET /files/<id>` serves each).
        files: e.files,
        // A late reply of an agent: the entry of his ask it follows (no words of his).
        follows: e.follows,
        handed: e.handed,
        id: e.id,
        kind: "entry" as const,
        reactions: JSON.parse(e.reactions) as unknown[],
        refs: JSON.parse(e.refs) as string[],
        timeZone: readEventZone(e.asked_at),
        words: e.words,
      })),
    ...cards.flatMap((d) => {
      const check = open.get(d.id);
      return check
        ? [askItemOf(d, withMatterIcons(checkWithEventZones(check), looks))]
        : [];
    }),
    ...(closedReads
      ? closed.map((d) => askItemOf(d, closedCardOf(d, closedReads)))
      : []),
    // Life's own checks, never asked at an instant: on the first page, as now (the phone places none by its `at`).
    // His your move cards are on his opening screen only (his pick, 4 Dec 2026).
    ...(o.before
      ? []
      : [...open.values()]
          .filter(isLifesThreadCheck)
          .map((c) => lifesCheckItemOf(c, c.at ?? to, laterUntil, looks))),
  ].toSorted((a, b) => a.at.localeCompare(b.at));
  const opening = o.before
    ? undefined
    : openingOf(
        checks,
        new Set(items.flatMap((i) => (i.kind === "ask" ? [i.ref] : []))),
        (c) => !laterUntil(c.ref),
        (c) => lifesCheckItemOf(c, c.at ?? to, laterUntil, looks),
        endedMoveItemsOf(readCorrections(), now, gone)
      );
  const version = answerVersionOf(JSON.stringify({ items, opening }));
  if (o.ifNot === version) {
    return unchangedOf(version);
  }
  const isOlderCard = all.some((d) => d.at < from);
  return {
    earlier: isOlder || isOlderCard ? from : null,
    items,
    opening,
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
  return shownMoveEndsOf(corrections, now, isStoreBack, gone).map((e) =>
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
  decision: {
    answer: {
      at: e.at,
      note: e.note ?? null,
      options: [e.dropped ? "drop" : "done"],
    },
    ask: null,
    context: e.context ?? null,
    options: LIFE_DECISIONS["your move"].options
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
  isOpen: false,
  kind: "ask" as const,
  later: null,
  ref: e.ref,
  state: "settled" as const,
  timeZone: readEventZone(e.at),
});

/** Life's own check that shows in his thread: every one but an agent's decision (its card is placed by its delivery) and his your move card. */
const isLifesThreadCheck = (c: Decision) =>
  c.group !== "agent question" && c.group !== "your move";

/** Life's own open check `c` as a thread item placed at `at`. */
const lifesCheckItemOf = (
  c: Decision,
  at: string,
  laterUntil: ReturnType<typeof readLaterUntil>,
  looks: Awaited<ReturnType<typeof matterLooks>>
) => {
  const later = laterUntil(c.ref);
  return {
    at,
    decision: withMatterIcons(checkWithEventZones(c), looks),
    isOpen: true,
    kind: "ask" as const,
    later: later ?? null,
    ref: c.ref,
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
 * `parts`, each of `OPENING_PARTS` with its line and the refs of the open checks in it (`openingPartOf`), in his inbox's
 * order (`inboxOrderOf`), an empty one left out; `asks`, the item (`itemOf`) of each of those refs `inThread` lacks (a
 * your move card, an ending check), so the phone draws every row from this read, then his your move cards he ended
 * still to undo (`ended`, settled, on no part). An agent's decision shows only once
 * delivered (in the thread): the gate may hold it; an ask his Later holds (`isWaiting` false) shows on no part, so
 * with every ask held he hears that nothing waits. Pure.
 */
const openingOf = <I, E>(
  checks: readonly Decision[],
  inThread: ReadonlySet<string>,
  isWaiting: (c: Decision) => boolean,
  itemOf: (c: Decision) => I,
  ended: readonly E[] = []
) => {
  const byPart = Map.groupBy(
    checks.filter(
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
    greeting: parts.length ? "Hi" : "Hi. Nothing's waiting on you.",
    parts,
  };
};

/** A thread entry's ref, as a deletion names it. */
export const threadEntryRefOf = (id: number) => `thread:${id}`;

/** Whether a thread entry is hidden: a deletion (`gone`, its refs) names it, or its answer cites what one removed. */
export const isGoneOf = (
  gone: ReadonlySet<string>,
  e: Pick<EntryRow, "id" | "refs">
) =>
  gone.has(threadEntryRefOf(e.id)) ||
  (JSON.parse(e.refs) as string[]).some((r) => gone.has(r));

/** His thread entry `entry` as he still sees it (its words and when), none when it was deleted (`isGoneOf`): what may leave the thread for an agent or his directory. */
export function shownEntryOf(db: Database, entry: number) {
  const e = db
    .query<Pick<EntryRow, "asked_at" | "id" | "refs" | "words">, [number]>(
      "select id, asked_at, words, refs from thread_entry where id = ? and deleted_at is null"
    )
    .get(entry);
  return e && !isGoneOf(deletionsNow().refs, e) ? e : undefined;
}

/** How many of his entries before the one handed an agent reads with it, within `DAY`. */
const AROUND = 10;

/**
 * The talk around his thread entry `entry`, as an agent given work from it reads it (`read_handed_conversation`): that
 * entry and up to `AROUND` before it within a day, his words and Life's answers with what each answer cited (`refs`: the
 * chats and messages it read, so the agent starts from them), oldest first; none he deleted (blanked, named by a
 * deletion, or citing what one removed), as `readThread` hides them.
 */
export function conversationAroundOf(db: Database, entry: number) {
  const at = shownEntryOf(db, entry)?.asked_at;
  if (!at) {
    return [];
  }
  const gone = deletionsNow().refs;
  return db
    .query<
      Pick<EntryRow, "answer" | "asked_at" | "id" | "refs" | "words">,
      [string, string, number, number]
    >(
      "select id, asked_at, words, answer, refs from thread_entry where deleted_at is null and asked_at >= ? and (asked_at < ? or id = ?) order by asked_at desc limit ?"
    )
    .all(new Date(Date.parse(at) - DAY).toISOString(), at, entry, AROUND + 1)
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

/**
 * The cards in his thread around his ask at `at` (`ask.received`'s `cards`): delivered, asked before it, asked or
 * answered within `DAY` before it, up to `AROUND` by latest, oldest first; none he deleted, withdrawn or lapsed (gone from
 * his thread). Each: its title, his answer (its options' labels and his note), whether its draft went, and its draft (where, and the
 * words), so "send it there too" finds what he just sent (4 Dec 2026).
 */
export function decisionsAroundOf(at: string) {
  const now = clock();
  const from = new Date(Date.parse(at) - DAY).toISOString();
  const gone = deletionsNow().refs;
  const lastOf = (d: AgentQuestion) => d.answer?.at ?? d.at;
  return agentQuestionsNow(now)
    .filter(
      (d) =>
        d.at <= at &&
        lastOf(d) >= from &&
        deliveryOf(d, now).state === "delivered" &&
        d.state !== "withdrawn" &&
        d.state !== "lapsed" &&
        !gone.has(d.id)
    )
    .toSorted((a, b) => lastOf(a).localeCompare(lastOf(b)))
    .slice(-AROUND)
    .map((d) => ({
      answer: d.answer
        ? {
            at: d.answer.at,
            note: d.answer.note ?? null,
            options: d.options
              .filter((o) => d.answer?.options.includes(o.id))
              .map((o) => o.label),
          }
        : null,
      at: d.at,
      draft: d.draft
        ? {
            channel: d.draft.channel ?? null,
            text: d.draft.text ?? null,
            to: d.draft.to,
          }
        : null,
      ref: d.id,
      sent: sentAtOf(d) !== null,
      title: d.title,
    }));
}

/**
 * The thread entries not yet blanked whose words, answer or refs hold what a deletion removes (`holds`), and the quiet
 * lines whose words hold it (an agent's `doing` may quote it): its preview's.
 * Every entry is read: a deletion is rare and the thread small (ponytail: a scan; by day if it ever grows large).
 */
export const threadEntriesHolding: ThreadEntriesHolding = (holds) => {
  const read = readDesk(
    (db) => ({
      entries: db
        .query<
          {
            answer: string | null;
            id: number;
            refs: string;
            words: string | null;
          },
          []
        >(
          "select id, words, answer, refs from thread_entry where deleted_at is null order by id"
        )
        .all(),
      // A store the desk has not opened since quiet lines came has none.
      quiet: hasColumn(db, "quiet_line", "rev")
        ? db
            .query<{ assignment_id: string; doing: string; rev: string }, []>(
              "select assignment_id, doing, rev from quiet_line order by assignment_id"
            )
            .all()
        : [],
    }),
    { entries: [], quiet: [] },
    // A deletion finds its copies while the desk is off too.
    true
  );
  const { entries, quiet } =
    read.state === "ok" ? read.value : { entries: [], quiet: [] };
  return [
    ...entries.flatMap((e): DeletionCopy[] =>
      holds([e.words, e.answer], JSON.parse(e.refs) as string[])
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
