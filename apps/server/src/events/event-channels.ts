import { existsSync } from "node:fs";

import { DAY, daysBefore, HOUR, iso, MIN } from "../core/clock";
import { deletionsNow } from "../memory/corrections/corrections";
import type { Deletions } from "../memory/corrections/deletions";
import { deletedWordsOf } from "../memory/corrections/deletions";
import type { People } from "../memory/people/read-people";
import { voicePersonOf } from "../memory/people/read-people";
import {
  isVoiceTurnDeleted,
  paymentDayOf,
  paymentWordsOf,
  voiceDeletionScopeOf,
} from "../memory/reads/memory-holdings";
import { localDate } from "../memory/time/zone-store";
import { enabledSources } from "../memory/units/sources";
import { transcripts, turnsWithDeletedTwin } from "../memory/units/unit-words";
import { payments } from "../payments/backend";
import type { Payment, PaymentsBackend } from "../payments/contract";
import type { EventFilter } from "../records/registered-agent";
import type { Stay } from "../voice-server/voice-server-places";
import { visits } from "../voice-server/voice-server-places";
import {
  readStore,
  storeFiles,
  WATCH,
  withStore,
} from "../voice-server/voice-store";
import type { ClosedConversation } from "../voice-server/voice-turns";
import { readClosedConversations, turnRef } from "../voice-server/voice-turns";
import type { Matchable } from "./event-match";
import { matcherOf } from "./event-match";

/** The event channels' event names. */
export const PAYMENT_BOOKED = "payment.booked";
export const STAY_ARRIVED = "stay.arrived";
export const CONVERSATION_RECORDED = "conversation.recorded";
export const OWNER_DAY_STARTED = "owner.day_started";
export const OWNER_DAY_CHANNEL_NAME = "owner_day";

// Event channels: what a wait's `channels` may name besides a message app, each read by the agent service only for the waits
// that name it (`pollChannels`), and what a filter matches: one shape for every event (`Matchable`), so one matcher
// (`matcherOf`, `event-match.ts`) decides.

/** Whether an event came at or after the instant `since`: by its own instant when known, else by its local day against `since`'s. */
export const isOnOrAfter = (e: { at?: string; day?: string }, since: string) =>
  e.at ? e.at >= since : (e.day ?? "") >= localDate(since);

/** One event a channel read: its id, its instant when known, its local day, what a filter sees, and what a wake hands. */
export interface ChannelEvent {
  at?: string;
  day: string;
  eventId: string;
  matchable: Matchable;
  /** A payment's payee as the bank names it, whole: read on the Mac to see a card paid (`host/owner-requests/done-seen.ts`), never handed to an agent. */
  payee?: string;
  payload: Record<string, unknown>;
  /**
   * What a matter cites and its agent opens, when that isn't the event's id: a conversation's first turn. It was the id
   * until 23 Dec 2026, so who remembers it heard that conversation. Those checks (`isNew`, `canMatchWatch`, `pollChannels`)
   * can go once every install has run this for `VOICE_BACK`.
   */
  ref?: string;
}

export interface EventChannel {
  /** What the agent tool server says of it, after its name and quantities. */
  about: string;
  /** How often it is read while a wait names it. */
  beat: number;
  /** Why it cannot be read now, or null. */
  block: () => string | null;
  /** The event it queues. */
  event:
    | typeof CONVERSATION_RECORDED
    | typeof OWNER_DAY_STARTED
    | typeof PAYMENT_BOOKED
    | typeof STAY_ARRIVED;
  /** Whether its events say who was on them (`Matchable.people`): only then may a filter on it take `person`. */
  hasPeople: boolean;
  /** Whether its events hold a point (`Matchable.point`): only then may a filter on it take coordinates. */
  hasPoint: boolean;
  /** Whether it records all day (the lifelog): a filter on it must narrow by `person`, `text_matches` or a window, else it is refused as too wide. */
  isBusy: boolean;
  name: string;
  /** The quantities its events hold, by name. */
  quantities: string[];
  /** Its events over its look-back to `now`, given the open waits' filters that name it, who people are and his deletions, read as it hands them (`deletionsNow` by default); throws when it cannot be read. */
  read: (
    now: number,
    filters?: EventFilter[],
    people?: People,
    hiddenOf?: () => Deletions
  ) => Promise<ChannelEvent[]>;
}

