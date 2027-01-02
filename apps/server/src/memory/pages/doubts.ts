import { clock } from "../../core/clock";
import type { Episode } from "../../records/episode";
import type { FactCheck } from "../../records/fact-check";
import type { Observation } from "../../records/observation";
import {
  isCitedOnlyByFrozen,
  observationStatusOf,
  shows,
} from "../corrections/status-folds";
import {
  readEpisodesForUnits,
  readEpisodesOverlapping,
  readObservationsForUnits,
  readObservationsInRange,
} from "../index/memory-reads";
import { pagedNow } from "../people/closeness";
import { peopleReadsOf } from "../people/people-reads";
import type { People } from "../people/read-people";
import { readPeople } from "../people/read-people";
import { when } from "../time/zone-time";
import { placed } from "./page-format";
import { forReaders } from "./status-inputs";

// What the memory holds in words (`memoryLinesNow`, which the eval judges too). Who he is asked about is `readRequestsForOwner`'s
// (`owner-request-model.ts`).

/** A local `YYYY-MM-DD[ HH:MM]` as he'd say it: "7 Sep 23:00", with the year when it isn't this one. */
export const plain = (t: string) =>
  `${when(t.slice(0, 10)).date}${t.startsWith(String(clock().getFullYear())) ? "" : ` ${t.slice(0, 4)}`}${t.slice(10)}`;

/** An episode in plain words: "Dinner, 7 Sep 20:00–22:30, at Chez Paul; with Zoé; told Dad." */
export function episodeText(m: Episode, name: (ref: string) => string) {
  const end =
    m.end?.startsWith(m.start?.slice(0, 10) ?? "-") === true
      ? m.end.slice(11)
      : typeof m.end === "string" && m.end !== ""
        ? plain(m.end)
        : undefined;
  const time = [
    typeof m.start === "string" && m.start !== "" ? plain(m.start) : undefined,
    end,
  ]
    .filter(Boolean)
    .join("–");
  const roles = (["with", "organizer", "told"] as const)
    .map((role) => {
      const them = m.people
        .filter((p) => p.role === role)
        .map((p) => name(p.ref));
      return them.length > 0 ? `; ${role} ${them.join(", ")}` : "";
    })
    .join("");
  return `${m.title}${time && `, ${time}`}${typeof m.place === "string" && m.place !== "" ? `, at ${m.place}` : ""}${roles}.`;
}

/** Where an episode is checked: the one person with a page it was with (as who.ts says today), else `episodes`. */
export function episodeGroup(
  m: Episode,
  paged: ReadonlySet<string>,
  refOf: (ref: string) => string
) {
  const withPage = new Set(
    m.people.flatMap((p) => (p.role === "with" ? [refOf(p.ref)] : []))
  ).intersection(paged);
  const [first] = withPage;
  return withPage.size === 1 && first !== undefined ? first : "episodes";
}
type Draft = Omit<FactCheck, "at" | "schemaVersion">;

/** The guessed people a line rests on (`isGuess`, folded as read today), each once: the one rule for "who it is about is only guessed". */
export const guessedOf = (
  o: Pick<Observation, "about" | "subjects">,
  people: Pick<People, "isGuess" | "refOf">
) => [
  ...new Set(
    [o.about, ...o.subjects].flatMap((ref) =>
      typeof ref === "string" && ref !== "" && people.isGuess(ref)
        ? [people.refOf(ref)]
        : []
    )
  ),
];

export type MemoryLine = Omit<Draft, "group"> & {
  group: Draft["group"] | null;
  importance: number;
};

/** A fact check's `kind` for an observation: its modality when plan or reported, else a fact. */
export const factCheckKindOf = (o: {
  modality?: string | null;
}): "fact" | "plan" | "reported" =>
  o.modality === "plan" || o.modality === "reported" ? o.modality : "fact";

/** Scope of `memoryLinesNow`: either a calendar day range or an explicit set of units (and optional extra ids). */
export type MemoryLinesScope =
  | { from: string; to: string }
  | { extraIds?: readonly string[]; units: readonly string[] };

/**
 * What the memory holds now within `scope`, in the words it is stated and judged in: the active observations and the episodes.
 * `group` is where the owner would rate it, or null: an observation's home page when it is a line there (`placed`,
 * not hidden on it); an episode's `episodeGroup`.
 */
export async function memoryLinesNow(
  scope: MemoryLinesScope
): Promise<MemoryLine[]> {
  const people = await readPeople();
  const { observations, statusInputs: computed } =
    "from" in scope
      ? await readObservationsInRange(peopleReadsOf(people), scope)
      : await readObservationsForUnits(peopleReadsOf(people), {
          extraIds: scope.extraIds,
          unitIds: scope.units,
        });
  const statusInputs = await forReaders(computed);
  const paged = await pagedNow(people);
  const { homes } = placed(observations, people.truth, paged);
  const home = new Map(
    [...homes].flatMap(([page, list]) => list.map(({ o }) => [o.id, page]))
  );
  const episodes =
    "from" in scope
      ? readEpisodesOverlapping(scope, people.corrections)
      : readEpisodesForUnits(
          { extraIds: scope.extraIds, unitIds: scope.units },
          people.corrections
        );
  const facts = observations.flatMap((o) => {
    const s = observationStatusOf(o, statusInputs);
    // Never asked about what only a section whose add-on is off cites (`isCitedOnlyByFrozen`).
    if (s.state !== "active" || isCitedOnlyByFrozen(o, statusInputs)) {
      return [];
    }
    const page = home.get(o.id);
    return [
      {
        date: o.date,
        group:
          typeof page === "string" && page !== "" && shows(s, page)
            ? page
            : null,
        importance: o.importance,
        kind: factCheckKindOf(o),
        ref: o.id,
        source: o.source.channel,
        text:
          typeof o.when === "string" && o.when !== ""
            ? `${o.text} (for ${plain(o.when)})`
            : o.text,
        units: [o.unit],
      },
    ];
  });
  return [
    ...facts,
    ...episodes.map((m) => ({
      date: m.day,
      group: episodeGroup(m, paged, people.refOf),
      importance: m.importance,
      kind: "episode" as const,
      ref: m.id,
      source: null,
      text: episodeText(m, people.nameOf),
      units: m.units,
    })),
  ];
}
