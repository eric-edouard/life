import type { Database } from "bun:sqlite";

import { within } from "../../core/lists";
import { thrownErrorOf } from "../../core/thrown-error";
import type { Episode } from "../../records/episode";
import { SubjectRef } from "../../records/fields";
import { conversationsWith } from "../../voice-server/voice-server-conversations";
import { withStore } from "../../voice-server/voice-store";
import { speakers } from "../../voice-server/voice-turns";
import {
  isBeingMade,
  styleForChat,
} from "../communication-styles/communication-style-read";
import { deletionsNow, readCorrections } from "../corrections/corrections";
import {
  isSourceHidden,
  visibleSourceSqlOf,
} from "../corrections/hidden-sources";
import { episodeTitlesOf } from "../episodes/person-episode-titles";
import {
  readEpisodesWith,
  readStandingEpisodes,
} from "../episodes/person-episodes";
import { directoryPartiesOf, OWNER } from "../identity/read-truth";
import { slugOf } from "../identity/slugs";
import { nameKey } from "../identity/unit-names";
import { withoutHiddenEpisodes } from "../index/hidden-source-reads";
import { readEpisodesByIds } from "../index/memory-reads";
import {
  isVoiceConversationDeleted,
  voiceDeletionScopeOf,
} from "../index/voice-deletion-scope";
import { requestsWithoutMatterByPartyOf } from "../needs-owner/owner-request-views";
import { readSituationNow } from "../pages/situation-reads";
import { levelsWith, pagedNow } from "../people/closeness";
import { conversationSummaryPart } from "../people/conversation-summaries";
import { detailRefOf, detailsOf, readCards } from "../people/details";
import { readLastExchanges } from "../people/exchange-counts";
import { reachOf, readSeenAccounts } from "../people/reach";
import type { People } from "../people/read-people";
import { meant, personFor, readPeople } from "../people/read-people";
import {
  CORE_READ_PARTS,
  PART_CHARS,
  partErrorOf,
  READ_PARTS,
} from "../refs/read-part";
import {
  episodeLine,
  latest,
  observationLine,
  pageBlock,
  unitLine,
  unitRowsOf,
  withIndex,
} from "../search/index-rows";
import {
  lifeNamesOfEpisodes,
  lifeNamesOfTurns,
  lifeNamesOfUnits,
  namedByLife,
} from "../search/named-by-life";
import { holdsAll } from "../search/text-match";
import { pagePath } from "../store/memory-paths";
import { dayNow, localDate } from "../time/zone-store";
import { daysOf } from "../time/zone-time";
import { notCapturedOf, readCoverage } from "../units/coverage";
import { asData } from "../units/unit-lines";
import { conversationLabel } from "../units/units";
import { voiceNames } from "../units/voice-units";
import type { NowInputs, OpenNow, Standing } from "./person-now";
import {
  isIn,
  isOnTheList,
  knowsOf,
  peopleListOf,
  personNowOf,
  reachPageOf,
  readLatest,
  rowOf,
} from "./person-now";
import type { Dated, PartInputs, PersonalParts } from "./person-page-parts";
import {
  evidenceLines,
  heardEvidence,
  noOne,
  nowReads,
  offersOf,
  partLines,
} from "./person-page-parts";

export {
  type Dated,
  ending,
  evidenceRead,
  heardEvidence,
  nowReads,
  offersOf,
  orNone,
  paged,
  type PartInputs,
  partLines,
  type PersonalParts,
  readOf,
} from "./person-page-parts";

// `bun life memory person [name]` and the connector's `read_people_and_organizations`: the people and organizations Life
// knows, and one of them: `now` and `latest` as data (`person-now.ts`), the page, what Life holds about them, their
// observations, episodes and recorded conversations, paged back by day.

const total = (rows: { n: number }[]) => rows.reduce((a, r) => a + r.n, 0);

const daysLine = (title: string, by: Map<string, number>) =>
  by.size > 0
    ? `; ${title}: ${[...by].map(([s, n]) => `${s} ${n} day${n === 1 ? "" : "s"}`).join(", ")}`
    : "";

