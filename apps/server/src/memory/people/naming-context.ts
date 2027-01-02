import { DAY, HOUR, MIN } from "../../core/clock";
import { topKeys } from "../../core/lists";
import { redact } from "../../core/redact";
import type { SourceEvent } from "../../records/source";
import { chatGroups } from "../../records/source";
import { languageNameOf } from "../identity/languages";
import type { Truth } from "../identity/read-truth";
import { OWNER, projectPeopleAndChatsOf } from "../identity/read-truth";
import { holdsName } from "../identity/unit-names";
import { offsetAt, time } from "../time/zone-store";
import { callLine, callWindowsOf } from "../units/call-line";
import { sourceOf } from "../units/sources";
import { messageLine } from "../units/unit-lines";
import { chatPerson, clip, UNKNOWN } from "../units/units";
import type { DetailLine } from "./details";
import type { People } from "./read-people";

// What the voice naming read (`memory/people/voice-naming.ts`) is told about a conversation, made by code from his rules and
// never by a model (docs/glossary.md: calls, possible speaker, naming brief). Pure: the caller reads the data.

/** The calls a naming read is shown: at most this many characters. */
export const CALLS_CHARS = 600;
/** A guess's why (`whyOf`): at most this many characters. */
export const WHY_CHARS = 120;
/** A person's naming brief: at most this many characters. */
export const BRIEF_CHARS = 600;
/** The most people a naming read offers. */
export const POSSIBLE_SPEAKERS = 40;
/** A person heard in person counts as a possible speaker for this long afterwards. */
export const HEARD_WITHIN = 90 * DAY;
/** A call this near a recording is near it: a phone's clock and the pendant's can be minutes apart. */
export const CALL_SLACK = 5 * MIN;
/** The expected company: his one-to-one chats and calls from this long before a conversation to its end. */
const EXPECTED_BEFORE = 6 * HOUR;
/** A one-to-one message this long before a voice starts is a plan to meet: a signal, and what makes a short conversation worth a read. */
export const PLANNED_WITHIN = 2 * HOUR;
/** A likeness this strong is Voice's own bar for "sounds like them" (its `isLikely`). */
export const SOUNDS_LIKE = 0.65;
/** Parts longer than this many lines are excerpted around unnamed voices before calling the model (`excerptPartOf`). */
export const MAX_NAMING_LINES = 200;
/** Context lines kept on each side of a selected turn when excerpting a long part. */
const CONTEXT_WINDOW = 3;

/**
 * His first rule: the phone calls that overlap [from, to), the ones that matter to who is in the room. A picked-up
 * call overlaps when its span does; one with no end seen, or picked up on another device (its end unknown here), when it
 * starts inside; one not picked up never. `people`
 * are the person refs on them (a one-to-one chat's person, else the senders of the calls), `lines` how a model is shown
 * them, in time order, at most `CALLS_CHARS` characters. An agent service wake checks its own call within the supplied chat context.
 */
export function overlappingPhoneCallsOf(
  events: SourceEvent[],
  from: string,
  to: string,
  people: Pick<People, "nameOf" | "resolve">,
  onlyCall?: SourceEvent
) {
  const [start, end] = [Date.parse(from), Date.parse(to)];
  const overlaps = (e: SourceEvent) => {
    const began = Date.parse(e.at);
    if (!e.phoneCall) {
      return false;
    }
    const windows = callWindowsOf(e);
    return windows.length > 0
      ? windows.some(
          (span) => Date.parse(span.at) < end && Date.parse(span.until) > start
        )
      : (e.phoneCall.seconds === undefined ||
          Boolean(e.phoneCall.answeredElsewhere)) &&
          began >= start &&
          began < end;
  };
  const found = [...chatGroups(events).values()].flatMap((chat) => {
    const calls = chat.filter(
      (e) => (!onlyCall || e === onlyCall) && overlaps(e)
    );
    const person = chatPerson(chat, people.resolve);
    const senders = (list: SourceEvent[]) =>
      list
        .filter((e) => !e.fromMe)
        .map((e) => people.resolve(e.sender, e.source));
    // A group call he started carries no one else's sender: the group's senders are who may be on it.
    const refs =
      person?.startsWith("person:") === true
        ? [person]
        : ([senders(calls), senders(chat)].find((s) => s.some(Boolean)) ?? []);
    const who = [
      ...new Set(
        refs.filter(
          (r): r is string => typeof r === "string" && r !== "" && r !== OWNER
        )
      ),
    ];
    return calls.map((call) => ({ at: call.at, call, who }));
  });
  found.sort((a, b) => a.at.localeCompare(b.at));
  const lines: string[] = [];
  let chars = 0;
  for (const { call, who } of found) {
    const names = who.map((r) => people.nameOf(r)).join(", ");
    const line = `${callLine(call)} with ${names || "someone not known"}`;
    if (chars + line.length > CALLS_CHARS) {
      break;
    }
    chars += line.length;
    lines.push(line);
  }
  return { lines, people: [...new Set(found.flatMap((f) => f.who))] };
}

