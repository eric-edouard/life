import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { daysBefore, HOUR, iso, MIN } from "../core/clock";
import { digest } from "../core/hash";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import { webFetch } from "../core/web-fetch";
import { paymentDayOf, paymentWordsOf } from "../memory/payments";
import { localDate } from "../memory/zones";
import { payments } from "../payments/backend";
import type { Payment, PaymentsBackend } from "../payments/contract";
import type { EventFilter } from "../records/registered-agent";
import { type Stay, visits } from "../sources/voice-server";

// Event channels: what a wait's `channels` may name besides a message app, each read by the desk only for the waits
// that name it (`pollChannels`), and what a filter matches: one shape for every event (`Matchable`), so one matcher
// (`matcherOf`, `events.ts`) decides.

/**
 * An event as a filter sees it: a message, a call or a channel's event, each adapted where it is read. Its rules,
 * written once (`matcherOf`): no `fromMe` counts as not his, so `from_me: false` passes it and `from_me: true` does
 * not; a `chat`, `account`, `isGroup`, `people`, `text`, quantity or `point` an event cannot answer matches nothing (a
 * call has no text, a payment no chat, people or point, a chat no account, mail and the bridged networks no `isGroup`). An event channel's event is matched only by a filter whose `channels` names it. The text is only
 * tested: an event never carries it.
 */
export interface Matchable {
  /** A mail's: the address of his account it reached (`SourceEvent.account`). */
  account?: string;
  channel: string;
  chat?: string;
  fromMe?: boolean;
  /** A chat's, when its source tells by its id (`Descriptor.group`): whether it is a group. */
  isGroup?: boolean;
  /** An event channel's: matched only by a filter whose `channels` names it. */
  isNamedOnly?: boolean;
  people?: string[];
  /** Where it happened: a filter's coordinates match it within their radius. */
  point?: { latitude: number; longitude: number };
  quantities?: Record<string, number>;
  text?: string;
  /** The page or file a watched channel's event is about: a filter's `watch` matches it whole. */
  watch?: string;
}

/** Whether an event came at or after the instant `since`: by its own instant when known, else by its local day against `since`'s. */
export const isOnOrAfter = (e: { at?: string; day?: string }, since: string) =>
  e.at ? e.at >= since : (e.day ?? "") >= localDate(since);

/** One event a channel read: its id, its instant when known, its local day, what a filter sees, and what a wake hands. */
export interface ChannelEvent {
  at?: string;
  day: string;
  eventId: string;
  matchable: Matchable;
  /** A payment's payee as the bank names it, whole: read on the Mac to see a card paid (`host/done-seen.ts`), never handed to an agent. */
  payee?: string;
  payload: Record<string, unknown>;
}

export interface EventChannel {
  /** What the door says of it, after its name and quantities. */
  about: string;
  /** How often it is read while a wait names it. */
  beat: number;
  /** Why it cannot be read now, or null. */
  block: () => string | null;
  /** The event it queues. */
  event: string;
  /** Whether its events hold a point (`Matchable.point`): only then may a filter on it take coordinates. */
  hasPoint: boolean;
  /** Whether each filter on it names what it reads, by `watch` (`Matchable.watch`), and only such a filter may take one. */
  isWatched: boolean;
  name: string;
  /** The quantities its events hold, by name. */
  quantities: string[];
  /** Its events over its look-back to `now`, given the open waits' filters that name it; throws when it cannot be read. */
  read: (
    now: number,
    filters?: EventFilter[],
    memo?: ChannelMemo
  ) => Promise<ChannelEvent[]>;
}

/** What a channel keeps between its reads, in the desk's store (`pollChannels`), so a restart forgets nothing; dropped when no wait names it. */
export interface ChannelMemo {
  read: () => string | undefined;
  save: (value: string) => void;
}

const PAYMENTS_OFF = "payments are off in his settings";
/** A read of the money app that takes longer fails, so the desk's tick goes on. */
const READ_WITHIN_MS = 20_000;
/** How many days back a read of payments looks: a statement imported late still wakes. */
const PAYMENTS_BACK_DAYS = 35;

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
 * card's look matches, `host/done-seen.ts`) and in EUR (`eur_out`, what a wait may name), its words to match, its facts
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
  event: "payment.booked",
  hasPoint: false,
  isWatched: false,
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
/** A read of stays that takes longer fails, so a hanging voice server never holds the desk's tick (read at every poll). */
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
    "each arrival at a place (`stay.arrived`), a few minutes after he gets there: name the place by `latitude`, `longitude` and `radius_m` (100 by default) as `read_places_visited` gives them, or by `text_matches` on `arrived <place>`; read it with `read_places_visited` at its `at`. Departures are not events yet",
  // Every poll (the desk's 30 seconds), only while a wait names it.
  beat: 0,
  // The voice server is Life's own service on the Mac: a failing read is the poll's "could not be read" line.
  block: () => null,
  event: "stay.arrived",
  hasPoint: true,
  isWatched: false,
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

