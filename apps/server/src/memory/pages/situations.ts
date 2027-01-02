import { existsSync, readFileSync } from "node:fs";

import { daysBefore } from "../../core/clock";
import { digest } from "../../core/hash";
import { endingAtNewest } from "../../core/lists";
import type { Correction } from "../../records/correction";
import type { Episode } from "../../records/episode";
import type { Situation } from "../../records/situation";
import {
  deletionsNow,
  readCorrections,
  refuseIfCorrectedSince,
  refuseIfDeletedSince,
} from "../corrections/corrections";
import { isHiddenUntilRedone, shownKeyOf } from "../corrections/deletions";
import { hiddenIdsOf, observationStatusOf } from "../corrections/status-folds";
import { readBy } from "../episodes/read-episodes";
import { OWNER, readMayKeep } from "../identity/read-truth";
import {
  readEpisodeLinesForUnits,
  readObservationsByIds,
  readObservationsForUnits,
  readObservationsInRange,
  readRecentEpisodesForPeople,
} from "../index/memory-reads";
import {
  contextPeopleBy,
  levelsWith,
  pagedNow,
  personallyClose,
} from "../people/closeness";
import { peopleReadsOf } from "../people/people-reads";
import type { People } from "../people/read-people";
import { readPeople } from "../people/read-people";
import { lifeRefsOf } from "../refs/refs";
import { refContext } from "../runs/model-context";
import {
  begin,
  derivedRecordWriter,
  inBatches,
  inputsOf,
  readsOf,
} from "../runs/run";
import { runAt } from "../runs/run-ids";
import { pagePath, SITUATIONS, situationPath } from "../store/memory-paths";
import { localDate, localTime } from "../time/zone-store";
import { daysOf } from "../time/zone-time";
import { citesOf } from "./page-format";
import {
  isHeldBy,
  OWNER_SITUATION_PROMPT,
  promptNameNow,
  readSituation,
  SITUATION_PROMPT,
  situationPartsOf,
  withKeptParts,
} from "./situation-parts";

// `bun life memory situations`: the situation step (docs/architecture.md, "The pipeline"), through the day and at night.
// For him, each person with a page and each organization of his directory, one call reads the page, their story and
// persona (while the `histories` and `personas` add-ons are on) and the DAYS days of episodes with them that end at their
// newest, the last FACT_DAYS with the facts read from them, and writes what is true now, as Markdown parts to him, each
// citing what it rests on (a fact of those days that sits in no episode, often a mail, comes with the page): the page he
// sees when opening them, and his own is what the main session is told with an ask.
// A situation is rebuilt whole, and only when what it was shown changed (`situationInputOf`): its episodes and facts, the
// page, the persona and the prompt's variant, never the story (another summary) or today's date
// (.claude/rules/memory.md, "A summary is redone only when…"). His own alone is shown its last version (`lastPartsOf`), to
// keep by number the lines that still stand (`withKeptParts`), so the main session is told only what moved; the others are written from nothing. One with nothing new costs no call,
// ever. Nothing is sent.

/** Days of episodes a situation reads, ending at the newest; older ones live on in the page and the story. */
const DAYS = 30;
/** Of those, the newest days whose episodes come with their facts: the detail an episode's few sentences leave out. */
const FACT_DAYS = 10;

/** The episodes a subject's situation reads: all those with them in the `DAYS` days ending at the newest of them (which may be months ago). */
export const situationEpisodesOf = (
  all: Episode[],
  isWith: (m: Episode) => boolean
) => endingAtNewest(all.filter(isWith), (m) => daysOf(m)[1], DAYS);

/** A fact as the call is shown it, under its episode: when it was said, by whom, and what he said of it since. */
export interface ShownFact {
  at: string;
  by: string;
  /** His correction of it, in his words when he gave any: it wins over every other line that says the same. */
  ownerSays?: string;
  text: string;
}

/** The facts read from each episode, by its id. */
export type FactsByEpisode = ReadonlyMap<
  string,
  readonly (ShownFact & { id: string })[]
>;

/** Whether only an episode's frame is left: its words were told from some he deleted since (`withoutDeletedWords`). */
const isWithoutWords = (m: Episode) => m.title === "";

/**
 * The episodes a situation may be told of: one told from words he deleted since loses its own words, and stands on the
 * facts still held of it (each hidden by its own deletion), or goes with none. Its day may never be read again.
 */