/** The expected company's window of a conversation running from `began` to `ended`, as instants: from `EXPECTED_BEFORE` before it to its end. */
export const expectedWindowOf = (began: string, ended: string) =>
  [Date.parse(began) - EXPECTED_BEFORE, Date.parse(ended)] as const;

/** The last of `events` (one-to-one) that is a message, not a call, in the `PLANNED_WITHIN` up to `at` (ms): a plan to meet. */
export const plannedBeforeOf = (events: readonly SourceEvent[], at: number) =>
  events.findLast((e) => {
    const t = Date.parse(e.at);
    return !e.phoneCall && t >= at - PLANNED_WITHIN && t <= at;
  });

/** Whether one of `events` is a plan to meet (`plannedBeforeOf`). */
export const isPlannedBefore = (events: readonly SourceEvent[], at: number) =>
  Boolean(plannedBeforeOf(events, at));

/**
 * Why a guess is shown, in his words on the card: the most telling signal code found for that voice and person, the
 * event of his calendar first (`calendarGuestsOf`), then the plan for the day (its words), then the message before (its app, time and words), the call, the name said, the
 * sound. Null: none, the model's word alone.
 */
export function whyOf(s: {
  calendar?: string;
  named: boolean;
  onCall: boolean;
  place?: string;
  plan?: string;
  planned?: SourceEvent;
  sounds: boolean;
}) {
  if (typeof s.calendar === "string" && s.calendar !== "") {
    return s.calendar;
  }
  if (typeof s.plan === "string" && s.plan !== "") {
    return clip(`Planned that day: ${s.plan}`, WHY_CHARS);
  }
  if (s.planned) {
    const e = s.planned;
    return clip(
      `${sourceOf(e.source).label}, ${time(e.at)}: ${e.text}`,
      WHY_CHARS
    );
  }
  if (s.onCall) {
    return "On a call at that time";
  }
  if (s.named) {
    return "Their name is said";
  }
  if (typeof s.place === "string" && s.place !== "") {
    return clip(`At ${s.place}`, WHY_CHARS);
  }
  return s.sounds ? "Sounds like them" : null;
}

const isOtherPerson = (ref: string | null | undefined): ref is string =>
  Boolean(ref?.startsWith("person:") === true && ref !== OWNER);

/**
 * Messages of each person from one-to-one chats (`direct`) and from both one-to-one and active group chats (`company`),
 * built in a single `chatGroups` + `chatPerson` pass skipping bulk mail (`!e.bulk`): a one-to-one chat attributes all
 * its messages to that person in both maps; a group chat attributes each non-owner message to its resolved sender and
 * attributes the owner's own messages only to participants who also wrote in that group within `EXPECTED_BEFORE` of
 * that message.
 */
