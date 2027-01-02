import { newestDays, within } from "../../core/lists";
import { redact } from "../../core/redact";
import { ClosenessLevel } from "../../records/closeness-line";
import type { CommunicationStyleLine } from "../../records/communication-style";
import type { SituationPart } from "../../records/situation";
import type { Unit } from "../../records/unit";
import { contactKeyOf } from "../../sources/contacts/contacts";
import type { Party, PictureIndex } from "../identity/party";
import { OWNER } from "../identity/read-truth";
import type { MatterRow } from "../needs-owner/matter-list";
import type { OpenRequestForOwner } from "../needs-owner/owner-request-model";
import { closerOf } from "../people/closeness";
import type { DetailLine } from "../people/details";
import { nextBirthday } from "../people/details";
import { exchangesOf } from "../people/exchanges";
import { isWithThemAlone, readPersonUnitFiles } from "../people/person-units";
import type { Reach } from "../people/reach";
import type { People } from "../people/read-people";
import type { ReadPartRef } from "../refs/read-part";
import { NEXT_READS, PART_CHARS, readPartRefOf } from "../refs/read-part";
import { deepLinkOf } from "../refs/refs";
import { localDate } from "../time/zone-store";
import { chatOpenUrlOf, kindOf, sourceOf } from "../units/sources";
import { unitLines } from "../units/unit-lines";

// A person's or an organization's read as data (`read_people_and_organizations`, the People tab): the list, ordered by
// closeness, and one of them `now`, bounded like every part. `person()` (`read-person-page.ts`) gathers; this shapes.

/** A matter row as the readers give it now (`matterRowsNowOf`, host): with its open checks that block him and `needsYou`. */
export type MatterRowNow = MatterRow & {
  agent?: string;
  deepLink?: string;
  pendingOwnerRequestCount: number;
  needsYou: boolean;
};

/** What a person read is handed, read now by host: the matter rows and his open checks as `read_pending_owner_requests` gives them, each read once. */
export interface OpenNow {
  matters: MatterRowNow[];
  requestsForOwner: OpenRequestForOwner[];
}

/** Someone on the list: the party, how close (none until judged), their last exchange with him, and whether anything with them needs him. */
export type PersonRow = Party & {
  deepLink?: string;
  lastExchangeAt?: string;
  level?: ClosenessLevel;
  levels?: { personal: ClosenessLevel; work: ClosenessLevel };
  needsYou: boolean;
};

/** Whether a matter row has `ref` among its people, in any role. */
export const isIn = (row: Pick<MatterRow, "people">, ref: string) =>
  Object.values(row.people ?? {}).some((list) =>
    list.some((p) => p.ref === ref)
  );

/** What the list and `now` know of one ref: its level and its last exchange, read once by the caller. */
export interface Standing {
  lastExchangeAt: (ref: string) => string | undefined;
  levelOf: (
    ref: string
  ) => { personal: ClosenessLevel; work: ClosenessLevel } | undefined;
}

/** A party as a list row: its closer level, its last exchange, and whether anything with them needs him: a running matter of theirs that does, or an open check about them on no matter (`hasAsk`, `requestsWithoutMatterByPartyOf`). Pure. */
export const rowOf = (
  party: Party,
  standing: Standing,
  matters: readonly MatterRowNow[],
  hasAsk = false
): PersonRow => {
  const l = standing.levelOf(party.ref);
  const last = standing.lastExchangeAt(party.ref);
  const deepLink = deepLinkOf(party.ref);
  return {
    ...party,
    ...(typeof deepLink === "string" && deepLink !== "" ? { deepLink } : {}),
    ...(typeof last === "string" && last !== ""
      ? { lastExchangeAt: last }
      : {}),
    ...(l ? { level: closerOf(l), levels: l } : {}),
    needsYou: hasAsk || matters.some((m) => m.needsYou && isIn(m, party.ref)),
  };
};

/** The rank of a row: its level by `ClosenessLevel.options`, someone not judged yet after all four. */
const rankOf = (r: PersonRow) =>
  r.level
    ? ClosenessLevel.options.indexOf(r.level)
    : ClosenessLevel.options.length;

/** The list: by level (inner, regular, acquaintance, faded, then not judged), inside a level the newest exchange first, then by name. Pure. */
export const peopleListOf = (rows: PersonRow[]) =>
  rows.toSorted(
    (a, b) =>
      rankOf(a) - rankOf(b) ||
      (b.lastExchangeAt ?? "").localeCompare(a.lastExchangeAt ?? "") ||
      a.name.localeCompare(b.name)
  );

/** A detail as `now` gives it: a birthday with its next date, the days left and the age then; an account reach had no room for (`reach`). */
export type DetailNow = Omit<DetailLine, "from"> & {
  from: DetailLine["from"] | "reach";
  next?: ReturnType<typeof nextBirthday>;
};