/**
 * What Life holds about someone, by source and by month, and what it can't hold, so a short answer never reads as
 * "nothing happened": each month says the days a source of theirs (one that captures on its own and holds a unit
 * with them) was not captured (`notCapturedOf`). `timeline`: everything the person's answer pages through. With a
 * `span` (a year, or a month) only its months, without the sources and the closing line; `sourcesOnly`: those and
 * no months.
 */
export function heldLines(
  db: Database,
  ref: string,
  timeline: Dated[],
  { span, sourcesOnly }: { sourcesOnly?: boolean; span?: string } = {}
) {
  const visible = visibleSourceSqlOf("u.source");
  const units = db
    .query<
      { first: string; last: string; m: string; n: number; source: string },
      [string, string]
    >(
      `select substr(u.date, 1, 7) as m, u.source, count(*) as n, min(u.date) as first, max(u.date) as last
       from unit_people p join units u on u.id = p.unit where p.person = ? and ${visible.sql} group by m, u.source`
    )
    .all(ref, ...visible.args);
  const sources = [...Map.groupBy(units, (u) => u.source)].sort(
    (a, b) => total(b[1]) - total(a[1])
  );
  const inSpan = units.filter(
    (u) => typeof span !== "string" || span === "" || u.m.startsWith(span)
  );
  const byPeriod = Map.groupBy(inSpan, (u) => u.m);
  const dated = timeline.filter(
    (t) => typeof span !== "string" || span === "" || t.day.startsWith(span)
  );
  const periods = [
    ...new Set([...byPeriod.keys(), ...dated.map((t) => t.day.slice(0, 7))]),
  ].sort();
  const count = (p: string, kind: Dated["kind"]) =>
    dated.filter((t) => t.kind === kind && t.day.startsWith(p)).length;
  const [first] = periods;
  const coverage =
    typeof first === "string" && first !== ""
      ? readCoverage(
          db,
          `${first}-01`,
          typeof span === "string" && span !== "" && `${span}-12-31` < dayNow()
            ? `${span}-12-31`
            : dayNow()
        )
      : { days: new Map(), sources: [] };
  const theirs = coverage.sources.filter((c) =>
    sources.some(([s]) => s === c.name)
  );
  const missed = notCapturedOf(coverage.days, theirs);
  const since = (s: string) => theirs.find((c) => c.name === s)?.firstDay;
  const gapsOf = (p: string) => {
    const sum = {
      not_seen: new Map<string, number>(),
      unknown: new Map<string, number>(),
    };
    for (const [m, gaps] of missed) {
      for (const kind of ["not_seen", "unknown"] as const) {
        for (const [s, n] of m.startsWith(p) ? gaps[kind] : []) {
          sum[kind].set(s, (sum[kind].get(s) ?? 0) + n);
        }
      }
    }
    return (
      daysLine("not seen", sum.not_seen) + daysLine("unknown", sum.unknown)
    );
  };
  return [
    ...(typeof span === "string" && span !== ""
      ? []
      : [
          "What Life holds about them (older chats are only in the archive: `chats` with `who` and `from`):",
          ...sources.map(
            ([s, rows]) =>
              `- ${s}: ${total(rows)} units, ${rows.map((r) => r.first).sort()[0]} to ${rows
                .map((r) => r.last)
                .sort()
                .at(
                  -1
                )}${(since(s) ?? "") !== "" ? ` (Life holds it since ${since(s)})` : ""}`
          ),
        ]),
    ...(sourcesOnly === true
      ? []
      : [
          "By month (not seen, unknown: days a source of theirs was not captured, or Life cannot tell; never quiet days):",
          ...periods.map((p) => {
            const here = (byPeriod.get(p) ?? []).toSorted((a, b) => b.n - a.n);
            const by = [...Map.groupBy(here, (r) => r.source)]
              .sort((a, b) => total(b[1]) - total(a[1]))
              .map(([s, rows]) => `${s} ${total(rows)}`);
            return `- ${p}: ${total(here)} units${by.length > 0 ? ` (${by.join(", ")})` : ""}, ${count(p, "observation")} observations, ${count(p, "episode")} episodes${gapsOf(p)}`;
          }),
        ]),
    ...(typeof span === "string" && span !== ""
      ? []
      : ["Not in Life: calls, and time together that wasn't recorded."]),
  ];
}

