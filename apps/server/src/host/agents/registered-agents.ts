import type { AgentChoice } from "../../agent-service-reads/agent-choices";
import { readAgentChoices } from "../../agent-service-reads/agent-choices";
import type {
  AgentServiceRead,
  AssignmentRow,
} from "../../agent-service-reads/agent-service-read";
import {
  assignmentOf,
  assignmentOfOwnerRequest,
  heldByAgents,
  openAssignments,
  readAgentServiceStore,
  readAutomaticAssignmentsSince,
  reportLinesSince,
  requestOwnersOf,
} from "../../agent-service-reads/agent-service-read";
import type { TurnTokens } from "../../agent-service-reads/agent-service-turn-reads";
import { tokensSince } from "../../agent-service-reads/agent-service-turn-reads";
import { liveMatterWorks } from "../../agent-service-reads/move-read";
import { eventChannelsOf } from "../../agent-service-reads/owner-day";
import { clock } from "../../core/clock";
import { DEFAULT_RADIUS_M } from "../../core/distance";
import { holder } from "../../core/lock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { callFilterOf } from "../../events/ended-calls";
import type { EventChannel } from "../../events/event-channels";
import { deletionsNow } from "../../memory/corrections/corrections";
import { isGone } from "../../memory/corrections/deletions";
import type { Party } from "../../memory/identity/party";
import { readDirectoryChangesSince } from "../../memory/identity/read-truth";
import { readOpenMatters } from "../../memory/matters/matter-index-reads";
import { matterFinderOf } from "../../memory/matters/matter-steps";
import type { MatterView } from "../../memory/matters/matters";
import {
  nextStepNow,
  readMatterBook,
  readMatterBookAndRecords,
} from "../../memory/matters/matters";
import { readMattersForAutomaticAssignment } from "../../memory/needs-owner/matter-list";
import { ownerRequestsHearingOf } from "../../memory/owner-requests/draft-contest";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import {
  lastExchangeAtOf,
  readExchangeCounts,
} from "../../memory/people/exchange-counts";
import type { People } from "../../memory/people/read-people";
import { meant, readPeople } from "../../memory/people/read-people";
import { latestInUseOf } from "../../memory/refs/refs";
import { dayNow, localDate, localTime } from "../../memory/time/zone-store";
import { sourceOf } from "../../memory/units/sources";
import {
  deletedQuotesOf,
  quoteKeyOf,
  readLiveUnits,
} from "../../memory/units/unit-lines";
import { activeWaitsOfMatter } from "../../records/matter-event";
import type { EventFilter } from "../../records/registered-agent";
import { hasMessageKeys } from "../../records/registered-agent";
import { matterRowsNowOf } from "../matters/matter-rows";
import { readOpenRequestsAndKey } from "../open-requests/open-requests";
import type { Health } from "./agent-health";
import { agentServiceHealthOf, STANDING_ROLES } from "./agent-health";
import { healthRowsOf, peopleRowsOf } from "./agent-service-health";
import type { AgentNow, AgentRead } from "./agents-now";
import { agentsNow, agentsOnMatter } from "./agents-now";

// "What are my agents doing?": every registered agent as read now, as one typed answer (`readRegisteredAgents`) that
// the connector (`read_registered_agents`), the nightly report and his apps (through the connector) share; and the Agents
// parts the matter and area reads show. Reads only; the agent service off or its store unreadable is said, never thrown.

/**
 * One line of what will wake an agent (`wakesOnOf`), beside its deadline (`wait.until`): `kind` is `message` (a message,
 * and with `calls` the calls of the same people or chat), an event channel's name (`payments`, `places`, `voice`), `answer` (his answer to
 * its open card, or its deadline) or `wide_net` (anything new close to its matter). Only the fields a kind has.
 */