export const withoutDeletedWords = (
  episodes: Episode[],
  facts: FactsByEpisode,
  deleted: Parameters<typeof isHiddenUntilRedone>[2]
) =>
  episodes.flatMap((m) => {
    if (
      !isHiddenUntilRedone(
        shownKeyOf.episode(m.id),
        runAt(m.madeBy.run),
        deleted
      )
    ) {
      return [m];
    }
    return facts.has(m.id) ? [{ ...m, place: null, title: "", what: "" }] : [];
  });

/** An episode as the situation call is shown it, names as of now. */
const episodeInput = (
  m: Episode,
  nameOf: (ref: string) => string,
  facts: FactsByEpisode
) => ({
  day: m.start ?? m.day,
  id: m.id,
  people: m.people.map((p) => nameOf(p.ref)),
  place: m.place,
  ...(isWithoutWords(m) ? {} : { title: m.title, what: m.what }),
  ...(facts.has(m.id)
    ? { facts: facts.get(m.id)?.map(({ id: _, ...fact }) => fact) }
    : {}),
});

/** The facts a call over `episodes` is shown: those of the last `FACT_DAYS`, and of one left without its own words, which has only its facts to say, however old. */
const shownFactsOf = (episodes: Episode[], facts: FactsByEpisode) => {
  const withFacts = new Set(
    [
      ...endingAtNewest(episodes, (m) => daysOf(m)[1], FACT_DAYS),
      ...episodes.filter(isWithoutWords),
    ].map((m) => m.id)
  );
  return new Map([...facts].filter(([id]) => withFacts.has(id)));
};

/** What backs `episodes` as a call is shown them: their units, and only the facts it sees, or a line kept from the last version could outlive its fact. */
export const backingRefsOf = (episodes: Episode[], facts: FactsByEpisode) => {
  const shown = shownFactsOf(episodes, facts);
  return episodes.flatMap((m) => [
    ...m.units,
    ...(shown.get(m.id) ?? []).map((f) => f.id),
  ]);
};

const PAGE_LINE = "page-line:";

/** What each ref a part may cite was read as, by digest: the page line by line, its loose facts among them, and each episode whole, with the facts shown of it. */
export const wordsReadByRefOf = (
  page: { ref: string; text: string },
  episodes: ReturnType<typeof situationInputOf>["episodes"]
): ReadonlyMap<string, readonly string[]> =>
  new Map([
    [
      page.ref,
      [...new Set(page.text.split("\n"))].map(
        (line) => `${PAGE_LINE}${digest("sha256", line, 16)}`
      ),
    ],
    ...episodes.map((m): [string, string[]] => [
      m.id,
      [`read:${digest("sha256", JSON.stringify(m), 16)}`],
    ]),
  ]);

/**
 * What a situation's digest holds: its episodes with their facts, the page's digest and, while the `personas` add-on is
 * on, the persona's readings (their text, not their backing, which moves with the clock); never the clock itself.
 */
export const situationInputOf = (
  episodes: Episode[],
  nameOf: (ref: string) => string,
  page = "",
  persona: PersonaReading[] = [],
  facts: FactsByEpisode = new Map()
) => {
  const shown = shownFactsOf(episodes, facts);
  return {
    episodes: episodes.map((m) => episodeInput(m, nameOf, shown)),
    page: digest("sha256", page, 16),
    persona: persona.map(({ facet, text }) => ({ facet, text })),
  };
};

/**
 * What a situation is told of a fact, by where it stands: nothing of one deleted, replaced, superseded by a newer one or
 * unimportant to him; one he said is wrong or outdated comes with his word, since an episode or the page may still say it.
 */
export const ownerWordOn = (
  id: string,
  s: ReturnType<typeof observationStatusOf>
): { ownerSays?: string } | null => {
  if (s.state === "active") {
    return {};
  }
  if (s.state === "hidden" && s.correction === "wrong") {
    return { ownerSays: ["wrong", s.note].filter(Boolean).join(": ") };
  }
  return s.state === "retired" && s.by === id
    ? { ownerSays: `no longer true: ${s.why}` }
    : null;
};

/** A fact that sits in no episode (a mail, a chat line nothing was told of), with who it is about or from. */
export type LooseFact = ShownFact & {
  /** The pages he took it off. */
  hiddenOn: readonly string[];
  id: string;
  refs: string[];
  unit: string;
};

