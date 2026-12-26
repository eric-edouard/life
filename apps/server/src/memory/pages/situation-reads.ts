import { readdir } from "node:fs/promises";

import type { SituationPart } from "../../records/situation";
import { shownKeyOf } from "../corrections/deletions";
import { readStandingEpisodes } from "../episodes/person-episodes";
import { OWNER } from "../identity/read-truth";
import { SITUATIONS, situationPath } from "../store/memory-paths";
import { localTime } from "../time/zone-store";
import { readRecentSleep } from "./recent-sleep";
import {
  OWNER_SITUATION_PROMPT,
  partsCitingOnly,
  promptNameNow,
  readSituation,
  SITUATION_PROMPT,
  situationPartsNow,
} from "./situation-parts";

/** The episodes there are, as a reader holds them: their ids and people. */
export type StandingEpisodes = readonly {
  id: string;
  people: readonly { ref: string }[];
}[];

/** Someone's stored situation parts, when made by the prompt variant the add-ons choose now. */
const readSituationParts = (ref: string) =>
  situationPartsNow(
    situationPath(ref),
    shownKeyOf.situation(ref),
    ref === OWNER ? OWNER_SITUATION_PROMPT : SITUATION_PROMPT
  );

/** The ids of the episodes `parts` cite, once each. */
const citedOf = (parts: readonly SituationPart[]) => [
  ...new Set(parts.flatMap((p) => p.cites)),
];

/**
 * Of someone's `parts`, those a reader may show (search and a person's read alike): those whose every cited episode
 * stands among `episodes` and, for anyone but him, is still with them (`refOf` reads its people as of today; his
 * episodes leave him out of their people, so his own may cite any); a part may also cite their page and their story.
 */
const standingPartsOf = (
  ref: string,
  parts: readonly SituationPart[],
  episodes: StandingEpisodes,
  refOf: (ref: string) => string,
  extraLiveOf: (ref: string) => readonly string[]
) =>
  partsCitingOnly(
    parts,
    new Set([
      ref,
      ...extraLiveOf(ref),
      ...episodes
        .filter(
          (m) => ref === OWNER || m.people.some((p) => refOf(p.ref) === ref)
        )
        .map((m) => m.id),
    ])
  );

/** Someone's situation parts a reader may show (`standingPartsOf`); `episodes`: `episodesNow`, or a function of the cited ids. */
const readSituationNow = (
  ref: string,
  episodes: StandingEpisodes | ((cited: string[]) => StandingEpisodes),
  refOf: (ref: string) => string,
  extraLiveOf: (ref: string) => readonly string[]
) => {
  const parts = readSituationParts(ref);
  return standingPartsOf(
    ref,
    parts,
    typeof episodes === "function" ? episodes(citedOf(parts)) : episodes,
    refOf,
    extraLiveOf
  );
};

/** His own situation as the main session is told it: its words, without their cites, and when they were written, local time. */
const readOwnerSituationNow = () => {
  const built = readSituation(OWNER)?.built;
  return {
    built: built === undefined ? "" : localTime(built),
    text: readSituationNow(
      OWNER,
      readStandingEpisodes,
      (ref) => ref,
      () => []
    )
      .map((p) => p.markdown)
      .join("\n\n"),
  };
};

/** His own current situation as both `/owner-situation` and `read_current_situation` return it: narrative plus recent sleep when recorded. */
const readCurrentSituation = async () => {
  const page = readOwnerSituationNow();
  const sleep = await readRecentSleep();
  return {
    ...page,
    text: [page.text, sleep].filter(Boolean).join("\n\n"),
  };
};

/** Who has a situation: by their ref, sorted (a folder listing has no order). */
const readSituationRefs = async () =>
  (await readdir(SITUATIONS).catch(() => [] as string[]))
    .filter((f) => f.endsWith(".json"))
    .map((f) => `person:${f.slice(0, -".json".length)}`)
    .toSorted();

/** The stored name of the prompt a person's situation is written with now. */
export const situationPromptNow = () => promptNameNow(SITUATION_PROMPT);

export {
  citedOf,
  readCurrentSituation,
  readOwnerSituationNow,
  readSituationNow,
  readSituationParts,
  readSituationRefs,
  standingPartsOf,
};

export { readRecentSleep } from "./recent-sleep";

export { forReaders } from "./status-inputs";