interface ListenLine {
  above?: number;
  /** The mail account a message line is limited to (the filter's `account`, as the agent wrote it). */
  account?: string;
  /** The window a line is limited to (`after`, `before`, ISO), when its filter names one. */
  after?: string;
  /** The apps a message line is limited to; none: every app. */
  apps?: string[];
  before?: string;
  below?: number;
  /** Why the line can never fire, as a code the app words: `unknown_person` (the filter's `person`, `personAsWritten`, no longer resolves). */
  broken?: "unknown_person";
  /** Whether the line also covers calls (a call has no text and is never his own). */
  calls?: boolean;
  chat?: { app: string | null; group: boolean | null; name: string | null };
  /** Only his own messages (true) or only others' (false); absent: both sides. */
  fromHim?: boolean;
  /** Group chats only (true) or one-to-one only (false); absent: both. */
  isGroup?: boolean;
  kind: string;
  /** The place an event channel's line is limited to (a channel whose events hold a point). */
  near?: { latitude: number; longitude: number; radius_m: number };
  /** Who the filter's `person` is now, when it resolves (`partyOf`). */
  party?: Party;
  /** What is said in any wording or language (`EventFilter.meaning`). */
  meaning?: string;
  /** The filter's `person` as the agent wrote it, always beside `party`: the words to show when it no longer resolves. */
  personAsWritten?: string;
  quantity?: string;
  words?: string;
}

/** His answer to the agent's open request, or its deadline (always set). */
interface AnswerLine {
  deadline: string;
  kind: "answer";
  question: string;
  requestForOwner: string;
}

export type WakeLine = AnswerLine | ListenLine;

/** What `wakesOnOf` reads besides the filters: the event channels, who people are, the chats the agent has heard from, its open card and whether it has a wide net. */
export interface WakesOnContext {
  channels: Pick<
    EventChannel,
    "hasPeople" | "hasPoint" | "name" | "quantities"
  >[];
  hasNet: boolean;
  people: People;
  requestsForOwner: {
    deadline: string;
    question: string;
    requestForOwner: string;
  }[];
  seen: AgentRead["chatsSeen"];
}

/** A message filter's chat as shown: its name from his directory, else from the agent's own newest event there; its app, when the filter names one, else that event's; whether it is a group by its app's own rule. */
function chatOf(
  key: string,
  apps: string[] | undefined,
  { people, seen }: WakesOnContext
) {
  const known = people.truth.chats.find(
    (c) => c.id === key || c.whatsapp === key
  );
  const app = apps?.length === 1 ? apps[0] : seen[key]?.source;
  return {
    app: app ?? null,
    group:
      app !== undefined && app !== null && app !== ""
        ? (sourceOf(app).group?.(key) ?? null)
        : null,
    name: known?.name ?? seen[key]?.name ?? null,
  };
}

/** The place `f` names, or none. */
const placeOf = ({ latitude, longitude, radius_m }: EventFilter) =>
  latitude === undefined || longitude === undefined
    ? undefined
    : { latitude, longitude, radius_m: radius_m ?? DEFAULT_RADIUS_M };

/** The message line of `f` (its messages, and calls when it covers them), none when `f` stops every message (a `quantity`, a place, or only event channels). */
function messageLineOf(f: EventFilter, c: WakesOnContext): ListenLine[] {
  const { channels, people } = c;
  const apps = f.channels?.filter((n) => !channels.some((x) => x.name === n));
  if (
    (f.quantity !== undefined && f.quantity !== "") ||
    placeOf(f) !== undefined ||
    apps?.length === 0
  ) {
    return [];
  }
  return [
    {
      ...(f.account !== undefined && f.account !== ""
        ? { account: f.account }
        : {}),
      ...(apps ? { apps } : {}),
      calls: callFilterOf(f) !== null,
      ...(f.chat !== undefined && f.chat !== ""
        ? { chat: chatOf(f.chat, apps, c) }
        : {}),
      ...(f.from_me === undefined ? {} : { fromHim: f.from_me }),
      ...(f.is_group === undefined ? {} : { isGroup: f.is_group }),
      kind: "message",
      ...sharedOf(f, people),
    },
  ];
}

/** What every line of `f` shows alike: who (`party`, as written, `broken` when no one), its words and its window. */
function sharedOf(f: EventFilter, people: People) {
  const person =
    f.person !== undefined && f.person !== "" ? f.person : undefined;
  const known = person !== undefined ? meant(person, people).known : undefined;
  const hasKnown = known !== undefined && known !== "";
  return {
    ...(f.after !== undefined && f.after !== "" ? { after: f.after } : {}),
    ...(f.before !== undefined && f.before !== "" ? { before: f.before } : {}),
    ...(person !== undefined && !hasKnown
      ? { broken: "unknown_person" as const }
      : {}),
    ...(hasKnown ? { party: people.partyOf(`person:${known}`) } : {}),
    ...(person !== undefined ? { personAsWritten: person } : {}),
    ...(f.meaning !== undefined && f.meaning !== ""
      ? { meaning: f.meaning }
      : {}),
    ...(f.text_matches !== undefined && f.text_matches !== ""
      ? { words: f.text_matches }
      : {}),
  };
}