/** Reach's room in `now`: what does not fit goes to `details`. */
const REACH_CHARS = PART_CHARS / 3;

/** Reach within `REACH_CHARS`, app by app, each app's accounts newest first; `left`, the accounts that did not fit. Pure. */
function reachWithin(all: Reach[]) {
  let used = 0;
  const left: { handle: string; label: string }[] = [];
  const reach = all.flatMap((r) => {
    const accounts = r.accounts.filter((a) => {
      used += JSON.stringify(a).length + 1;
      if (used > REACH_CHARS) {
        left.push({ handle: a.handle, label: r.label });
      }
      return used <= REACH_CHARS;
    });
    return accounts.length > 0 ? [{ ...r, accounts }] : [];
  });
  return { left, reach };
}

/**
 * The `reach` part's page, built and measured as it is sent (`{ reach, next }`): every account from the `skip`th on
 * (apps in order, each app's accounts newest first), as many as keep it within `PART_CHARS`, at least one; `next`, the
 * ref of the following page, absent on the last. A first account too big alone loses the end of its title (the optional
 * display text), never its handle or link. Pure. ponytail: each size is measured afresh, quadratic in a page's accounts.
 */
export function reachPageOf(all: Reach[], skip: number, subject: string) {
  const flat = all.flatMap((r, app) =>
    r.accounts.map((account) => ({ account, app }))
  );
  const pageOf = (count: number, cut = 0) => {
    const taken = flat.slice(skip, skip + count).map((x, i) => ({
      ...x,
      account:
        i === 0 && cut > 0
          ? {
              ...x.account,
              title:
                Array.from(x.account.title ?? "")
                  .slice(0, -cut)
                  .join("") || undefined,
            }
          : x.account,
    }));
    const reach = [...Map.groupBy(taken, (x) => x.app)].flatMap(
      ([app, list]) => {
        const base = all[app];
        return base ? [{ ...base, accounts: list.map((x) => x.account) }] : [];
      }
    );
    return skip + count < flat.length
      ? {
          next: readPartRefOf({
            part: "reach",
            span: String(skip + count),
            subject,
          }),
          reach,
        }
      : { reach };
  };
  const size = (x: unknown) => JSON.stringify(x).length;
  let n = 1;
  while (skip + n < flat.length && size(pageOf(n + 1)) <= PART_CHARS) {
    n += 1;
  }
  // Cut the title by what the page is over (whole characters, never half a pair), measured again after each cut: an
  // escaped character can weigh more than one. A page over with no title left is as small as it gets.
  let trim = 0;
  let page = pageOf(n);
  while (
    size(page) > PART_CHARS &&
    (page.reach[0]?.accounts[0]?.title ?? "") !== ""
  ) {
    trim += size(page) - PART_CHARS;
    page = pageOf(n, trim);
  }
  return page;
}

/** A part that holds something, as `now` offers it: the ref `fetch` opens and its first sentence. */
export interface KnownPart {
  first: string;
  part: string;
  ref: string;
}

/** Someone at an organization, his word in its entry: their party, role, and the year or day they left. */
export interface Member {
  party: Party;
  role: string;
  until?: number | string;
}

/** What `personNowOf` is made from, read by `person()`. */
export interface NowInputs {
  communicationStyle: CommunicationStyleLine[];
  /** The style's digest a draft to them carries (`styleDigest`), or that it is being made; none read, none shown. */
  communicationStyleState?: { digest: string } | { state: "being made" };
  details: DetailLine[];
  episodes: { month: string; titles: string[] }[];
  knows: KnownPart[];
  /** The running matters with them, ranked (`read_matters`' order). */
  matters: MatterRowNow[];
  organization?: { domains: string[]; people: Member[] };
  /** The pictures he can pick from for them (`pictureChoicesOf`: one per source); the one in use is the row's `picture`. */
  pictures: PictureIndex[string];
  reach: Reach[];
  /** His open checks about them on no matter (`requestsWithoutMatterByPartyOf`), as `read_pending_owner_requests` gives them, in its order. */
  requestsForOwner: OpenRequestForOwner[];
  row: PersonRow;
  situation: SituationPart[];
  today: string;
}

/**
 * `now`'s lists in the order they keep their room: what doesn't fit is cut from each one's end (episodes the oldest
 * months, matters the least pressing), and `more` counts what each lost (`requestsForOwner`: `read_pending_owner_requests`; `open`: `read_matters`
 * with them; `episodes`: the `evidence` part). Reach is not among them: it keeps to its own room (`reachWithin`), the accounts it
 * has no room for given in `details`. Nor is the situation: what is true now has no length limit, so it is given whole, on top.
 */