const PAYMENTS_OFF = "payments are off in his settings";
/** A read of the money app that takes longer fails, so the agent service's tick goes on. */
const READ_WITHIN_MS = 20_000;
/** How many days back a read of payments looks: a statement imported late still wakes. */
const PAYMENTS_BACK_DAYS = 35;
/** How long a reader that sees the channels again each read keeps an id it already handled: past the longest
 * look-back (payments') and a day of zones. */
export const SEEN_FOR = (PAYMENTS_BACK_DAYS + 1) * DAY;

/** A bank's own account-name field, which names the payee when the merchant is a shop's name ("SHOP (A/C Name: SHOP CO.,LTD.)"). */
const ACCOUNT_NAME = /\bA\/C Name:/i;

/**
 * Who a payment went to, as its bank line names it: its account-name field when the bank gives one, its own brackets
 * kept ("North (UK) Services Ltd"), to the bracket that closes the one it sits in; else the whole line. A field given
 * blank, or one whose bracket never closes, names no one: its end is not known.
 */
const payeeOf = (merchant: string) => {
  const field = ACCOUNT_NAME.exec(merchant);
  if (!field) {
    return merchant;
  }
  let open = 0;
  for (const ch of merchant.slice(0, field.index)) {
    open = Math.max(0, open + (ch === "(" ? 1 : 0) - (ch === ")" ? 1 : 0));
  }
  let depth = 0;
  let name = "";
  for (const ch of merchant.slice(field.index + field[0].length)) {
    depth += ch === "(" ? 1 : 0;
    depth -= ch === ")" ? 1 : 0;
    if (depth < 0) {
      return name.trim();
    }
    name += ch;
  }
  return open > 0 ? "" : name.trim();
};

/**
 * A payment as an event: money out or in by its sign, as `<currency>_out` or `_in` in its own currency (`thb_out`, what a
 * card's look matches, `host/owner-requests/done-seen.ts`) and in EUR (`eur_out`, what a wait may name), its words to match, its facts
 * (never the merchant or note).
 */
function paymentEventOf(p: Payment): ChannelEvent {
  const at = p.paidAt ? iso(Date.parse(p.paidAt)) : undefined;
  const day = paymentDayOf(p);
  const id = `payments:${p.id}`;
  const way = p.amount < 0 ? "out" : "in";
  const quantities = {
    [`${p.currency.toLowerCase()}_${way}`]: Math.abs(p.amount),
    [`eur_${way}`]: Math.abs(p.eur),
  };
  const { category, merchant, note } = paymentWordsOf(p);
  return {
    ...(at ? { at } : {}),
    day,
    eventId: id,
    matchable: {
      ...(at ? { at } : {}),
      channel: "payments",
      isNamedOnly: true,
      quantities,
      text: [merchant, category, note].filter(Boolean).join("\n"),
    },
    payee: payeeOf(p.merchant),
    payload: {
      amount: p.amount,
      at: at ?? null,
      category: p.category,
      currency: p.currency,
      day,
      id,
      source: "payments",
      spending: p.spending,
      ...quantities,
    },
  };
}

/** The payments channel over `backend` (none: payments are off): each payment booked in the last `PAYMENTS_BACK_DAYS`. */
export const paymentsChannelOf = (
  backend: () => PaymentsBackend | undefined
): EventChannel => ({
  about:
    "`text_matches` tests the merchant, the category and his note; read one with `read_payments` on its `day`",
  beat: 5 * MIN,
  block: () => (backend() ? null : PAYMENTS_OFF),
  event: PAYMENT_BOOKED,
  hasPeople: false,
  hasPoint: false,
  isBusy: false,
  name: "payments",
  quantities: ["eur_out", "eur_in"],
  read: async (now) => {
    const b = backend();
    if (!b) {
      throw new Error(PAYMENTS_OFF);
    }
    const to = localDate(iso(now));
    const list = await b.between(daysBefore(to, PAYMENTS_BACK_DAYS), to, {
      timeoutMs: READ_WITHIN_MS,
    });
    return list.map(paymentEventOf);
  },
});