/** Of `facts`, those of no episode: none whose unit is `told` in one, nor sat in one of `lines` he hid or deleted (`hidden`), which would bring it back. */
export const inNoEpisode = <T extends { unit: string }>(
  facts: readonly T[],
  told: { has: (unit: string) => boolean },
  lines: readonly Pick<Episode, "id" | "units">[],
  hidden: ReadonlySet<string>
) => {
  const gone = new Set(lines.flatMap((m) => (hidden.has(m.id) ? m.units : [])));
  return facts.filter((f) => !(told.has(f.unit) || gone.has(f.unit)));
};

/** The facts read from `episodes`, each under the one episode it sits with (`readBy`), and the loose ones of the `DAYS` days ending at the newest of them; oldest first. */
async function readFactsOf(
  episodes: Episode[],
  people: People
): Promise<{ facts: FactsByEpisode; loose: LooseFact[] }> {
  const by = readBy(episodes);
  const reads = peopleReadsOf(people);
  const shownOf = async ({
    all,
    statusInputs,
  }: Awaited<ReturnType<typeof readObservationsForUnits>>) => {
    const told = new Map(
      all.flatMap((o) => {
        const status = observationStatusOf(o, statusInputs);
        const word = ownerWordOn(o.id, status);
        return word
          ? [
              [
                o.id,
                { hiddenOn: "hiddenOn" in status ? status.hiddenOn : [], word },
              ] as const,
            ]
          : [];
      })
    );
    return (await reads.project(all.filter((o) => told.has(o.id))))
      .toSorted((a, b) => a.at.localeCompare(b.at))
      .map((o) => ({
        fact: {
          at: localTime(o.at),
          by: people.nameOf(o.speaker),
          id: o.id,
          text: o.text,
          ...told.get(o.id)?.word,
        },
        hiddenOn: told.get(o.id)?.hiddenOn ?? [],
        refs: [o.speaker, ...o.subjects].map((ref) => people.refOf(ref)),
        unit: o.unit,
      }));
  };
  const sitting = await shownOf(
    await readObservationsForUnits(reads, { unitIds: [...by.keys()] })
  );
  const newest = episodes
    .map((m) => daysOf(m)[1])
    .reduce((a, d) => (d > a ? d : a), "");
  // shortcut: one window for everyone, so someone unseen for longer loses these before their episodes, which rebuilds their page once more; give each their own if it shows.
  const recent = newest
    ? await shownOf(
        await readObservationsInRange(reads, {
          from: daysBefore(newest, DAYS),
          to: "9999-12-31",
        })
      )
    : [];
  return {
    facts: new Map(
      [...Map.groupBy(sitting, (f) => by.get(f.unit)?.id ?? "")].map(
        ([id, list]) => [id, list.map((f) => f.fact)]
      )
    ),
    loose: inNoEpisode(
      recent,
      by,
      readEpisodeLinesForUnits({ unitIds: recent.map((f) => f.unit) }),
      hiddenIdsOf(people.corrections)
    ).map(({ fact, ...rest }) => ({ ...fact, ...rest })),
  };
}

/** The loose facts `ref`'s situation is told of: all of them for him, else those about or from them; none he took off that page. */
export const looseFactsOf = (ref: string, loose: readonly LooseFact[]) =>
  loose.filter(
    (f) => (ref === OWNER || f.refs.includes(ref)) && !f.hiddenOn.includes(ref)
  );

/**
 * The page as the call reads it, with the loose facts under it: a part resting on one cites the page, which every reader
 * resolves, and a later one wins over the page and an older episode as the prompt says.
 */
export const pageWithLooseFacts = (
  page: string,
  loose: readonly LooseFact[]
) =>
  loose.length === 0
    ? page
    : [
        page,
        "## Facts of these days that sit in no episode (when, who said or wrote it: what), not lines of the page: read them in time order with the episodes",
        ...loose.map(
          (f) =>
            `- ${f.at}, ${f.by}: ${f.text}${f.ownerSays === undefined ? "" : ` (corrected: ${f.ownerSays})`}`
        ),
      ]
        .filter(Boolean)
        .join("\n");

/** What a person's persona says to the call, to tell what repeats from what is new: handed in by the host (`personal/`). */
export interface PersonaReading {
  backing: string;
  facet: string;
  text: string;
}

/** What the host hands the step from `personal/`, which memory cannot read: the persona's readings, the story's text, and any live add-on cite refs. */
export interface SituationReadings {
  extraLiveOf: (ref: string) => readonly string[];
  personaOf: (ref: string, today: string) => PersonaReading[] | undefined;
  storyOf: (ref: string) => string | undefined;
}