const KEPT_FIRST = [
  "details",
  "requestsForOwner",
  "knows",
  "open",
  "communicationStyle",
  "people",
  "domains",
  "episodes",
] as const;

/**
 * Someone's `now`, as data: their row, reach, details (a birthday dated; a phone or mail reach already opens is left
 * out; a work or family line with whom it names), the pictures he can pick from, how each writes to the other, what their time together was about, their situation, the parts Life holds
 * (`knows`), an organization's domains and people, his open checks about them on no matter, and their open matters, ranked, those that need him first (a large passive group matter must not crowd out his ask). The whole answer serialized stays
 * within `chars` (`PART_CHARS`, less what wraps it), the situation aside: its lists are cut by `KEPT_FIRST`. Pure.
 */
export function personNowOf(i: NowInputs, chars = PART_CHARS) {
  const keyOf = (h: string) => contactKeyOf(h) ?? h;
  const { left, reach } = reachWithin(i.reach);
  const reached = new Set(
    reach.flatMap((r) => r.accounts.map((a) => keyOf(a.handle)))
  );
  const held = new Set(i.details.map((d) => keyOf(d.text)));
  const details: DetailNow[] = [
    ...i.details.filter(
      (d) => d.kind !== "handles" || !reached.has(keyOf(d.text))
    ),
    // An account reach had no room for: a handle here.
    ...left
      .filter((a) => !held.has(keyOf(a.handle)))
      .map((a) => ({
        from: "reach" as const,
        kind: "handles" as const,
        text: `${a.label}: ${a.handle}`,
      })),
  ].map((d) =>
    d.kind === "birthday" ? { ...d, next: nextBirthday(d.text, i.today) } : d
  );
  const full = {
    ...i.row,
    communicationStyle: i.communicationStyle,
    ...(i.communicationStyleState && {
      communicationStyleState: i.communicationStyleState,
    }),
    requestsForOwner: i.requestsForOwner,
    details,
    episodes: i.episodes,
    knows: i.knows,
    open: i.matters.toSorted((a, b) => Number(b.needsYou) - Number(a.needsYou)),
    ...i.organization,
    pictures: i.pictures,
    // Accounts reach had no room for are in `details`, cut there too: all of them, paged, are the `reach` part.
    ...(left.length > 0
      ? { moreReach: readPartRefOf({ part: "reach", subject: i.row.ref }) }
      : {}),
    reach,
    situation: i.situation,
  };
  const lists = KEPT_FIRST.filter((k) => k in full);
  const sizeOf = (x: unknown) => JSON.stringify(x).length + 1;
  const bare = Object.fromEntries(lists.map((k) => [k, []]));
  // The room left once everything but the lists, and `more` at its largest, is counted.
  let room =
    chars -
    sizeOf({
      ...full,
      ...bare,
      situation: [],
      more: Object.fromEntries(lists.map((k) => [k, 99_999])),
    });
  const more: Record<string, number> = {};
  const take = <T>(key: string, list: T[]): T[] => {
    const fit = within(list, room, sizeOf);
    room -= fit.reduce((n: number, x) => n + sizeOf(x), 0);
    if (fit.length < list.length) {
      more[key] = list.length - fit.length;
    }
    return fit;
  };
  const keptDetails = take("details", full.details);
  const requestsForOwner = take("requestsForOwner", full.requestsForOwner);
  const knows = take("knows", full.knows);
  const open = take("open", full.open);
  const communicationStyle = take(
    "communicationStyle",
    full.communicationStyle
  );
  const people =
    "people" in full && Array.isArray(full.people)
      ? take("people", full.people)
      : undefined;
  const domains =
    "domains" in full && Array.isArray(full.domains)
      ? take("domains", full.domains)
      : undefined;
  const episodes = take("episodes", full.episodes);
  return {
    ...full,
    communicationStyle,
    details: keptDetails,
    ...(domains !== undefined ? { domains } : {}),
    episodes,
    knows,
    open,
    ...(people !== undefined ? { people } : {}),
    requestsForOwner,
    ...(Object.keys(more).length > 0 ? { more } : {}),
  };
}