const WEB_ADDRESS = /^https?:\/\/[^\s/]+/i;

/** Whether `watch` names what the pages channel can read: an http(s) address with no login in it, or a file's absolute path. */
export function isWatchable(watch: string) {
  if (!WEB_ADDRESS.test(watch)) {
    return isAbsolute(watch);
  }
  // An address carrying a login would send it: refused, the page must be public.
  const url = URL.parse(watch);
  return Boolean(url && !url.username && !url.password);
}

/** The most of a file a read compares; its size is compared whole. */
const FILE_BYTES = 2_000_000;

/**
 * What a watch reads now, as text: a page's status and text (`webFetch`), or a file's size and its first `FILE_BYTES`
 * (`missing` when there is none, so its making is a change); throws when it cannot be read (a network error, a
 * directory).
 */
export async function readWatched(watch: string) {
  // Privacy: a plain GET of the address a wait watches, from the Mac, no cookie or key (SECURITY.md, "What leaves the
  // Mac"); off: no wait watches a page.
  if (!isAbsolute(watch)) {
    return await webFetch(watch);
  }
  const info = await stat(watch).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") {
      return null;
    }
    throw error;
  });
  if (!info) {
    return "missing";
  }
  if (!info.isFile()) {
    throw new Error(`${watch} is not a file`);
  }
  return `${info.size} bytes\n\n${await Bun.file(watch).slice(0, FILE_BYTES).text()}`;
}

/** A watch whose text has a new digest as an event: what and when, never its text (only tested, by `text_matches`); one per change, a page that changes back included. */
function changeOf(
  watch: string,
  text: string,
  sha: string,
  now: number
): ChannelEvent {
  const at = iso(now);
  const id = `pages:${watch}@${at}`;
  return {
    at,
    day: localDate(at),
    eventId: id,
    matchable: { channel: "pages", isNamedOnly: true, text, watch },
    payload: { at, digest: sha, id, source: "pages", watch },
  };
}

/**
 * The pages channel: each page or file a wait watches, read on its beat, its text's digest compared with the last one
 * kept (the memo, by watch); a different one is a change. A watch's first read is its baseline and wakes nothing, so
 * a watch begins at the read after its wait is set. A watch no wait names any more is dropped from the memo. A watch
 * that fails keeps its last digest, queues nothing and is logged; when every one fails, the read throws (the wakes' "could
 * not be read" line).
 * ponytail: that line is the channel's, so one failing watch beside a healthy one is only logged; per-watch lines if an
 * agent ever misses one.
 * ponytail: a page whose text moves on every load (a clock, a counter) wakes at every beat; `text_matches` on the words
 * awaited narrows it. The upgrade, if one bites: a selector or a pattern the digest is taken over.
 */
export const pagesChannelOf = (
  read: (watch: string) => Promise<string> = readWatched
): EventChannel => ({
  about:
    "a page or a file changed (`watch.changed`): name it whole with `watch`, an http(s) address or a file's absolute path; read every 10 minutes by code, no model, a page's text or a file's size and words compared with the last read (the first read is the baseline); `text_matches` tests the new text; read it yourself",
  beat: 10 * MIN,
  block: () => null,
  event: "watch.changed",
  hasPoint: false,
  isWatched: true,
  name: "pages",
  quantities: [],
  read: async (now, filters, memo) => {
    const last: Record<string, string> = JSON.parse(memo?.read() ?? "{}");
    const watches = [...new Set((filters ?? []).flatMap((f) => f.watch ?? []))];
    const reads = await Promise.allSettled(watches.map(read));
    const kept: Record<string, string> = {};
    const events: ChannelEvent[] = [];
    reads.forEach((r, i) => {
      const watch = watches[i] as string;
      const before = last[watch];
      if (r.status === "rejected") {
        log("desk.runtime", {
          ...errorOf(r.reason),
          ok: false,
          watch,
          what: "pages",
        });
        if (before) {
          kept[watch] = before;
        }
        return;
      }
      const sha = digest("sha256", r.value, 16);
      kept[watch] = sha;
      if (before && before !== sha) {
        events.push(changeOf(watch, r.value, sha, now));
      }
    });
    memo?.save(JSON.stringify(kept));
    const failed = reads.flatMap((r) =>
      r.status === "rejected" ? [r.reason] : []
    );
    if (watches.length > 0 && failed.length === watches.length) {
      throw failed[0];
    }
    return events;
  },
});

export const EVENT_CHANNELS = [
  paymentsChannelOf(payments),
  placesChannelOf(),
  pagesChannelOf(),
];
