import type { Database } from "bun:sqlite";

import { readAgentServiceStore } from "../../agent-service-reads/agent-service-read";
import {
  reminderById,
  undeletedReminders,
} from "../../agent-service-reads/reminder-reads";
import type { ThreadEntryRow } from "../../agent-service-reads/thread-reads";
import {
  isGoneOf,
  quietLineRefOf,
  quietLinesOf,
  shownEntryOf,
  SPOKEN_KEY,
  threadEntriesUpTo,
  undeletedThreadEntriesOf,
} from "../../agent-service-reads/thread-reads";
import { DAY } from "../../core/clock";
import { deletionsNow } from "../../memory/corrections/corrections";
import type {
  DeletionCopy,
  DeletionThreadReads,
} from "../../memory/delete-from-memory";
import {
  ICON_PICKS,
  iconNow,
  readIconPicks,
} from "../../memory/ledger/read-ledger";
import type { MatterView } from "../../memory/matters/matters";
import { readMatterBook } from "../../memory/matters/matters";
import {
  readRequestMatters,
  requestMattersStampOf,
} from "../../memory/needs-owner/owner-request-model";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import { readPeople, readPeopleStamp } from "../../memory/people/read-people";
import { threadEntryRefOf } from "../../memory/refs/refs";
import { dayNow } from "../../memory/time/zone-store";
import { holdsWholeWords, locate } from "../../memory/units/quote-check";
import { isSavedLineRef } from "../../memory/units/units";
import { receiptOfStored } from "../../wire/main-session-wire";
import type { Caller } from "../connector/tool-call";
import type { HiddenVisibilityNow } from "../messaging/hidden-in-life";
import { hasAnyHidden } from "../messaging/hidden-in-life";
import { withPeopleLinked } from "./link-people";
import type { ReplyAboutReads } from "./reply-about";
import { titleOnScreenOf } from "./reply-about";

/** An ask's key as his phone names it. */
export const ASK_UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/iu;

/** A thread item's state, the only place that names one. The phone alone adds `queued` (answered while offline). */
export const ITEM_STATES = [
  "later",
  "needs_you",
  "outdated",
  "scheduled",
  "settled",
  "under_way",
  "waiting_on_someone",
] as const;
export type ItemState = (typeof ITEM_STATES)[number];

/**
 * Where a thread item stands: a scheduled card is `scheduled`; an open check needs him, unless his Later holds it
 * (`later`, its until); a card he answered is under way while its asker's turn runs on it (`running`; handed work
 * too), waiting on someone when its matter is (`matterStatus`), else settled; a withdrawn or lapsed card is outdated.
 * Pure.
 */