/** The event channel lines of `f`: one per channel it names whose events can match it (a quantity it holds, a point when `f` names a place, people when it names a person); none when `f` names a key only a message answers (`hasMessageKeys`). */
function eventLinesOf(
  f: EventFilter,
  { channels, people }: WakesOnContext
): ListenLine[] {
  const near = placeOf(f);
  if (hasMessageKeys(f)) {
    return [];
  }
  const quantity =
    f.quantity !== undefined && f.quantity !== "" ? f.quantity : undefined;
  const hasPerson = f.person !== undefined && f.person !== "";
  return channels
    .filter(
      (x) =>
        f.channels?.includes(x.name) === true &&
        (quantity === undefined || x.quantities.includes(quantity)) &&
        (!near || x.hasPoint) &&
        (!hasPerson || x.hasPeople)
    )
    .map((x) => ({
      ...(quantity !== undefined ? { quantity } : {}),
      ...(quantity !== undefined && f.above !== undefined
        ? { above: f.above }
        : {}),
      ...(quantity !== undefined && f.below !== undefined
        ? { below: f.below }
        : {}),
      kind: x.name,
      ...(near ? { near } : {}),
      ...sharedOf(f, people),
    }));
}

/**
 * What will wake an agent waiting on `filters`, one line per filter that can fire (a filter naming message apps and an
 * event channel gives a line for each side), in its order, then its open card, then its wide net. The rules are
 * `matcherOf`'s over `Matchable`: a `quantity` or a place stops every message (a place, every event with no point), a
 * `chat` or `from_me` every event channel's event, a `person` every one whose events say no one, and a person no one goes by never matches (`broken`).
 */
export function wakesOnOf(
  filters: EventFilter[],
  c: WakesOnContext
): WakeLine[] {
  const { hasNet, requestsForOwner } = c;
  const lines = filters.flatMap((f): ListenLine[] => [
    ...messageLineOf(f, c),
    ...eventLinesOf(f, c),
  ]);
  return [
    ...lines,
    ...requestsForOwner.map((card) => ({
      deadline: card.deadline,
      kind: "answer" as const,
      question: card.question,
      requestForOwner: card.requestForOwner,
    })),
    ...(hasNet ? [{ kind: "wide_net" }] : []),
  ];
}

/** The open cards and the cards they merged (`ownerRequestsHearingOf`), whose agents wait on them too: the cards whose owners `withWakesOn` needs. */
const openCardsHeardOf = (
  requestsForOwner: ReturnType<typeof agentQuestionsNow>
) =>
  requestsForOwner
    .filter((d) => d.state === "open")
    .flatMap((d) => ownerRequestsHearingOf(d, requestsForOwner));

/** `agents` without what only `wakesOn` is made of, with it: its lines while it waits, none otherwise (running, stopped, ended). `people` is read once by the caller; the wide net is only for an agent whose matter is found (`hasMatter`, as `netsOf` decides). */
function withWakesOn(
  {
    agents,
    owners,
  }: { agents: AgentRead[]; owners: ReturnType<typeof requestOwnersOf> },
  people: People,
  hasMatter: (matterId: string | null) => boolean,
  requestsForOwner: ReturnType<typeof agentQuestionsNow>
) {
  return agents.map(({ assignment, chatsSeen, filters, ...a }) => {
    // Its open cards: the one its assignment owns now (`requestOwnersOf`), whoever asked it, and any that merged one of its.
    const open = requestsForOwner.filter(
      (x) =>
        x.state === "open" &&
        ownerRequestsHearingOf(x, requestsForOwner).some(
          (c) => owners[c.id]?.assignment === assignment
        )
    );
    return {
      ...a,
      wakesOn:
        a.status === "waiting"
          ? wakesOnOf(filters, {
              channels: eventChannelsOf(),
              hasNet: hasMatter(a.matterId),
              people,
              requestsForOwner: open.map((d) => ({
                deadline: d.deadline,
                question: d.question,
                requestForOwner: d.id,
              })),
              seen: chatsSeen,
            })
          : [],
    };
  });
}