/** How far back a read of stays looks. */
const PLACES_BACK = 48 * HOUR;
/** A read of stays that takes longer fails, so a hanging voice server never holds the agent service's tick (read at every poll). */
const PLACES_READ_WITHIN_S = 10;

/**
 * A stay as an arrival: when, and where (its point as the voice server gives it), never the place's name (Apple's short name of a
 * fix: a third party's words, and it can be a neighbour's); the name is only tested, in Life's own line.
 */
function arrivalOf(s: Stay): ChannelEvent {
  const at = iso(Date.parse(s.arrivedAt));
  const id = `places:${s.arrivedAt}/arrived`;
  const point = { latitude: s.latitude, longitude: s.longitude };
  return {
    at,
    day: localDate(at),
    eventId: id,
    matchable: {
      at,
      channel: "places",
      isNamedOnly: true,
      point,
      text: s.place ? `arrived ${s.place}` : "arrived",
    },
    payload: {
      arrivedAt: s.arrivedAt,
      at,
      id,
      source: "places",
      what: "arrived",
      ...point,
    },
  };
}

/**
 * The places channel over the voice server's stays (`read`): each stay that began within the last `PLACES_BACK` is one arrival. A
 * stay that began before it is none: the voice server reads points from its own window, so such a stay's `arrivedAt` is cut at
 * the read's edge and moves at every poll.
 * ponytail: extra wakes for one real arrival are normal: the voice server lists a stay once an iOS visit arrives or two fixes in a
 * row lie there (5 to 10 minutes after he arrives while the pendant is connected, else when iOS delivers its visit); an
 * iOS visit that comes in after the fixes moves `arrivedAt` earlier, and a drift fix more than 150 m away splits one stay
 * in two: each gives one more arrival (an extra wake, never a miss; an agent is woken by events at most once per 10
 * minutes after its last turn). The upgrade: an id the voice server gives a stay.
 */
export const placesChannelOf = (
  read: (
    q: { from: string; to: string },
    timeoutS: number
  ) => Promise<Stay[]> = visits
): EventChannel => ({
  about:
    "each arrival at a place (`stay.arrived`), a few minutes after he gets there: name the place by `latitude`, `longitude` and `radius_m` (100 by default) as `read_places_visited` gives them (`radius_m` sized to the place and how he arrives), or by `text_matches` on `arrived <place>`; read it with `read_places_visited` at its `at`. Departures are not events yet",
  // Every poll (the agent service's 30 seconds), only while a wait names it.
  beat: 0,
  // The voice server is Life's own service on the Mac: a failing read is the poll's "could not be read" line.
  block: () => null,
  event: STAY_ARRIVED,
  hasPeople: false,
  hasPoint: true,
  isBusy: false,
  name: "places",
  quantities: [],
  read: async (now) => {
    const from = now - PLACES_BACK;
    const stays = await read(
      { from: iso(from), to: iso(now) },
      PLACES_READ_WITHIN_S
    );
    return stays.filter((s) => Date.parse(s.arrivedAt) >= from).map(arrivalOf);
  },
});

// The lifelog as an event channel (`conversation.recorded`, his yes of 4 Dec 2026): one event per recorded
// conversation once the voice server closed it (the contract's `closed`, never a timing rule of Life's), read from the
// watcher's own store. Facts only: its id, span, who was on it and its first turn's ref. Its words are fetched from the
// voice server on the Mac only while a wait on it names `text_matches`, only for a conversation that already passes
// that filter's other keys, once per conversation, and only tested.