export function companyMessagesOf(
  events: readonly SourceEvent[],
  resolve: People["resolve"]
) {
  const company = new Map<string, SourceEvent[]>();
  const direct = new Map<string, SourceEvent[]>();
  const add = (
    map: Map<string, SourceEvent[]>,
    ref: string,
    e: SourceEvent
  ) => {
    const list = map.get(ref) ?? [];
    list.push(e);
    map.set(ref, list);
  };
  for (const chat of chatGroups(
    events.filter((e) => e.bulk !== true)
  ).values()) {
    const one = chatPerson(chat, resolve);
    if (isOtherPerson(one)) {
      for (const e of chat) {
        add(direct, one, e);
        add(company, one, e);
      }
      continue;
    }
    const others = chat.flatMap((e) => {
      if (e.fromMe) {
        return [];
      }
      const ref = resolve(e.sender, e.source);
      return isOtherPerson(ref) ? [{ at: Date.parse(e.at), e, ref }] : [];
    });
    for (const { e, ref } of others) {
      add(company, ref, e);
    }
    for (const e of chat.filter((m) => m.fromMe)) {
      const at = Date.parse(e.at);
      const active = new Set(
        others
          .filter((o) => Math.abs(o.at - at) <= EXPECTED_BEFORE)
          .map((o) => o.ref)
      );
      for (const ref of active) {
        add(company, ref, e);
      }
    }
  }
  return { company, direct };
}

/** Up to 3 clipped redacted quotes from other conversations of a recurring voice group. */
export function otherEvidenceOf(
  conversations: number,
  voices: readonly { conversationId: string; jobId: string }[],
  evidence: readonly { conversationId: string; text: string }[],
  partJobs: ReadonlySet<string>
) {
  if (conversations <= 1) {
    return [];
  }
  const here = new Set(
    voices.filter((v) => partJobs.has(v.jobId)).map((v) => v.conversationId)
  );
  return evidence
    .filter((e) => !here.has(e.conversationId))
    .slice(0, 3)
    .map((e) => clip(redact(e.text), 160));
}

/** Top `limit` strong voice-server sound matches (`>= SOUNDS_LIKE`, excluding `OWNER` and organizations), highest score first. */
export function topSoundMatchesOf(
  likenesses: readonly (readonly { personId: string; score: number }[])[],
  refOf: (personId: string) => string | null,
  isOrganization: (ref: string) => boolean = () => false,
  limit = 3
) {
  const scores = new Map<string, number>();
  for (const list of likenesses) {
    for (const l of list) {
      if (l.score < SOUNDS_LIKE) {
        continue;
      }
      const ref = refOf(l.personId);
      if (isOtherPerson(ref) && !isOrganization(ref)) {
        scores.set(ref, Math.max(scores.get(ref) ?? 0, l.score));
      }
    }
  }
  return topKeys(scores, limit);
}

/**
 * The messages (one-to-one and group chats) of the people offered, from `EXPECTED_BEFORE` before the conversation
 * (`began`) to its end, nearest `[partAt, partUntil]` first up to `maxChars`, deduplicated, then in time order.
 */
export function messagesAroundOf(
  offered: readonly string[],
  [partAt, partUntil]: [string, string],
  [began, ended]: [string, string],
  company: Map<string, SourceEvent[]>,
  people: Pick<People, "nameOf" | "resolve">,
  maxChars: number
) {
  const [from, to] = expectedWindowOf(began, ended);
  const seen = new Set<SourceEvent>();
  const near = offered
    .flatMap((ref) =>
      (company.get(ref) ?? []).flatMap((e) => {
        if (seen.has(e)) {
          return [];
        }
        const at = Date.parse(e.at);
        if (e.phoneCall || at < from || at > to) {
          return [];
        }
        seen.add(e);
        const sender = e.fromMe
          ? "me"
          : people.nameOf(people.resolve(e.sender, e.source) ?? ref);
        const who =
          typeof e.chatName === "string" && e.chatName !== ""
            ? `[${e.chatName}] ${sender}`
            : sender;
        return [
          {
            at: e.at,
            away: Math.max(
              0,
              Date.parse(partAt) - at,
              at - Date.parse(partUntil)
            ),
            line: messageLine(time(e.at), who, clip(redact(e.text), 300)),
          },
        ];
      })
    )
    .toSorted((a, b) => a.away - b.away);
  let chars = 0;
  return near
    .filter((m) => {
      chars += m.line.length;
      return chars <= maxChars;
    })
    .toSorted((a, b) => a.at.localeCompare(b.at))
    .map((m) => m.line);
}