/** A registered agent as read now, with what will wake it, and its matter (`matter_id`), when its subject is one. */
export type RegisteredAgent = Omit<
  ReturnType<typeof withWakesOn>[number],
  "matterId"
> & {
  matter: { id: string; name: string; status: string } | null;
};

/**
 * Every registered agent worth showing (`agentsNow`), whether the agent service is on and readable, and whether its helper runs.
 */
export interface RegisteredAgents {
  agentService: AgentServiceRead<unknown>["state"];
  agents: RegisteredAgent[];
  /**
   * What an agent may run on now: T3's ready, signed-in instances, their models and each model's options (`AgentChoices`,
   * the agent service's last read of T3's catalog); empty before its first.
   */
  choices: Omit<AgentChoice, "driver">[];
  /** The agent service's own health (`agentServiceHealthOf`): on, its helper, the main session standing. */
  health: Health;
  helper: "running" | "not running";
  /** Why its store could not be read. */
  why?: string;
}

export async function readRegisteredAgents(
  now = clock(),
  /** The people, the matter book and the requests for the owner, when the caller read them already (the report reads them once). */
  given?: {
    book: readonly MatterView[];
    requestsForOwner: ReturnType<typeof agentQuestionsNow>;
    people: People;
  }
): Promise<RegisteredAgents> {
  const requestsForOwner = given?.requestsForOwner ?? agentQuestionsNow();
  const openRequestsForOwner = openCardsHeardOf(requestsForOwner);
  const read = readAgentServiceStore(
    (db) => ({
      agents: agentsNow(db, now.getTime(), true),
      owners: requestOwnersOf(db, openRequestsForOwner),
    }),
    { agents: [], owners: {} }
  );
  const helper = holder("agent-service") ? "running" : "not running";
  const choices = (readAgentChoices()?.instances ?? []).map(
    ({ driver: _, ...choice }) => choice
  );
  if (read.state !== "ok") {
    return {
      agentService: read.state,
      agents: [],
      choices,
      health: agentServiceHealthOf({
        agentService: read.state,
        helper,
        missingRoles: [],
      }),
      helper,
      ...(read.state === "unreadable" ? { why: read.why } : {}),
    };
  }
  const people = given?.people ?? (await readPeople());
  const book =
    given?.book ??
    (read.value.agents.some((a) => a.matterId !== null && a.matterId !== "")
      ? await readMatterBook(people, dayNow())
      : []);
  const find = matterFinderOf(book);
  const matterOf = (id: string | null) =>
    id !== null && id !== "" ? find([id], id) : undefined;
  const agents = withWakesOn(
    read.value,
    people,
    (id) => Boolean(matterOf(id)),
    requestsForOwner
  );
  return {
    agents: agents.map(({ matterId, ...a }) => {
      const v = matterOf(matterId);
      return {
        ...a,
        matter: v ? { id: v.id, name: v.name, status: v.status } : null,
      };
    }),
    agentService: "ok",
    choices,
    health: agentServiceHealthOf({
      agentService: "ok",
      helper,
      missingRoles: STANDING_ROLES.filter(
        (r) =>
          !agents.some(
            (a) =>
              a.role === r &&
              ["running", "waiting", "stopped"].includes(a.status)
          )
      ),
    }),
    helper,
  };
}

/** An agent in two parts: what it works on (with its id and status), then where it stands, what it waits for and until when, its last turn, its link. */
function partsOf(
  a: Omit<AgentNow, "matterId"> & { matter?: RegisteredAgent["matter"] }
) {
  const last = a.lastTurn;
  return {
    detail: [
      [
        a.runtime,
        a.model,
        ...(a.options ?? []).map((o) => `${o.id} ${String(o.value)}`),
      ]
        .filter(Boolean)
        .join(" "),
      ...(a.wait
        ? [`waits for ${a.wait.reason} until ${localTime(a.wait.until)}`]
        : []),
      ...(last
        ? [
            `last turn ${last.outcome ?? "running"} ${localTime(last.endedAt ?? last.startedAt)}`,
          ]
        : []),
      ...(a.outcome !== null && a.outcome !== ""
        ? [`ended: ${a.outcome}`]
        : []),
      ...(a.notStarted !== null && a.notStarted !== ""
        ? [`not started: ${a.notStarted}`]
        : []),
      ...(a.notes ? [`notes: ${a.notes}`] : []),
      ...(a.link !== null && a.link !== "" ? [a.link] : []),
      ...(a.amber.length > 0 ? [`amber: ${a.amber.join(", ")}`] : []),
    ].join(" · "),
    name: `${a.id} [${a.status}] ${a.matter?.name ?? a.title}`,
  };
}