/** How far back a read of conversations looks: one the voice server closes late (a pendant synced late) still wakes. */
const VOICE_BACK = 48 * HOUR;

const VOICE_OFF = "the lifelog is off";

/** Each conversation's turns' words, by `id@end`: fetched once per conversation as it stands (late audio that reopens it is a new key). */
type WordsRead = Map<string, { text: string; turn: string }[]>;

/** The surviving turns of `c` after `hidden` (direct turn, twin, unit or episode deletions); none when all turns are gone. */
function leftOf(
  c: ClosedConversation,
  hidden: Deletions,
  scope: ReturnType<typeof voiceDeletionScopeOf>
): ClosedConversation | undefined {
  const turns = c.turns.filter(
    (t) =>
      !isVoiceTurnDeleted(
        {
          at: t.at,
          conversationId: c.id,
          jobId: t.jobId,
          turnIndex: t.turnIndex,
        },
        hidden,
        scope
      )
  );
  const [first] = turns;
  if (!first) {
    return undefined;
  }
  if (turns.length === c.turns.length) {
    return c;
  }
  const endAt = turns.reduce(
    (latest, t) => ((t.end ?? t.at) > latest ? (t.end ?? t.at) : latest),
    first.at
  );
  return { ...c, endAt, startAt: first.at, turns };
}

/** The words of `c`, from the cache or the voice server, with what is hidden from its reader once they are read applied again (`deletedWordsOf`). */
async function readChannelWords(
  c: ClosedConversation,
  originalEndAt: string,
  readWords: typeof transcripts,
  wordsRead: WordsRead,
  hiddenOf: () => Deletions
) {
  const key = `${c.id}@${originalEndAt}`;
  let said = wordsRead.get(key);
  if (!said) {
    const jobs = await readWords(c.turns);
    said = c.turns.map((t) => ({
      text: jobs.get(t.jobId)?.[t.turnIndex]?.text ?? "",
      turn: `${t.jobId}:${t.turnIndex}`,
    }));
    wordsRead.set(key, said);
  }
  const kept = new Set(c.turns.map((t) => `${t.jobId}:${t.turnIndex}`));
  const hidden = hiddenOf();
  const twinDeleted = turnsWithDeletedTwin(
    c.turns.map((t) => t.jobId),
    hidden
  );
  return said
    .filter((t) => kept.has(t.turn))
    .map((t) =>
      twinDeleted.has(t.turn) ? "" : deletedWordsOf(t.turn, t.text, hidden)
    )
    .filter(Boolean)
    .join("\n");
}

/** Keeps only the words of the conversations this read holds: the cache is at most the look-back's. */
const keepOnly = (wordsRead: WordsRead, closed: ClosedConversation[]) => {
  const held = new Set(closed.map((c) => `${c.id}@${c.endAt}`));
  for (const key of wordsRead.keys()) {
    if (!held.has(key)) {
      wordsRead.delete(key);
    }
  }
};

/**
 * A closed conversation as an event. Its id is its first turn's ref, which a regrouped conversation keeps, and where it
 * ended: one whose end moved after it closed is new to who was already woken by it.
 */
async function readRecordedChannelEvent(
  c: ClosedConversation,
  originalEndAt: string,
  people: People | undefined,
  texted: EventFilter[],
  words: (c: ClosedConversation) => Promise<string>
): Promise<ChannelEvent> {
  const [first] = c.turns;
  if (!first) {
    throw new Error(`closed conversation ${c.id} has no turns`);
  }
  const turn = turnRef(first.jobId, first.turnIndex, first.at);
  const on = [
    ...new Set(
      c.turns.flatMap((t) =>
        t.owner || !people
          ? []
          : (voicePersonOf(people.resolve, t.personId, t.name) ?? [])
      )
    ),
  ];
  const matchable = {
    at: c.startAt,
    channel: "voice",
    isNamedOnly: true,
    people: on,
    until: c.endAt,
  };
  // Words only for a filter whose other keys pass: never fetched for a conversation no wait could want.
  const isWanted = texted.some((f) =>
    matcherOf({ ...f, text_matches: undefined }, people)?.(matchable)
  );
  return {
    at: c.endAt,
    day: localDate(c.endAt),
    eventId: `${turn}..${originalEndAt}`,
    matchable: isWanted ? { ...matchable, text: await words(c) } : matchable,
    payload: {
      at: c.startAt,
      id: c.id,
      people: on,
      source: "voice",
      turn,
      until: c.endAt,
    },
    ref: turn,
  };
}