/**
 * The expected company of a conversation running from `began` to `ended`: everyone (a person ref, `company`'s key) with
 * a one-to-one or group message or call from `EXPECTED_BEFORE` before it to its end, nearest to its start first, with
 * the titles of those chats.
 */
export function expectedCompanyOf(
  company: Map<string, SourceEvent[]>,
  began: string,
  ended: string
) {
  const [from, to] = expectedWindowOf(began, ended);
  const start = Date.parse(began);
  return [...company]
    .flatMap(([ref, events]) => {
      const near = events.filter((e) => {
        const at = Date.parse(e.at);
        return at >= from && at <= to;
      });
      const away = Math.min(
        ...near.map((e) => Math.abs(Date.parse(e.at) - start))
      );
      return near.length > 0
        ? [
            {
              away,
              chats: [
                ...new Set(
                  near.flatMap((e) =>
                    typeof e.chatName === "string" && e.chatName !== ""
                      ? [e.chatName]
                      : []
                  )
                ),
              ],
              ref,
            },
          ]
        : [];
    })
    .toSorted((a, b) => a.away - b.away || a.ref.localeCompare(b.ref));
}

/** What shows that a person could be in the room: each is a list of person refs. */
export interface Signs {
  /** Named by his answer in this conversation (the voice server's `owner` basis). */
  answered: string[];
  /** Brought by an event of his calendar overlapping the part (`calendarGuestsOf`): a guest not known is offered as written (`unknown:`). */
  calendar: string[];
  /** His expected company (`expectedCompanyOf`), nearest first. */
  expected: string[];
  /** In an active fact dated that day whose evidence is not a recording. */
  facts: string[];
  /** Spoke in person in one of his recordings, the voice named by his own answer and not heard over a phone (any time: `isHeardAround` keeps the 90 days either side). */
  heard: { at: string; ref: string }[];
  /** Top voice-server sound matches for unnamed voices in this part (owner's yes of 2 Dec 2026: seeded after scheduled, before the 90-day heard tail). */
  likely?: string[];
  /** On a call that overlaps the recording (`overlappingPhoneCallsOf`). */
  onCall: string[];
  /** Pictured in a photo of that day. */
  pictured: string[];
  /** In an active plan for that day (`modality` plan, its `when` the day; never a conditional one), whose evidence is not a recording: a meeting set by mail or chat; a project or organization it names brings that organization's people (`plannedPeopleOf`). Not `appointments.ts`'s choice, which keeps every dated observation from today on for his calendar. */
  scheduled: string[];
}

/**
 * Whether a turn heard in person at `heardAt` counts for the conversation running from `begin` to `end`, whose part is at
 * `at`: in another conversation (before it began or after it ended), within `HEARD_WITHIN` either side, at the UTC
 * offset he had at the part: someone heard only while he was in another time zone, where they may live, does not count.
 */
export function isHeardAround(
  heardAt: string,
  at: string,
  begin: string,
  end: string
) {
  const t = Date.parse(heardAt);
  const from = Date.parse(begin);
  const to = Date.parse(end);
  return (
    ((t < from && t >= from - HEARD_WITHIN) ||
      (t > to && t <= to + HEARD_WITHIN)) &&
    offsetAt(heardAt) === offsetAt(at)
  );
}

/**
 * Who a plan's subject brings to a meeting: a project's people as his directory holds them (`projectPeopleAndChatsOf`),
 * an organization's current `people` (no `until`) in its place, else the subject itself. A meeting set by an invitation
 * names the client's project, rarely each guest (his report of 22 Nov).
 */
export function plannedPeopleOf(
  subject: string,
  truth: Pick<Truth, "chats" | "organizations" | "people" | "projects">
) {
  const project = subject.startsWith("project:")
    ? projectPeopleAndChatsOf(truth, subject.slice("project:".length))
    : null;
  const refs = project?.people.map((p) => `person:${p.id}`) ?? [subject];
  return refs.flatMap((r) => organizationPeopleOf(r, truth) ?? [r]);
}