/** The Agents part of a matter's read: the agents on matter `matter`, active first; none while the agent service is off or unreadable. */
export function readAgentsOnMatter(matter: string, people: People) {
  const requestsForOwner = agentQuestionsNow();
  const openRequestsForOwner = openCardsHeardOf(requestsForOwner);
  const read = readAgentServiceStore(
    (db) => ({
      agents: agentsOnMatter(db, matter, clock().getTime(), true),
      owners: requestOwnersOf(db, openRequestsForOwner),
    }),
    null
  );
  // The matter is the one read, found: an agent on it has its wide net. The chosen matter stays the agent service's.
  return read.state === "ok" && read.value
    ? withWakesOn(
        read.value,
        people,
        (id) => id !== null,
        requestsForOwner
      ).map(({ matterId: _, ...a }) => a)
    : [];
}

/** The active agent holding a matter, by its id (`matter_work`, else an open assignment's `matter_id`), for `read_matters`: the agent service read once with a `stamp`. */
export function readActiveAgentOf() {
  const read = readAgentServiceStore(
    (db) => [
      ...liveMatterWorks(db).map((w) => [w.matter_id, w.agent_id] as const),
      ...openAssignments(db).flatMap((s) =>
        s.matter_id !== null && s.matter_id !== ""
          ? ([[s.matter_id, s.agent_id]] as const)
          : []
      ),
    ],
    []
  );
  const value = read.state === "ok" ? read.value : null;
  const byMatter = new Map(value);
  return Object.assign((matter: string) => byMatter.get(matter), {
    stamp: JSON.stringify(value),
  });
}

/** The tokens of agents' turns as report rows: one per local day of his (`localDate` of the turn's end), then one per matter (`matterOf`: its assignment's matter, the one rule `readModelSpending`'s top matters follow, else null: "no matter"), keyed by the matter's id. Pure; every row. */
export function tokenRowsOf(
  turns: readonly TurnTokens[],
  matterOf: (assignmentId: string) => { id: string; name: string } | undefined
) {
  // The key's first character sorts days (1) before matters (2).
  const sums = new Map<string, number[]>();
  const names = new Map<string, string>();
  const add = (key: string, t: TurnTokens) => {
    const [i = 0, c = 0, o = 0] = sums.get(key) ?? [];
    sums.set(key, [i + t.tokens_in, c + t.tokens_cached, o + t.tokens_out]);
  };
  for (const t of turns) {
    add(`1${localDate(t.ended_at)}`, t);
    const m = matterOf(t.assignment_id);
    names.set(`2${m?.id ?? ""}`, m?.name ?? "no matter");
    add(`2${m?.id ?? ""}`, t);
  }
  return [...sums]
    .toSorted(([a], [b]) => (a < b ? -1 : 1))
    .map(([key, [i = 0, c = 0, o = 0]]) => ({
      name: `Tokens · ${names.get(key) ?? key.slice(1)}`,
      // A turn's `tokens_in` is its fresh input alone: the line shows all it read, its cached part beside.
      relation: `${i + c} in (${c} cached) · ${o} out`,
    }));
}

/**
 * The nightly report's Agents section: one row per registered agent, then the report lines posted since `since` (the
 * last report), each with its day, then the automatic matter assignments (`automaticAssignmentReportRowsOf`), the tokens of the agents' turns since then
 * (`tokenRowsOf`), and the agent service health rows (`healthRowsOf`: oddities, agent coverage, the number of matters that need
 * him, with last night's). Off: none; unreadable: one row saying so. The matter book and the records are read once
 * for all of them; `needsYou` is the number, for the night's `run.end` (undefined while the agent service is not readable).
 */