/** What a read says without reading the person: why it is no part, or the part `conversation` (his alone: the summary starting at the turn `span`). Null for any other. */
async function answeredEarly(
  name: string,
  o: { before?: string; part: string; span?: string },
  offered: readonly string[]
) {
  const bad = partErrorOf(o, offered);
  if ((typeof bad === "string" && bad !== "") || o.part !== "conversation") {
    return typeof bad === "string" && bad !== "" ? [`(${bad})`] : null;
  }
  if (name !== OWNER.slice("person:".length)) {
    return ["(only person:me has conversation parts)"];
  }
  if (typeof o.span !== "string" || o.span === "") {
    return ["(no conversation summary starts at that turn)"];
  }
  return (
    (await conversationSummaryPart(o.span)) ?? [
      "(no conversation summary starts at that turn)",
    ]
  );
}

/** The ref a part read can open again: a person Life knows, whose id a ref can hold; never a name only heard. */
export function personRefOf(known: string | undefined, id: string) {
  const ref = `person:${id}`;
  return typeof known === "string" &&
    known !== "" &&
    SubjectRef.safeParse(ref).success
    ? ref
    : undefined;
}

/**
 * The people and organizations Life knows, and one of them read in parts (`read-part.ts`). With no name, the list
 * (`peopleListOf`): his directory's people and organizations and everyone with a page, ordered by closeness; with a
 * `query`, its matches and `others` (the people his Contacts name or Life inferred whose name is near it). With a
 * name, `now`, the default, as data (`personNowOf`): who they are to him, their reach, details, how each writes, what
 * their time together was about, their Situation, what is open with them (`matters`, from host) and the parts Life
 * holds; then the prose parts `page`, the parts an add-on supplies (`personal`: `persona`, `story`, `year`, `month`,
 * offered by the host while their add-on is on) and `evidence` (their observations, episodes and recorded
 * conversations, newest first by whole days, in a `span` and paged back by `before`), each ending with its next reads,
 * written by code; and `latest`, as data (`readLatest`). A name two people go by gives them as `candidates` with the
 * first's `now`; a name on no page nor directory entry is looked for among the voice server's speakers, and someone only heard
 * has no parts (nothing to address them by): `now` is their evidence (`heard`, paged back with `before`); a name no one
 * goes by says so (`noOne`) with the parties near it.
 */