const SENTENCE = /^(.+?[.!?])(?:\s|$)/;
const LEAD = /^(?:[-*]\s+|#+\s*)/;

/** A part's first sentence: its first line of prose (no heading, no note in brackets, no label ending in a colon), up to its first stop. None when it holds none. */
export function firstSentenceOf(lines: string[]) {
  const line = lines
    .flatMap((l) => l.split("\n"))
    .map((l) => l.trim())
    .find(
      (l) =>
        l !== "" &&
        !l.startsWith("#") &&
        !l.startsWith("(") &&
        !l.startsWith("---") &&
        !l.endsWith(":")
    );
  const text = line?.replace(LEAD, "");
  return typeof text === "string" && text !== ""
    ? (SENTENCE.exec(text)?.[1] ?? text).slice(0, 300)
    : undefined;
}

/** `knows` from the reads `now` offers: each part that holds something, its ref and the first sentence of its content (its next reads left out). */
export const knowsOf = (
  reads: { ref: ReadPartRef }[],
  linesOf: (part: string) => string[]
): KnownPart[] =>
  reads.flatMap(({ ref }) => {
    const lines = linesOf(ref.part);
    const navigation = lines.indexOf(NEXT_READS);
    const first = firstSentenceOf(
      navigation === -1 ? lines : lines.slice(0, navigation)
    );
    return typeof first === "string" && first !== ""
      ? [{ first, part: ref.part, ref: readPartRefOf(ref) }]
      : [];
  });

/** One exchange of `latest`: where, when it started, the link that opens its chat, and its lines, his and theirs. */
export interface LatestExchange {
  at: string;
  channel: string;
  lines: { by: "him" | "them"; text: string }[];
  open?: { lands: "chat"; url: string };
}

/** A conversation in person, as `latest` lists it: when, what it was about, and the unit `fetch` opens. */
export interface LatestHeard {
  at: string;
  channel: "voice";
  summary: string;
  unit: string;
}

/** How many exchanges a page of `latest` holds (whole days: the last day may add some). */
const LATEST = 5;
/** How many of their units one round reads from the index. */
const LATEST_ROUND = 20;
/** A line of `latest` is cut here: the whole message is in `read_chat_history`. */
const LATEST_LINE = 500;

/**
 * A unit of theirs as `latest` items: a conversation in person as one, a 1:1 chat-day or mail thread as its exchanges;
 * none for a group's, or for a thread another wrote in (the index leaves out a mail's senders no one knows): every
 * other writer must read as `ref`.
 */
function readLatestPersonExchanges(
  u: Unit,
  direct: boolean,
  ref: string,
  people: People
): (LatestExchange | LatestHeard)[] {
  if (kindOf(u.source) === "voice") {
    return [
      {
        at: u.start,
        channel: "voice",
        summary: u.summary ?? u.title,
        unit: u.id,
      },
    ];
  }
  if (!direct) {
    return [];
  }
  const messages = unitLines(u, people)?.built.messages ?? [];
  const senders = messages.filter((m) => !m.fromMe).map((m) => m.sender);
  const held = {
    chat: u.key,
    chatName: u.title === u.key ? null : u.title,
    senders,
    source: u.source,
  };
  if (!isWithThemAlone(held, ref, people)) {
    return [];
  }
  const url = chatOpenUrlOf(u.source, [
    sourceOf(u.source).handleOf?.(u.key),
    senders[0],
  ]);
  return exchangesOf(messages).flatMap((exchange) => {
    const first = exchange[0];
    if (!first) {
      return [];
    }
    return [
      {
        at: first.at,
        channel: u.source,
        lines: exchange.map((m) => ({
          by: m.fromMe ? ("him" as const) : ("them" as const),
          text: redact(m.text).slice(0, LATEST_LINE),
        })),
        ...(typeof url === "string" && url !== ""
          ? { open: { lands: "chat" as const, url } }
          : {}),
      },
    ];
  });
}

/**
 * `latest`: their newest exchanges with him, newest first, five a page by whole days (`before` a day pages back):
 * each one-to-one chat-day and mail thread read from its source and cut where talk paused (`exchangesOf`); a
 * conversation in person as one item. Read through their units (`readPersonUnitFiles`), a round of days at a time,
 * never a source whole.
 */
export function readLatest(
  ref: string,
  before: string | undefined,
  people: People
) {
  return Promise.try(() => {
    const items: (LatestExchange | LatestHeard)[] = [];
    let day = before;
    let more = true;
    while (more && items.length <= LATEST) {
      const { listed, units } = readPersonUnitFiles([ref], {
        before: day,
        count: LATEST_ROUND,
        kinds: ["chat", "mail", "voice"],
      });
      more = listed.length > 0;
      day = listed.at(-1)?.date;
      const round = units.map(({ direct, unit }) =>
        readLatestPersonExchanges(unit, direct, ref, people)
      );
      items.push(...round.flat());
    }
    const { next, taken } = newestDays(
      items.toSorted((a, b) => b.at.localeCompare(a.at)),
      (x) => localDate(x.at),
      LATEST
    );
    const oldest = taken.at(-1);
    const nextBefore =
      next ?? (more && oldest ? localDate(oldest.at) : undefined);
    return {
      latest: taken,
      ...(typeof nextBefore === "string" && nextBefore !== ""
        ? { nextBefore }
        : {}),
    };
  });
}

/** The owner is never on his own list of people. */
export const isOnTheList = (ref: string) => ref !== OWNER;