export async function readAgentSection(since: string, lastNeedsYou?: number) {
  // The agent service first: off, nothing is read; unreadable, one row says so.
  const agentService = readAgentServiceStore((db) => heldByAgents(db), []);
  if (agentService.state !== "ok") {
    return {
      needsYou: undefined,
      rows:
        agentService.state === "unreadable"
          ? [{ name: "Agents", relation: "Life couldn’t read agent data" }]
          : [],
    };
  }
  const people = await readPeople();
  // A book that cannot be read costs the oddities, coverage and number, never the agents' rows.
  const read = await readMatterBookAndRecords(people, dayNow()).catch(
    (error: unknown) => {
      log("run.error", { ...errorOf(error), step: "registered_agents.book" });
      return undefined;
    }
  );
  const book = read?.book ?? [];
  const requestsForOwner = agentQuestionsNow();
  const r = await readRegisteredAgents(clock(), {
    book,
    requestsForOwner,
    people,
  });
  const lines = readAgentServiceStore((db) => reportLinesSince(db, since), []);
  const tokens = readAgentServiceRows(since, book, requestsForOwner);
  const health = read
    ? await readHealth(read, people, r, lastNeedsYou)
    : undefined;
  return {
    needsYou: health?.needsYou,
    rows: [
      ...(r.helper === "not running"
        ? [{ name: "Agents", relation: "Life isn’t running your agents" }]
        : []),
      ...r.agents.map((a) => {
        const { detail, name } = partsOf(a);
        return { name, relation: detail };
      }),
      ...(lines.state === "ok" ? lines.value : []).map((l) => ({
        name: `${l.source} · ${l.day}`,
        relation: [
          l.line,
          ...(l.link !== null && l.link !== "" ? [l.link] : []),
        ].join(" · "),
      })),
      ...tokens,
      ...(health?.rows ?? []),
      ...(await readPeopleRows(people, since)),
    ],
  };
}

/**
 * The people rows (`peopleRowsOf`) since `since`: Life's guesses, not folded into anyone, against the live units; what
 * of his directory changed since (`readDirectoryChangesSince`); the exchange counts built tonight, by his days. A
 * failure costs these rows only, saying so.
 */
async function readPeopleRows(people: People, since: string) {
  try {
    const d = deletionsNow();
    const candidates = [...latestInUseOf(people.inferred)].filter(
      ([ref]) => people.canon(ref) === ref && people.isGuess(ref)
    );
    const deletedEvidence = await deletedQuotesOf(
      candidates.flatMap(([, g]) => g.evidence),
      people.resolve,
      people.truth,
      d
    );
    const guesses = candidates.flatMap(([, g]) => {
      const live = g.evidence.filter(
        (e) =>
          !isGone(e.unit, d) &&
          !deletedEvidence.has(quoteKeyOf(e.unit, e.quote))
      );
      return g.evidence.length > 0 && live.length === 0
        ? []
        : [{ evidence: live.map((e) => e.unit), id: g.id, name: g.name }];
    });
    // Counts built since the last report, or none: an older file (a failed rebuild) says nothing of tonight.
    const counted = readExchangeCounts();
    const lastAt = lastExchangeAtOf(counted);
    return peopleRowsOf({
      changed: readDirectoryChangesSince(since),
      guesses,
      lastExchangeDay:
        counted && counted.built >= since
          ? (id) => {
              const last = lastAt(people.canon(`person:${id}`));
              return last !== undefined && last !== ""
                ? localDate(last)
                : undefined;
            }
          : null,
      live: await readLiveUnits(),
      sinceDay: localDate(since),
      today: dayNow(),
      truth: people.truth,
    });
  } catch (e) {
    return [{ name: "People", relation: `could not be read: ${String(e)}` }];
  }
}

