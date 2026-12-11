import { readdir } from "node:fs/promises";
import { shownKeyOf } from "../corrections/deletions";
import { OWNER } from "../identity/read-truth";
import { SITUATIONS, situationPath } from "../store/memory-paths";
import { readSituation, situationPartsNow } from "./situation-parts";
import { SITUATION_PROMPT } from "./situations";

/** The episodes there are, as a reader holds them: their ids and people. */
type StandingEpisodes = readonly {
  id: string;
  people: readonly { ref: string }[];
}[];

/**
 * Someone's situation parts a reader may show (search and a person's read alike): those whose every cited episode stands
 * among `episodes` (`episodesNow`, or a function of the cited ids) and, for anyone but him, is still with them (`refOf`
 * reads its people as of today; his episodes leave him out of their people, so his own may cite any); a part may also
 * cite their page and their story. Only when made by the prompt variant the add-ons choose now.
 */
const readSituationNow = (
  ref: string,
  episodes: StandingEpisodes | ((cited: string[]) => StandingEpisodes),
  refOf: (ref: string) => string,
  extraLiveOf: (ref: string) => readonly string[]
) => {
  const cited = [
    ...new Set(readSituation(ref)?.parts.flatMap((p) => p.cites) ?? []),
  ];
  const live = new Set([
    ref,
    ...extraLiveOf(ref),
    ...(typeof episodes === "function" ? episodes(cited) : episodes)
      .filter(
        (m) => ref === OWNER || m.people.some((p) => refOf(p.ref) === ref)
      )
      .map((m) => m.id),
  ]);
  return situationPartsNow(
    situationPath(ref),
    shownKeyOf.situation(ref),
    SITUATION_PROMPT,
    live
  );
};

/** Who has a situation: by their ref, sorted (a folder listing has no order). */
const readSituationRefs = async () =>
  (await readdir(SITUATIONS).catch(() => [] as string[]))
    .filter((f) => f.endsWith(".json"))
    .map((f) => `person:${f.slice(0, -".json".length)}`)
    .toSorted();

export { readSituationNow, readSituationRefs };