/** The current people (no `until`) of the organization of his directory `ref` is, or null when it is none. */
const organizationPeopleOf = (
  ref: string,
  truth: Pick<Truth, "organizations">
) =>
  truth.organizations
    .find((o) => `person:${o.id}` === ref)
    ?.people.filter((p) => p.until === undefined || p.until === "")
    .map((p) => `person:${p.id}`) ?? null;

/** A timed event of his calendar as the voice naming reads it (`readCalendarDay`): when, its title and its guests but him. */
export interface DayEvent {
  at: string;
  guests: { email?: string; name?: string }[];
  title: string;
  until: string;
}

/**
 * Who the events of his calendar overlapping `from`..`to` (`CALL_SLACK` either side) bring, each with why
 * (`Calendar: <title>, HH:MM`, the first event's): each guest as `resolve` reads their address, else their name, else
 * as written (`unknown:`); a guest who is an organization of his directory brings its current people in its place, and
 * one at such an organization brings its people too, as a plan's organization does (`plannedPeopleOf`; his ask of 22
 * Nov 2026: an invitation rarely names each guest).
 */
export function calendarGuestsOf(
  events: readonly DayEvent[],
  from: string,
  to: string,
  people: Pick<People, "resolve"> & { truth: Pick<Truth, "organizations"> }
) {
  const brought = new Map<string, string>();
  const [start, end] = [
    Date.parse(from) - CALL_SLACK,
    Date.parse(to) + CALL_SLACK,
  ];
  const { organizations } = people.truth;
  for (const e of events) {
    if (Date.parse(e.at) >= end || Date.parse(e.until) <= start) {
      continue;
    }
    const why = clip(`Calendar: ${e.title}, ${time(e.at)}`, WHY_CHARS);
    const guests = e.guests.flatMap((g) => {
      const ref =
        (g.email !== undefined && g.email !== ""
          ? people.resolve(g.email)
          : null) ??
        (g.name !== undefined && g.name !== "" ? people.resolve(g.name) : null);
      const label = g.name ?? g.email;
      return (
        ref ??
        (label !== undefined && label !== "" ? [`${UNKNOWN}${label}`] : [])
      );
    });
    const theirs = organizations.flatMap((o) =>
      o.people.some(
        (p) =>
          (p.until === undefined || p.until === "") &&
          guests.includes(`person:${p.id}`)
      )
        ? [`person:${o.id}`]
        : []
    );
    for (const r of [...guests, ...theirs].flatMap(
      (g) => organizationPeopleOf(g, people.truth) ?? [g]
    )) {
      if (!brought.has(r)) {
        brought.set(r, why);
      }
    }
  }
  return brought;
}

/** The people of the active plans (`modality` plan) for each of `dates` (their `when`), each with its plan's words (`plannedPeopleOf`). */
export function scheduledOf(
  observations: readonly {
    modality?: string | null;
    subjects: string[];
    text: string;
    when?: string | null;
  }[],
  dates: readonly string[],
  truth: Parameters<typeof plannedPeopleOf>[1]
) {
  const scheduled = new Map<string, Map<string, string>>();
  for (const o of observations) {
    if (
      o.modality !== "plan" ||
      typeof o.when !== "string" ||
      o.when === "" ||
      !dates.includes(o.when)
    ) {
      continue;
    }
    const plans = scheduled.get(o.when) ?? new Map<string, string>();
    for (const p of o.subjects.flatMap((s) => plannedPeopleOf(s, truth))) {
      plans.set(p, o.text);
    }
    scheduled.set(o.when, plans);
  }
  return scheduled;
}

/**
 * His third rule: who could be there, at most `POSSIBLE_SPEAKERS`, in this order: on an overlapping call; named by his
 * answer in this conversation; his expected company (1:1 and active group chats); brought by an event of his calendar
 * overlapping the part (`calendarGuestsOf`; a guest not known offered as written, the one `unknown:` ref offered); in a
 * plan for that day (a meeting set ahead, which the 90 days of people heard would otherwise crowd out: his report of
 * 22 Nov); top strong voice-server sound matches (`likely`, owner's yes of 2 Dec 2026); heard in person in another
 * conversation (`isHeardAround`, the conversation running from `begin` to `end`); pictured in a photo of that day; in
 * an active fact dated that day that no recording is evidence of. Organizations (`isOrganization`) are never offered.
 */
