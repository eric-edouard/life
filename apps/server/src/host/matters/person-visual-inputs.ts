import { z } from "zod";

import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { readCorrections } from "../../memory/corrections/corrections";
import { OWNER } from "../../memory/identity/read-truth";
import { withoutHiddenEpisodes } from "../../memory/index/hidden-source-reads";
import { readEpisodesByIds } from "../../memory/index/memory-reads";
import { canOpenRefWith, readsOnce } from "../../memory/lookups/find-refs";
import type {
  PersonVisualInput,
  PersonVisualText,
} from "../../memory/pages/person-visuals";
import {
  drawPersonVisuals,
  personVisualRefsOf,
  readPersonVisual,
} from "../../memory/pages/person-visuals";
import {
  readSituationNow,
  readSituationRefs,
} from "../../memory/pages/situation-reads";
import {
  exchangeYearsOf,
  readExchangeCounts,
} from "../../memory/people/exchange-counts";
import type { People } from "../../memory/people/read-people";
import { readPeople } from "../../memory/people/read-people";
import { withOpenRefsOnly } from "../../memory/runs/visual-cache";
import { situationReadingsNow } from "../../personal/personal-add-ons";
import { SituationPart } from "../../records/situation";
import { readMatterRowsNow } from "./matter-rows";

// The person visual's edge (`memory/pages/person-visuals.ts`): the one function that says what a page is drawn from,
// the pass over everyone, and what his phone's read of a person carries beside the text.

/** Someone's situation as their page shows it, from the episodes it cites alone. */
const situationShownNow = (ref: string, people: People) =>
  readSituationNow(
    ref,
    (cited) =>
      withoutHiddenEpisodes(readEpisodesByIds(cited, readCorrections())),
    people.refOf,
    situationReadingsNow().extraLiveOf
  );

/** Where each project of organization `ref` stands, as its page shows it: deletions and hidden sources already out. */
async function projectTextsOf(
  ref: string,
  { truth }: People
): Promise<PersonVisualText[]> {
  const ids =
    truth.organizations.find((o) => `person:${o.id}` === ref)?.projects ?? [];
  const texts: PersonVisualText[] = [];
  for (const id of ids) {
    const { project } = await readMatterRowsNow({ project: id });
    if (project && project.situation.length > 0) {
      texts.push({
        label: "project",
        name: project.name,
        passages: project.situation,
      });
    }
  }
  return texts;
}

/**
 * What `ref`'s page is drawn from now, each text under the rules it is shown by (deleted, hidden, its add-on off);
 * undefined for him, for someone who reads as another now, and for one with neither a situation nor a project's text (a
 * story alone draws nothing). Another text (the persona, the months) is one more entry here. `situation`: the parts
 * being sent, when the caller holds them, so what is served and its key are one read.
 */
export async function personVisualInputNow(
  ref: string,
  people: People,
  situation: SituationPart[] = situationShownNow(ref, people)
): Promise<PersonVisualInput | undefined> {
  if (ref === OWNER || people.refOf(ref) !== ref) {
    return undefined;
  }
  const projects = await projectTextsOf(ref, people);
  if (situation.length === 0 && projects.length === 0) {
    return undefined;
  }
  const story = situationReadingsNow().storyOf(ref);
  const { kind, name } = people.partyOf(ref);
  return {
    kind,
    name,
    texts: [
      ...(situation.length > 0
        ? [{ label: "situation" as const, passages: situation }]
        : []),
      ...(story !== undefined && story !== ""
        ? [
            {
              label: "story" as const,
              passages: [{ cites: [], markdown: story }],
            },
          ]
        : []),
      ...projects,
    ],
  };
}

/**
 * Draws the pages whose shown texts changed (`drawPersonVisuals`): everyone with a situation and every organization
 * with a project, or `only` one of them. No job calls it yet: the owner is rethinking what these pages show.
 */
export async function drawPersonVisualsNow(only?: string) {
  const { truth } = await readPeople();
  return await drawPersonVisuals({
    canOpenRef: canOpenRefWith(readsOnce()),
    isEveryone: only === undefined,
    readInput: async (ref) =>
      await personVisualInputNow(ref, await readPeople()),
    subjects:
      only !== undefined
        ? [only]
        : [
            ...new Set([
              ...(await readSituationRefs()),
              ...truth.organizations
                .filter((o) => o.projects.length > 0)
                .map((o) => `person:${o.id}`),
            ]),
          ],
  });
}

const PersonNowRead = z.object({
  ref: z.string(),
  situation: z.array(SituationPart),
});

/** The drawing of exactly the parts being sent, its links checked again; undefined when none is kept or it can't be told. */
async function visualOfRead(
  { ref, situation }: z.infer<typeof PersonNowRead>,
  canOpenRef: (bareRef: string) => Promise<boolean>
) {
  try {
    const input = await personVisualInputNow(
      ref,
      await readPeople(),
      situation
    );
    const visual = input && readPersonVisual(ref, input)?.visual;
    return (
      visual &&
      (await withOpenRefsOnly(visual, personVisualRefsOf(input), canOpenRef))
    );
  } catch (error) {
    // The text is what he came for: it is served whatever becomes of its drawing.
    log("run.error", { ...errorOf(error), step: "fetch.person-visual" });
    return undefined;
  }
}

/**
 * A person's `now` as his phone's app gets it: with their drawing (`visual`) and the days they wrote (`exchangeCounts`)
 * beside it, added once its lists are fitted, so they take none of their room. Any other read is given back as it is.
 */
export async function withPhoneParts(
  read: string | Record<string, unknown>,
  canOpenRef: (bareRef: string) => Promise<boolean>
) {
  const now = PersonNowRead.safeParse(read);
  if (typeof read === "string" || !now.success) {
    return read;
  }
  const visual = await visualOfRead(now.data, canOpenRef);
  const exchangeCounts = exchangeYearsOf(
    readExchangeCounts()?.people[now.data.ref] ?? []
  );
  return {
    ...read,
    ...(exchangeCounts ? { exchangeCounts } : {}),
    ...(visual ? { visual } : {}),
  };
}