/**
 * Who has a situation (`subjects`: him, everyone with a page and each organization of his directory, whose files are
 * kept) and who gets a call (`targets`: those of them with an episode, each with theirs).
 */
export const targetsOf = (
  subjects: Iterable<string>,
  all: Episode[],
  refOf: (ref: string) => string
) => {
  const kept = [...new Set([OWNER, ...subjects])];
  return {
    kept,
    targets: kept.flatMap((ref) => {
      const episodes = situationEpisodesOf(
        all,
        (m) => ref === OWNER || m.people.some((p) => refOf(p.ref) === ref)
      );
      return episodes.length > 0 ? [{ episodes, ref }] : [];
    }),
  };
};

/** His words on what Life may keep, as a ref in `shown`: a page written under other words seeds nothing. */
export const mayKeepRefOf = (mayKeep?: string) =>
  `may-keep:${mayKeep === undefined ? "none" : digest("sha256", mayKeep, 16)}`;

/**
 * The parts of his page's last version the next one may keep. None, and it is written from nothing, unless that version
 * was built earlier this local day (a wrong line lives a day at most), is still shown (no deletion reached it) under the
 * prompt variant and the retention words in force, with no correction of his newer than it. Then each part whose every
 * source reads now as it did then (`wordsReadByRefOf`): one told anew, or a fact of it gone, takes the parts resting on
 * it, and no other. The page may have gained lines since, as there may be new episodes: the writer judges what they change.
 */
export function lastPartsOf(
  read: ReadonlyMap<string, readonly string[]>,
  {
    corrections,
    mayKeep,
    today,
  }: {
    corrections: readonly Correction[];
    mayKeep: string | undefined;
    today: string;
  }
) {
  const last = readSituation(OWNER);
  if (
    !last ||
    localDate(last.built) !== today ||
    last.madeBy.prompt !== promptNameNow(OWNER_SITUATION_PROMPT, mayKeep) ||
    corrections.some((c) => Date.parse(c.at) > Date.parse(last.built))
  ) {
    return [];
  }
  const shown = new Set(last.shown);
  const pageThen = last.shown.filter((s) => s.startsWith(PAGE_LINE));
  const pageNow = new Set(read.get(OWNER));
  const isPageKept =
    pageThen.length > 0 && pageThen.every((line) => pageNow.has(line));
  const readsTheSame = (ref: string) =>
    ref === OWNER
      ? isPageKept
      : (read.get(ref)?.every((words) => shown.has(words)) ?? false);
  return shown.has(mayKeepRefOf(mayKeep))
    ? last.parts.filter((p) =>
        [...p.cites, ...lifeRefsOf(p.markdown)].every(readsTheSame)
      )
    : [];
}

async function situationTargets() {
  const people = await readPeople();
  const subjects = [
    ...(await pagedNow(people)),
    ...people.truth.organizations.map((o) => `person:${o.id}`),
  ];
  const recent = readRecentEpisodesForPeople(
    [OWNER, ...subjects],
    DAYS,
    people,
    0,
    undefined,
    { includeStale: true }
  );
  const { facts, loose } = await readFactsOf(recent, people);
  const all = withoutDeletedWords(recent, facts, deletionsNow());
  return {
    facts,
    levels: levelsWith(people),
    loose,
    people,
    ...targetsOf(subjects, all, people.refOf),
  };
}

/** What a situation's call is shown, and the refs a part may cite: the page, the story while there is one, the episodes. */
const callOf = (
  t: { episodes: Episode[]; ref: string },
  digested: ReturnType<typeof situationInputOf>,
  shown: {
    page: string;
    persona: PersonaReading[] | undefined;
    story: string | undefined;
    today: string;
  }
) => ({
  input: {
    episodes: digested.episodes,
    page: { ref: t.ref, text: shown.page },
    // To tell what repeats from what is new (its prompt part is cut while the add-on is off).
    ...(shown.persona === undefined ? {} : { persona: shown.persona }),
    ...(typeof shown.story === "string" && shown.story !== ""
      ? { story: { ref: `${t.ref}/story`, text: shown.story } }
      : {}),
    today: shown.today,
  },
  /** What a part may cite: never a unit or a fact, which no reader resolves. */
  citable: new Set([
    t.ref,
    ...(typeof shown.story === "string" && shown.story !== ""
      ? [`${t.ref}/story`]
      : []),
    ...t.episodes.map((m) => m.id),
  ]),
});