export function possibleSpeakersOf(
  signs: Signs,
  at: string,
  begin: string,
  end: string,
  isOrganization: (ref: string) => boolean,
  cap = POSSIBLE_SPEAKERS
) {
  const heard = signs.heard
    .filter((h) => isHeardAround(h.at, at, begin, end))
    .toSorted((a, b) => b.at.localeCompare(a.at))
    .map((h) => h.ref);
  return [
    ...new Set(
      [
        ...signs.onCall,
        ...signs.answered,
        ...signs.expected,
        ...signs.calendar,
        ...signs.scheduled,
        ...(signs.likely ?? []),
        ...heard,
        ...signs.pictured,
        ...signs.facts,
      ].filter(
        (r) =>
          (r.startsWith("person:") ||
            (r.startsWith(UNKNOWN) && signs.calendar.includes(r))) &&
          r !== OWNER &&
          !isOrganization(r)
      )
    ),
  ].slice(0, cap);
}

/** What a person's brief is made of. */
export interface Brief {
  /** The local days he spoke with them on a call picked up, within `HEARD_WITHIN` before the conversation. */
  byCall: string[];
  /** Why an event of his calendar brings them (`calendarGuestsOf`). */
  calendar?: string;
  details: DetailLine[];
  /** The local days they spoke in person in his recordings, in another conversation within `HEARD_WITHIN` either side (`isHeardAround`). */
  inPerson: string[];
  /** Their languages (BCP 47), as his directory lists them. */
  languages?: string[];
  /** The names of the two people most often recorded the same days. */
  often: string[];
  /** The words of a plan for that day that brings them (`scheduledOf`). */
  plan?: string;
  relation?: string | null;
}

const BRIEF_DETAIL = {
  family: "family",
  home: "lives in",
  work: "works at",
} as const;

const SPOKEN = new Intl.ListFormat("en", { type: "conjunction" });

/**
 * His second rule: a short brief of a person, made for naming a voice: the event of his calendar that brings them, what they are to him, their language, family and
 * where they live, how often and how he last heard them, and who is usually there with them. At most `BRIEF_CHARS`.
 */
export function namingBriefOf(b: Brief) {
  const last = [...b.inPerson, ...b.byCall].toSorted().at(-1);
  const heard = `heard in person on ${b.inPerson.length} days, by call on ${b.byCall.length} days${typeof last === "string" && last !== "" ? `, last on ${last}` : ""}`;
  const place = b.details.flatMap((d) =>
    d.kind === "home" || d.kind === "family" || d.kind === "work"
      ? [`${BRIEF_DETAIL[d.kind]} ${d.text}`]
      : []
  );
  return clip(
    [
      b.calendar,
      b.relation,
      b.languages && `speaks ${SPOKEN.format(b.languages.map(languageNameOf))}`,
      heard,
      b.often.length > 0 &&
        `often recorded the same days as ${b.often.join(" and ")}`,
      b.plan !== undefined && `planned that day: ${b.plan}`,
      ...place,
    ]
      .filter(Boolean)
      .join("; "),
    BRIEF_CHARS
  );
}

/**
 * How sure a guess of a person is: the model's own word (his yes of 22 Dec 2026), which weighs what was said and the day.
 * Code lowers a `sure` to `likely` only for what the sound itself contradicts: `elsewhere`, a strong match to someone
 * else, or `mixed`, a voice the voice server hears as several people.
 */
export const namingConfidenceOf = (
  said: "sure" | "likely" | "weak",
  isContradicted: boolean
) => (said === "sure" && isContradicted ? ("likely" as const) : said);

const NOT_WORD = /[^\p{L}\p{N}]+/u;

/** Whether one of `lines` (spoken by others than the voice) says a word of `names` (a person's name, their chat titles), of 3 letters or more. */
export const isNameSaid = (
  lines: readonly string[],
  names: readonly string[]
) => {
  const words = names
    .flatMap((n) => n.split(NOT_WORD))
    .filter((w) => w.length >= 3);
  return lines.some((l) => holdsName(l, words));
};