export async function person(
  name?: string,
  o: {
    before?: string;
    byId?: boolean;
    part?: string;
    query?: string;
    span?: string;
  } = {},
  personal: PersonalParts = {},
  open: () => Promise<OpenNow> = () =>
    Promise.resolve({ matters: [], requestsForOwner: [] }),
  extraSituationRefs: (ref: string) => readonly string[] = () => []
): Promise<string | Record<string, unknown>> {
  if (typeof name !== "string" || name === "") {
    return await peopleList(await readPeople(), await open(), o.query);
  }
  // Pages go by whole local days: a day is never cut between two answers.
  const before = o.before?.slice(0, 10);
  const part =
    o.part ??
    ((typeof before === "string" && before !== "") ||
    (typeof o.span === "string" && o.span !== "")
      ? "evidence"
      : "now");
  const early = await answeredEarly(name, { before, part, span: o.span }, [
    ...CORE_READ_PARTS,
    ...Object.keys(personal),
  ]);
  if (early) {
    return asData(early);
  }
  const folks = await readPeople();
  const { refOf, truth } = folks;
  const {
    all: people,
    known,
    same,
  } = personFor(name, meant(name, folks), o.byId);
  const id = known ?? slugOf(name);
  const ref = `person:${id}`;
  const partRef = personRefOf(known, id);
  if (part === "latest") {
    return typeof partRef === "string" && partRef !== ""
      ? await readLatest(partRef, before, folks)
      : asData(['(no part "latest" for someone only heard)']);
  }
  if (part === "reach") {
    return readReachPart(partRef, folks, o.span);
  }
  // The person's own page, by its id: never one whose file name only holds the name.
  const file =
    typeof known === "string" && known !== ""
      ? Bun.file(pagePath(`person:${known}`))
      : undefined;
  const found =
    file && (await file.exists()) ? { text: await file.text() } : null;
  const mapped = truth.people.find((p) => p.id === id);
  const voicePersonId = mapped?.handles.voice;
  const episodes = withoutHiddenEpisodes(await readEpisodesWith(ref, refOf));
  // What each part needs, read before the index opens (nothing awaits while it is).
  const isNow = part === "now" && typeof partRef === "string" && partRef !== "";
  const readPart = READ_PARTS.find((p) => p === part) ?? "now";
  // `now` builds only the parts it offers a preview of (`knows`).
  const asked = isNow ? offersOf(personal).map((x) => x.part) : [readPart];
  const built: PartInputs["personal"][] = [];
  try {
    for (const p of asked) {
      built.push(personal[p]?.build(ref));
    }
  } catch (e) {
    // A part whose stored shape this version does not know: said, never read as empty.
    return asData([`(${thrownErrorOf(e).message})`]);
  }
  const personalOf = (p: string) => {
    const match = READ_PARTS.find((r) => r === p);
    return match ? built[asked.indexOf(match)] : undefined;
  };
  const gathered = isNow
    ? nowGathered(
        ref,
        folks,
        await open(),
        // His own situation may cite any episode (his leave him out of their people): its cited ids, looked up.
        ref === OWNER ? readStandingEpisodes : episodes,
        extraSituationRefs
      )
    : undefined;
  return await withStore((store) => {
    // A name on no page nor directory entry: the voice server's speakers it is part of.
    const voices = speakers(store);
    const heard =
      typeof known === "string" && known !== ""
        ? []
        : voices.filter((s) => nameKey(s.name).includes(nameKey(name)));
    if (!((typeof known === "string" && known !== "") || heard.length > 0)) {
      return noOne(name, people, voices, folks.partyOf);
    }
    if (
      (typeof partRef !== "string" || partRef === "") &&
      part !== "now" &&
      part !== "evidence"
    ) {
      return asData([
        `(no part "${part}" for someone only heard: read them with \`before\`)`,
      ]);
    }
    return withIndex<Record<string, unknown>>((db) => {
      const timeline = timelineOf(
        db,
        store,
        ref,
        episodes,
        typeof voicePersonId === "string" && voicePersonId !== ""
          ? [voicePersonId]
          : heard.map((s) => s.id),
        voiceNames(truth)
      );
      const page = () => pageBlock(db, found?.text ?? null, "in the evidence");
      const inputs: PartInputs = {
        before,
        fixed: part === "page" ? page() : [],
        heard,
        held: (show) => heldLines(db, ref, timeline, show),
        heldYears: heldYearsOf(db, ref),
        offers: offersOf(personal),
        part: readPart,
        personal: personalOf(readPart),
        ref: partRef,
        span: o.span,
        timeline,
        // Life's names add to the evidence alone: counts and `now` stay what is stored.
        named:
          partRef === undefined || part === "evidence"
            ? namedTimeline(db, ref)
            : undefined,
      };
      if (typeof partRef !== "string" || partRef === "") {
        return heardEvidence(inputs);
      }
      if (!gathered) {
        return partLines(inputs);
      }
      const more = {
        episodes: episodeTitlesOf(episodes, (r) => refOf(r) === ref),
        knows: knowsOf(nowReads(inputs), (p) =>
          knownLinesOf(p, inputs, page, personalOf)
        ),
      };
      if (same.length < 2) {
        return gathered(more, PART_CHARS);
      }
      // A shared name: the candidates (a quarter of the room at most; the list with `query` gives them all) wrap the first's `now`, which keeps to the room they leave.
      const all = same.map((p) => folks.partyOf(`person:${p.id}`));
      const candidates = within(
        all,
        PART_CHARS / 4,
        (x) => JSON.stringify(x).length + 1
      );
      const left = all.length - candidates.length;
      const wrapper = {
        candidates,
        ...(left > 0 ? { more: { candidates: left } } : {}),
      };
      const room = PART_CHARS - JSON.stringify({ ...wrapper, now: {} }).length;
      return { ...wrapper, now: gathered(more, room) };
    });
  });
}

/** The lines of one part `now` offers, for its first sentence (`knowsOf`). */
const knownLinesOf = (
  part: string,
  inputs: PartInputs,
  page: () => string[],
  personalOf: (part: string) => PartInputs["personal"]
) => {
  if (part === "page") {
    return page();
  }
  return part === "evidence"
    ? evidenceLines(inputs).body
    : (personalOf(part)?.(inputs) ?? []);
};