/** The agent service health rows and the number (`healthRowsOf`) over the book, records and people already read, the holds in the agent service's store and his open checks. */
async function readHealth(
  read: Awaited<ReturnType<typeof readMatterBookAndRecords>>,
  people: People,
  r: RegisteredAgents,
  lastNeedsYou?: number
) {
  const { facts, matters } = await readMattersForAutomaticAssignment(
    () => Promise.resolve({ book: [...read.book], records: read.records }),
    people
  );
  const agentService = readAgentServiceStore(
    (db) => heldByAgents(db),
    [] as ReturnType<typeof heldByAgents>
  );
  const holds = agentService.state === "ok" ? agentService.value : [];
  const needsYou = matterRowsNowOf(
    matters.map((v) => ({
      id: v.id,
      nextStep: nextStepNow(v, facts.requestsForOwner),
      status: v.status,
    })),
    (await readOpenRequestsAndKey({ forMatters: true })).requestsForOwner
  ).filter((row) => row.needsYou).length;
  const coveredByWatchOrHold = new Set(
    readOpenMatters()
      .filter((m) => m.control === "owner" || activeWaitsOfMatter(m).length > 0)
      .map((m) => m.id)
  );
  return {
    needsYou,
    rows: healthRowsOf({
      agents: r.agents,
      book: read.book,
      coveredByWatchOrHold,
      requestsForOwner: facts.requestsForOwner,
      holds,
      lastNeedsYou,
      matters,
      needsYou,
    }),
  };
}

/** The automatic matter assignments since the last report as rows, by assignment: how many started and how many have an answered card, then each that never began, or closed having never asked a card (`everAsked`: a card withdrawn at its end still counts, unlike the agent tool server's `hasAsked`), by its matter's name. Pure; every row; none when nothing was assigned automatically. */
export function automaticAssignmentReportRowsOf(
  automaticAssignments: readonly Pick<
    AssignmentRow,
    "closed_at" | "id" | "why_not_started"
  >[],
  cards: { answered: ReadonlySet<string>; everAsked: ReadonlySet<string> },
  matterOf: (assignment: string) => { name: string } | undefined
) {
  if (automaticAssignments.length === 0) {
    return [];
  }
  return [
    {
      name: "Automatic matter assignments",
      relation: `${automaticAssignments.length} started · ${automaticAssignments.filter((s) => cards.answered.has(s.id)).length} answered`,
    },
    ...automaticAssignments.flatMap((s) => {
      let why: string | undefined;
      if (s.why_not_started !== null) {
        why = `never began: ${s.why_not_started}`;
      } else if (s.closed_at !== null && !cards.everAsked.has(s.id)) {
        why = "ended with no card";
      }
      return why !== undefined
        ? [
            {
              name: `Hand-out · ${matterOf(s.id)?.name ?? "no matter"}`,
              relation: why,
            },
          ]
        : [];
    }),
  ];
}

/** The nightly's automatic assignment and token rows since `since`: the agent service read once, over the matter book `book` read already. */
function readAgentServiceRows(
  since: string,
  book: readonly MatterView[],
  all: ReturnType<typeof agentQuestionsNow>
) {
  const read = readAgentServiceStore((db) => {
    const turns = tokensSince(db, since);
    const handed = readAutomaticAssignmentsSince(db, since);
    return {
      // Each card by the assignment that asked it (`assignmentOfOwnerRequest`).
      cards: all.flatMap((d) => {
        const s = assignmentOfOwnerRequest(db, d);
        return s !== null && s !== ""
          ? [{ assignment: s, state: d.state }]
          : [];
      }),
      handed,
      // A turn by the matter of the assignment it worked on; an automatic assignment by its own.
      matters: [
        ...[...new Set(turns.map((t) => t.assignment_id))].map(
          (id) => [id, assignmentOf(db, id)?.matter_id] as const
        ),
        ...handed.map((s) => [s.id, s.matter_id] as const),
      ],
      turns,
    };
  }, null);
  if (
    read.state !== "ok" ||
    !read.value ||
    read.value.turns.length + read.value.handed.length === 0
  ) {
    return [];
  }
  const matterIdOf = new Map(read.value.matters);
  const byId = new Map(book.map((v) => [v.id, v]));
  const matterOf = (id: string) => byId.get(matterIdOf.get(id) ?? "");
  const owned = read.value.cards;
  const cards = {
    answered: new Set(
      owned.filter((d) => d.state === "answered").map((d) => d.assignment)
    ),
    everAsked: new Set(owned.map((d) => d.assignment)),
  };
  return [
    ...automaticAssignmentReportRowsOf(read.value.handed, cards, matterOf),
    ...tokenRowsOf(read.value.turns, matterOf),
  ];
}