/**
 * The voices of a part as the voice naming shows them: Voice's groups (a naming queue item, across recordings), not each
 * recording's labels. `unnamed` is each line's voice (`voiceKey`) when nobody named it, else null; `groupOf` a voice's
 * group id, none for a voice in no group (its own). Returns each line's group `V` (V1, V2… by first line) and each
 * group's recording voices with their lines, for storing a group's guess under the voices it is made of.
 */
export function voiceGroupsOf(
  unnamed: readonly (string | null)[],
  groupOf: (voice: string) => string | undefined
) {
  const tokens = new Map<string, string>();
  const members = new Map<string, Map<string, number[]>>();
  const lineTokens = unnamed.map((voice, n) => {
    if (typeof voice !== "string" || voice === "") {
      return null;
    }
    const group = groupOf(voice) ?? voice;
    const token = tokens.get(group) ?? `V${tokens.size + 1}`;
    tokens.set(group, token);
    const voices = members.get(token) ?? new Map<string, number[]>();
    members.set(token, voices.set(voice, [...(voices.get(voice) ?? []), n]));
    return token;
  });
  return { lineTokens, members };
}

const EXCERPT_TOKEN = /^\[\d+\] \S+ (V\d+): /;

function addExcerptWindow(
  picked: Set<number>,
  idx: number,
  total: number,
  maxLines: number
) {
  const from = Math.max(0, idx - CONTEXT_WINDOW);
  const to = Math.min(total - 1, idx + CONTEXT_WINDOW);
  for (let k = from; k <= to && picked.size < maxLines; k += 1) {
    picked.add(k);
  }
}

function firstVoiceTurnsOf(
  lines: readonly string[],
  unnamed: readonly boolean[]
) {
  const firstByVoice = new Map<string, number>();
  const unnamedIndices: number[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (unnamed[i] !== true) {
      continue;
    }
    unnamedIndices.push(i);
    const tok = lines[i]?.match(EXCERPT_TOKEN)?.[1];
    if (typeof tok === "string" && tok !== "" && !firstByVoice.has(tok)) {
      firstByVoice.set(tok, i);
    }
  }
  return { firstByVoice, unnamedIndices };
}

/**
 * Excerpt a long part (`> maxLines`) around unnamed voices while preserving original `[n]` line indices:
 * prioritizes opening turns, each unnamed voice's first turn, name-mention turns, call-boundary turns, then remaining
 * unnamed-voice turns (evenly spaced when over budget), expanding each selected anchor by `±CONTEXT_WINDOW` lines.
 */
export function excerptPartOf(
  lines: readonly string[],
  unnamed: readonly boolean[],
  names: readonly string[] = [],
  callLines?: ReadonlySet<number>,
  maxLines = MAX_NAMING_LINES
): string[] {
  if (lines.length <= maxLines) {
    return [...lines];
  }
  const picked = new Set<number>();
  const { firstByVoice, unnamedIndices } = firstVoiceTurnsOf(lines, unnamed);
  const addAll = (indices: Iterable<number>) => {
    for (const idx of indices) {
      if (picked.size >= maxLines) {
        break;
      }
      if (idx >= 0 && idx < lines.length) {
        addExcerptWindow(picked, idx, lines.length, maxLines);
      }
    }
  };
  for (
    let i = 0;
    i < Math.min(6, lines.length) && picked.size < maxLines;
    i += 1
  ) {
    picked.add(i);
  }
  addAll(firstByVoice.values());
  if (names.length > 0) {
    addAll(lines.flatMap((l, i) => (isNameSaid([l], names) ? [i] : [])));
  }
  if (callLines) {
    addAll(callLines);
  }
  const rest = unnamedIndices.filter((i) => !picked.has(i));
  const step = Math.max(
    1,
    Math.floor(rest.length / Math.max(1, maxLines - picked.size))
  );
  addAll(rest.filter((_, k) => k % step === 0));
  for (const idx of rest) {
    if (picked.size >= maxLines) {
      break;
    }
    picked.add(idx);
  }
  return [...picked]
    .sort((a, b) => a - b)
    .flatMap((i) => {
      const line = lines[i];
      return line !== undefined ? [line] : [];
    });
}