/** The years a unit of theirs is held in. */
const heldYearsOf = (db: Database, ref: string) => {
  const visible = visibleSourceSqlOf("u.source");
  return db
    .query<{ y: string }, [string, string]>(
      `select distinct substr(u.date, 1, 4) as y from unit_people p join units u on u.id = p.unit where p.person = ? and ${visible.sql}`
    )
    .all(ref, ...visible.args)
    .map((r) => r.y);
};

/** What `now` reads of one person before the index opens, as a function of what the index adds (episodes, knows). */
function nowGathered(
  ref: string,
  people: People,
  { matters, requestsForOwner: checks }: OpenNow,
  standing: Parameters<typeof readSituationNow>[1],
  extraSituationRefs: (ref: string) => readonly string[]
) {
  const { truth } = people;
  const asks =
    requestsWithoutMatterByPartyOf(checks, people.canon).get(
      people.canon(ref)
    ) ?? [];
  const row = rowOf(
    people.partyOf(ref),
    readStanding(levelsWith(people)),
    matters,
    asks.length > 0
  );
  const organization = truth.organizations.find(
    (x) => `person:${x.id}` === ref
  );
  // His Contacts read once, for reach and details.
  const cards = readCards(people)(ref);
  const reach = readReachOf(ref, people, cards);
  const details = detailsOf({
    contacts: cards,
    person: truth.people.find((p) => `person:${p.id}` === ref),
    refOf: detailRefOf(people),
  });
  const theirs = matters.filter((m) => isIn(m, ref));
  return (more: Pick<NowInputs, "episodes" | "knows">, chars: number) =>
    personNowOf(
      {
        ...more,
        ...personStyleOf(ref),
        details,
        matters: theirs,
        pictures: people.pictureChoicesOf(row.ref),
        requestsForOwner: asks,
        ...(organization
          ? {
              organization: {
                domains: organization.domains,
                people: organization.people.map((p) => ({
                  party: people.partyOf(`person:${p.id}`),
                  role: p.role,
                  ...(p.until === undefined ? {} : { until: p.until }),
                })),
              },
            }
          : {}),
        reach,
        row,
        situation: readSituationNow(
          ref,
          standing,
          people.refOf,
          extraSituationRefs
        ),
        today: dayNow(),
      },
      chars
    );
}

/** Every account `ref` is reached on, as `reachOf` works them out from his directory, Contacts (`cards`) and their chats. */
const readReachOf = (
  ref: string,
  people: People,
  cards = readCards(people)(ref)
) =>
  reachOf({
    cards,
    party: directoryPartiesOf(people.truth).find(
      (p) => `person:${p.id}` === ref
    ),
    seen: readSeenAccounts(ref),
  });

/** `reach`: every account of a person Life knows, from the `span`th on (`reachPageOf`), and the ref of the next page. */
function readReachPart(
  partRef: string | undefined,
  people: People,
  span = "0"
) {
  if (typeof partRef !== "string" || partRef === "") {
    return asData(['(no part "reach" for someone only heard)']);
  }
  return reachPageOf(readReachOf(partRef, people), Number(span), partRef);
}

/** Each ref's levels and last exchange, from one read of the exchange timestamps. */
const readStanding = (levels: ReturnType<typeof levelsWith>): Standing => ({
  lastExchangeAt: readLastExchanges(),
  levelOf: (ref) => levels.get(ref),
});

/**
 * The list (no name): his directory's people and organizations and everyone with a page, each once as they read
 * today, him left out, ordered by closeness (`peopleListOf`). With a `query`: those whose name or alias holds its
 * words or is near it, and `others`, the people near it his Contacts name or Life inferred.
 */