export function itemStateOf(x: {
  isOpen: boolean;
  later?: string;
  matterStatus?: MatterView["status"];
  requestForOwner?: Pick<SubmittedRequestForOwner, "state">;
  running: boolean;
}): ItemState {
  if (x.requestForOwner?.state === "scheduled") {
    return "scheduled";
  }
  if (x.isOpen) {
    return x.later !== undefined && x.later !== "" ? "later" : "needs_you";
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

export type ThreadCaller = Pick<
  Caller,
  "carriesOut" | "isHisPhone" | "isMacApp"
>;

export const storedRefsOf = (e: Pick<ThreadEntryRow, "refs">): string[] => {
  const parsed: unknown = JSON.parse(e.refs);
  return Array.isArray(parsed)
    ? parsed.filter((r): r is string => typeof r === "string")
    : [];
};

export const aboutReadsOf = (
  requests: readonly SubmittedRequestForOwner[],
  gone: ReadonlySet<string>,
  visibility: HiddenVisibilityNow | undefined
): ReplyAboutReads => ({
  gone,
  requests: new Map(requests.map((d) => [d.id, d])),
  visibility,
});

export interface MatterLook {
  /** Its icon's key (`iconNow`: his pick, else Life's), the ask row's face when no one is behind the card. */
  icon?: string;
  status: MatterView["status"];
  title: string;
}

/** Each matter's status, title, and icon key (`iconNow`). */
function readLooksOf(b: readonly MatterView[]) {
  const picks = readIconPicks();
  return new Map<string, MatterLook>(
    b.map((m) => [
      m.id,
      { icon: iconNow(m, picks)?.key, status: m.status, title: m.name },
    ])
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

const looksKey = () =>
  JSON.stringify([requestMattersStampOf([ICON_PICKS]), dayNow()]);

/** Each matter's status and icon, read again only when what the book reads changed, his day did or an icon pick landed: from the open requests' own read of the matters, built again only when a file moved since. */
export const matterLooks = readOnChange(looksKey, async () =>
  readLooksOf(await readRequestMatters(dayNow()))
);

/** The same for one pushed exchange, which reads no open requests: the matters alone. */
export const pushedLooks = readOnChange(looksKey, async () =>
  readLooksOf(await readMatterBook(await readPeople(), dayNow()))
);

/** Who people are, read again only when what `readPeople` reads moved (the people stamp): a poll reads stats, not truth/. */
export const peopleNow = readOnChange(readPeopleStamp, () => readPeople());

/** An answer with the people he knows linked to their pages (`withPeopleLinked`), but one he hid. */
export const peopleLinkerOf =
  (
    people: Awaited<ReturnType<typeof readPeople>>,
    visibility: HiddenVisibilityNow
  ) =>
  (answer: string) =>
    withPeopleLinked(answer, people, (ref) => visibility.isRefHidden(ref));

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
    return icon !== undefined && icon !== "" ? { ...m, icon } : m;
  };
  return {
    ...c,
    matter: c.matter && iconOf(c.matter),
    onMatters: c.onMatters.map(iconOf),
  };
};

/** Whether a thread entry references any hidden person, chat or matter via its stored refs or handed work. */
export function isThreadEntryTouchingHidden(
  e: { handed: readonly { matter: string | null }[]; refs: string },
  visibility: HiddenVisibilityNow | undefined
): boolean {
  if (visibility === undefined || !hasAnyHidden(visibility.hidden)) {
    return false;
  }
  if (storedRefsOf(e).some((ref) => visibility.isRefHidden(ref))) {
    return true;
  }
  return e.handed.some((h) => visibility.isMatterIdHidden(h.matter));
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
  if (at === undefined || at === "") {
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
    .toReversed()
    .map((e) => ({
      answer: e.answer,
      at: e.asked_at,
      ...(e.heardByVoice === null ? {} : { heardByVoice: e.heardByVoice }),
      id: e.id,
      refs: storedRefsOf(e),
      words: e.words,
    }));
}

/** Every string an entry's stored acts hold, whatever their kind (a receipt's line, saved words, words told an agent), but the refs. */
const actTextsOf = (acts: string): string[] => {
  const texts: string[] = [];
  const walk = (v: unknown): void => {
    if (typeof v === "string") {
      texts.push(v);
    } else if (Array.isArray(v)) {
      for (const item of v) {
        walk(item);
      }
    } else if (typeof v === "object" && v !== null) {
      for (const [key, item] of Object.entries(v)) {
        if (key !== "ref") {
          walk(item);
        }
      }
    }
  };
  walk(JSON.parse(acts));
  return texts;
};

/** The lines he told Life that an entry saved: each one's own words are on it. */
const savedLineRefsOf = (acts: string) =>
  (receiptOfStored(acts)?.rows ?? []).flatMap(({ ref }) =>
    ref !== undefined && isSavedLineRef(ref) ? [ref] : []
  );

/** Whether a deletion's `holds` finds its words in entry `e`: its words, what was open as he wrote them (its reply header shows the title), answer, refs, and every text its acts hold, which can quote an earlier entry (saved words, words told an agent). */
export const isEntryHolding = (
  holds: Parameters<DeletionThreadReads["holding"]>[0],
  e: Pick<
    ThreadEntryRow,
    "acts" | "answer" | "heardByVoice" | "refs" | "screen" | "words"
  >
): boolean =>
  holds(
    [
      e.words,
      e.heardByVoice,
      titleOnScreenOf(e.screen),
      e.answer,
      ...actTextsOf(e.acts),
    ],
    [...storedRefsOf(e), ...savedLineRefsOf(e.acts)]
  );

/**
 * The thread entries not yet blanked whose words, answer or refs hold what a deletion removes (`holds`), his reminders, and the quiet
 * lines whose words hold it (an agent's `doing` may quote it): its preview's.
 * Every entry is read: a deletion is rare and the thread small (ponytail: a scan; by day if it ever grows large).
 */
export const threadEntriesHolding: DeletionThreadReads["holding"] = (holds) => {
  const read = readAgentServiceStore(
    (db) => ({
      entries: undeletedThreadEntriesOf(db),
      quiet: quietLinesOf(db),
      reminders: undeletedReminders(db),
    }),
    { entries: [], quiet: [], reminders: [] },
    // A deletion finds its copies while the agent service is off too.
    true
  );
  const { entries, quiet, reminders } =
    read.state === "ok"
      ? read.value
      : { entries: [], quiet: [], reminders: [] };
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
    // A reminder goes with the ask that set it, and with any words it holds.
    ...reminders.flatMap((r): DeletionCopy[] =>
      holds(
        [
          r.said,
          r.title,
          r.line ?? "",
          r.before ?? "",
          JSON.stringify(r.schedule),
        ],
        [
          r.id,
          ...(r.asked_entry === null ? [] : [threadEntryRefOf(r.asked_entry)]),
        ]
      )
        ? [{ id: r.id, kind: "reminder" }]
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
        return e ? (e.words ?? e.heardByVoice ?? "") : undefined;
      },
      undefined,
      true
    );
    return read.state === "ok" ? read.value : undefined;
  },
  holding: threadEntriesHolding,
  reminderWords: (id) => {
    const read = readAgentServiceStore(
      (db) => reminderById(db, id)?.title,
      undefined,
      true
    );
    return read.state === "ok" ? read.value : undefined;
  },
  saidAloud: (ref, words) => {
    const read = readAgentServiceStore(
      (db) =>
        undeletedThreadEntriesOf(db).some(
          (e) =>
            // Heard by the pendant, or sent from the "Hey Life" bubble, which has only its wake.
            ((e.askKey !== null && SPOKEN_KEY.test(e.askKey)) ||
              e.wakeStart !== null) &&
            savedLineRefsOf(e.acts).includes(ref) &&
            e.words !== null &&
            // A saved quote may stop mid-word (`locate` took it); a short one needs whole words.
            (locate(words, [e.words]) !== null ||
              holdsWholeWords(e.words, words))
        ),
      false,
      true
    );
    return read.state === "ok" && read.value;
  },
};