/** The lifelog channel over the watcher's store in `watchDir`, its words read by `readWords`. */
export const voiceChannelOf = (
  watchDir = WATCH,
  readWords = transcripts
): EventChannel => {
  const wordsRead: WordsRead = new Map();
  return {
    about:
      "a recorded conversation, once the voice server closes it (`conversation.recorded`, minutes after it ends): name `person` (someone on it), `text_matches` (tested on its words, never handed) or a window (`after`, `before`): a bare filter is refused as too wide. `conversation.recorded` gives the first turn (`turn`), span and people; it comes again, same `turn`, each time its end moves (a different `until`). `fetch` opens a turn ref, with optional `at` and `until` for a cut. `read_day` finds existing recordings",
    // Every poll, only while a wait names it: a read of the local store.
    beat: 0,
    block: () =>
      enabledSources().some((s) => s.kind === "voice") ? null : VOICE_OFF,
    event: CONVERSATION_RECORDED,
    hasPeople: true,
    hasPoint: false,
    isBusy: true,
    name: "voice",
    quantities: [],
    read: async (now, filters, people, hiddenOf = deletionsNow) => {
      if (!existsSync(storeFiles(watchDir).file)) {
        return [];
      }
      const closed = await withStore(
        (store) =>
          readClosedConversations(store, iso(now - VOICE_BACK), iso(now)),
        () => readStore(watchDir)
      );
      keepOnly(wordsRead, closed);
      const hidden = hiddenOf();
      const scope = voiceDeletionScopeOf(hidden);
      const texted = (filters ?? []).filter((f) => f.text_matches);
      const events: ChannelEvent[] = [];
      for (const c of closed) {
        const left = leftOf(c, hidden, scope);
        if (!left) {
          continue;
        }
        const e = await readRecordedChannelEvent(
          left,
          c.endAt,
          people,
          texted,
          (x) => readChannelWords(x, c.endAt, readWords, wordsRead, hiddenOf)
        );
        events.push(e);
      }
      return events;
    },
  };
};

/**
 * The owner's day channel (`owner.day_started`, owner ruling 25 Dec 2026): emits once per day when his day begins
 * (app open or ask after a night's rest, read from the stored cursor without advancing it).
 */
export const ownerDayChannelOf = (
  readDay: () => { began: string; seen: string } | undefined
): EventChannel => ({
  about:
    "when his day begins (`owner.day_started`: first app open or ask after a rest, never at night)",
  beat: 0,
  block: () => null,
  event: OWNER_DAY_STARTED,
  hasPeople: false,
  hasPoint: false,
  isBusy: false,
  name: OWNER_DAY_CHANNEL_NAME,
  quantities: [],
  read: () => {
    const day = readDay();
    if (!day) {
      return Promise.resolve([]);
    }
    const at = iso(Date.parse(day.began));
    const local = localDate(at);
    const id = `${OWNER_DAY_CHANNEL_NAME}:${at}`;
    return Promise.resolve([
      {
        at,
        day: local,
        eventId: id,
        matchable: {
          at,
          channel: OWNER_DAY_CHANNEL_NAME,
          isNamedOnly: true,
          text: "day started",
        },
        payload: {
          at,
          day: local,
          id,
          source: OWNER_DAY_CHANNEL_NAME,
          what: "day_started",
        },
      },
    ]);
  },
});

export const EVENT_CHANNELS = [
  paymentsChannelOf(payments),
  placesChannelOf(),
  voiceChannelOf(),
];