/** The page as it stands now, before the night rewrites it: no line resting on a fact he deleted, hid or said is outdated. */
async function readPageText(ref: string, people: People) {
  if (!existsSync(pagePath(ref))) {
    return "";
  }
  const lines = readFileSync(pagePath(ref), "utf8").split("\n");
  const { all, statusInputs } = await readObservationsByIds(
    [...new Set(lines.flatMap(citesOf))],
    peopleReadsOf(people)
  );
  const gone = new Set(
    all.flatMap((o) => {
      const s = observationStatusOf(o, statusInputs);
      return s.state === "deleted" ||
        s.state === "hidden" ||
        (s.state === "retired" && s.by === o.id)
        ? [o.id]
        : [];
    })
  );
  return lines.filter((l) => !citesOf(l).some((id) => gone.has(id))).join("\n");
}

export async function situations({ personaOf, storyOf }: SituationReadings) {
  const step = await begin("situation", "main", { prompt: SITUATION_PROMPT });
  const mayKeep = readMayKeep();
  const { facts, kept, levels, loose, people, targets } =
    await situationTargets();
  const refs = refContext(
    people,
    personallyClose(levels),
    contextPeopleBy(levels)
  );
  const writer = derivedRecordWriter();
  await inBatches(targets, step, (t, dir) =>
    step.attempt(
      async () => {
        const persona = personaOf(t.ref, step.today);
        const theirs = looseFactsOf(t.ref, loose);
        const page = await readPageText(t.ref, people);
        const text = pageWithLooseFacts(page, theirs);
        const digested = situationInputOf(
          t.episodes,
          people.nameOf,
          text,
          persona ?? [],
          facts
        );
        // His words on what Life may keep are an input: adding or changing them rebuilds the situation.
        const prompt =
          t.ref === OWNER ? OWNER_SITUATION_PROMPT : SITUATION_PROMPT;
        const inputs = inputsOf(promptNameNow(prompt, mayKeep), {
          ...digested,
          ...(mayKeep === undefined ? {} : { mayKeep }),
        });
        if (readSituation(t.ref)?.inputs === inputs) {
          return;
        }
        // The story is another summary: shown, never in the digest (.claude/rules/memory.md, "A summary is redone only when…").
        const { citable, input } = callOf(t, digested, {
          page: text,
          persona,
          story: t.ref === OWNER ? undefined : storyOf(t.ref),
          today: step.today,
        });
        // Before the call too: one refused after it is paid for nothing.
        refuseIfDeletedSince(step.now);
        const read = wordsReadByRefOf({ ref: t.ref, text }, digested.episodes);
        const rests = [
          ...citable,
          ...backingRefsOf(t.episodes, facts),
          ...theirs.flatMap((f) => [f.unit, f.id]),
          ...(t.ref === OWNER
            ? [mayKeepRefOf(mayKeep), ...[...read.values()].flat()]
            : []),
        ];
        // Prior wording is never evidence for a quote, number or citation.
        const last =
          t.ref === OWNER
            ? lastPartsOf(read, {
                corrections: readCorrections(),
                mayKeep,
                today: step.today,
              }).filter(isHeldBy(citable, input))
            : [];
        const reply = await step.ask({
          context: refs.context,
          dir,
          input:
            last.length > 0
              ? {
                  ...input,
                  wording: last.map(({ markdown }, i) => ({
                    n: i + 1,
                    markdown,
                  })),
                }
              : input,
          prompt,
          // The page, the story and the episodes are Life's own lines.
          reads: readsOf([
            { source: "memory", unit: t.ref },
            ...t.episodes.map((m) => ({
              source: "memory" as const,
              unit: m.id,
            })),
          ]),
        });
        refuseIfDeletedSince(step.now);
        if (last.length > 0) {
          refuseIfCorrectedSince(step.now);
        }
        const situation: Situation = {
          built: step.now.toISOString(),
          inputs,
          madeBy: step.madeBy(prompt),
          parts: situationPartsOf(withKeptParts(reply, last), citable, input),
          schemaVersion: 2,
          shown: rests,
          subject: t.ref,
        };
        await writer.write(situationPath(t.ref), situation);
      },
      { page: t.ref }
    )
  );
  // A situation whose person has no page any more, or whose organization left his directory, goes.
  const counts = await writer.prune(
    SITUATIONS,
    new Set(kept.map((ref) => situationPath(ref)))
  );
  return step.end({
    ...counts,
    situations: targets.length,
  });
}

export { projectSituations } from "./project-situations";