async function peopleList(
  people: People,
  { matters, requestsForOwner: checks }: OpenNow,
  query?: string
) {
  const { canon, truth } = people;
  const directory = directoryPartiesOf(truth);
  const refs = new Set(
    [
      ...directory.map((p) => canon(`person:${p.id}`)),
      ...(await pagedNow(people)),
    ].filter(isOnTheList)
  );
  const standing = readStanding(levelsWith(people));
  const asks = requestsWithoutMatterByPartyOf(checks, canon);
  const rowsOf = (list: Iterable<string>) =>
    peopleListOf(
      [...list].map((ref) =>
        rowOf(people.partyOf(ref), standing, matters, asks.has(ref))
      )
    );
  if (typeof query !== "string" || query === "") {
    return { people: rowsOf(refs) };
  }
  const holds = holdsAll(query);
  const aliases = new Map(
    directory.map((p) => [canon(`person:${p.id}`), p.aliases])
  );
  const near = people.candidatesFor(query);
  const matched = [...refs].filter(
    (ref) =>
      near.includes(ref) ||
      [people.nameOf(ref), ...(aliases.get(ref) ?? [])].some(holds)
  );
  return {
    others: [...new Set(near)]
      .filter((ref) => !refs.has(ref) && isOnTheList(ref))
      .map(people.partyOf),
    people: rowsOf(matched),
  };
}

/** What a person is in by Life's names alone, for the evidence. */
function namedTimeline(db: Database, ref: string): Dated[] {
  const { episodes, turns, units } = namedByLife(db, ref);
  const said = lifeNamesOfTurns(db, turns);
  const filed = new Set(
    latest(
      db,
      "join observation_subjects l on l.observation = o.id where l.subject = ?",
      ref,
      -1
    ).map((r) => r.id)
  );
  const facts = latest(
    db,
    "where o.ref in (select value from json_each(?))",
    JSON.stringify(turns),
    -1
  ).filter((r) => !filed.has(r.id));
  const candidates = withoutHiddenEpisodes(
    readEpisodesByIds(episodes, readCorrections())
  );
  const inEpisodes = lifeNamesOfEpisodes(db, candidates);
  // Only those whose own times hold a turn of theirs, and whose stored people lack them.
  const found = candidates.filter(
    (m) => inEpisodes.get(m.id)?.some((n) => n.person === ref) === true
  );
  const inUnits = lifeNamesOfUnits(db, units);
  return [
    ...facts.map((r) => ({
      day: r.date,
      kind: "observation" as const,
      line: observationLine(r, said),
    })),
    ...found.map((m) => ({
      day: daysOf(m)[0],
      kind: "episode" as const,
      line: episodeLine(m, inEpisodes),
    })),
    ...unitRowsOf(db, units).map((u) => ({
      day: u.date,
      kind: "conversation" as const,
      line: unitLine(u, inUnits),
    })),
  ];
}

/** One timeline, newest first: the person's observations, episodes and recorded conversations. */
function timelineOf(
  db: Database,
  store: Parameters<typeof speakers>[0],
  ref: string,
  episodes: Episode[],
  voiceIds: string[],
  byId: Map<string, string>
): Dated[] {
  const deletions = deletionsNow();
  const voiceScope = voiceDeletionScopeOf(deletions);
  return [
    ...latest(
      db,
      "join observation_subjects l on l.observation = o.id where l.subject = ?",
      ref,
      -1
    ).map((r) => ({
      day: r.date,
      kind: "observation" as const,
      line: observationLine(r),
    })),
    ...episodes.toReversed().map((m) => ({
      day: daysOf(m)[0],
      kind: "episode" as const,
      line: episodeLine(m),
    })),
    // Recorded conversations are voice's: they hide with it, and with any deletion covering their turns.
    ...(isSourceHidden("voice")
      ? []
      : conversationsWith(store, voiceIds, byId).filter(
          (c) =>
            !isVoiceConversationDeleted(
              store,
              { id: c.id, personIds: voiceIds, startedAt: c.start_at },
              deletions,
              voiceScope
            )
        )
    ).map((c) => ({
      day: localDate(c.start_at),
      kind: "conversation" as const,
      line: `- ${c.id} ${localDate(c.start_at)}: ${conversationLabel(c.start_at, c.names)}`,
    })),
  ].toSorted((a, b) => b.day.localeCompare(a.day));
}

/** A person's style as their page gives it: its lines, and the digest a draft to them carries (or that it is being made). */
function personStyleOf(ref: string) {
  const style = styleForChat(ref);
  return isBeingMade(style)
    ? { communicationStyle: [], communicationStyleState: style }
    : {
        communicationStyle: style.lines,
        communicationStyleState: { digest: style.digest },
      };
}
