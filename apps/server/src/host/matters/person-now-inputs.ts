import { z } from "zod";

import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { readCorrections } from "../../memory/corrections/corrections";
import { OWNER } from "../../memory/identity/read-truth";
import { withoutHiddenEpisodes } from "../../memory/index/hidden-source-reads";
import { readEpisodesByIds } from "../../memory/index/memory-reads";
import { standingInstructionsFor } from "../../memory/matters/instructions";
import type {
  PersonNow,
  PersonNowInput,
  PersonNowText,
} from "../../memory/pages/person-now-pass";
import {
  readPersonNow,
  writePersonNow,
} from "../../memory/pages/person-now-pass";
import {
  readSituationNow,
  readSituationRefs,
} from "../../memory/pages/situation-reads";
import { readCards } from "../../memory/people/details";
import {
  exchangeYearsOf,
  readExchangeCounts,
} from "../../memory/people/exchange-counts";
import type { People } from "../../memory/people/read-people";
import { readPeople } from "../../memory/people/read-people";
import { readHeadroom } from "../../memory/runs/schedule";
import { dayNow } from "../../memory/time/zone-store";
import { readEngineCheck } from "../../models/llm";
import { situationReadingsNow } from "../../personal/personal-add-ons";
import { SituationPart } from "../../records/situation";
import { readMatterRowsNow } from "./matter-rows";

// The person now's edge (`memory/pages/person-now-pass.ts`): the one function that says what a page's top is written
// from, the pass over everyone, and what his phone's read of a person carries beside the text.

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
): Promise<PersonNowText[]> {
  const ids =
    truth.organizations.find((o) => `person:${o.id}` === ref)?.projects ?? [];
  const texts: PersonNowText[] = [];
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
 * What the top of `ref`'s page is written from now, each text under the rules it is shown by (deleted, hidden, its
 * add-on off), and his standing instructions that reach a page; undefined for him, for someone who reads as another now,
 * and for one with neither a situation nor a project's text. `situation`: the parts being sent, when the caller holds
 * them, so what is served and its key are one read.
 */
export async function personNowInputNow(
  ref: string,
  people: People,
  situation: SituationPart[] = situationShownNow(ref, people)
): Promise<PersonNowInput | undefined> {
  if (ref === OWNER || people.refOf(ref) !== ref) {
    return undefined;
  }
  const projects = await projectTextsOf(ref, people);
  if (situation.length === 0 && projects.length === 0) {
    return undefined;
  }
  const { block } = standingInstructionsFor({ step: "person_now" });
  const { kind, name } = people.partyOf(ref);
  return {
    ...(block ? { instructions: block } : {}),
    kind,
    name,
    texts: [
      ...(situation.length > 0
        ? [{ label: "situation" as const, passages: situation }]
        : []),
      ...projects,
    ],
  };
}

/** Whether his engine can be asked now: online (offline spends no try), installed, signed in (or its key set and in credit), and under its reserve. */
async function mayAskEngine() {
  const { credits, installed, isKeyRefused, keys, online, signedIn } =
    await readEngineCheck();
  const isReady =
    online &&
    installed &&
    signedIn &&
    isKeyRefused !== true &&
    keys.every((k) => k.set || k.optional === true) &&
    (credits === null || credits > 0);
  return isReady && (await readHeadroom()) !== "over";
}

/**
 * Writes the person now of the pages whose input changed (`writePersonNow`): everyone with a situation and every
 * organization with a project, or `only` one of them. The watcher's `watch.person-now` runs it.
 */
export async function writePersonNowPages({
  mayAsk = mayAskEngine,
  only,
}: { mayAsk?: () => Promise<boolean>; only?: string } = {}) {
  const { truth } = await readPeople();
  return await writePersonNow({
    isEveryone: only === undefined,
    mayAsk,
    readInput: async (ref) => await personNowInputNow(ref, await readPeople()),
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

const PersonRead = z.object({
  details: z.array(z.looseObject({ kind: z.string(), text: z.string() })),
  ref: z.string(),
  situation: z.array(SituationPart),
});

/** The person now of exactly the parts being sent, without what was coming and has passed; undefined when none is kept or it can't be told. */
async function personNowOfRead({
  ref,
  situation,
}: Pick<z.infer<typeof PersonRead>, "ref" | "situation">): Promise<
  PersonNow | undefined
> {
  try {
    const input = await personNowInputNow(ref, await readPeople(), situation);
    const kept = input && readPersonNow(ref, input);
    const today = dayNow();
    return (
      kept && {
        ...kept,
        rows: kept.rows.filter(
          (r) => r.kind !== "coming" || r.date === null || r.date >= today
        ),
      }
    );
  } catch (error) {
    // The text is what he came for: it is served whatever becomes of the rest.
    log("run.error", { ...errorOf(error), step: "fetch.person-now" });
    return undefined;
  }
}

/** `details` with each home's city, as his Contacts hold it apart from the address; a home without one stays as it is. */
async function withCities({
  details,
  ref,
}: Pick<z.infer<typeof PersonRead>, "details" | "ref">) {
  if (!details.some((d) => d.kind === "home")) {
    return details;
  }
  const cities = new Map(
    readCards(await readPeople())(ref).flatMap((c) =>
      Object.entries(c.cities ?? {})
    )
  );
  return details.map((d) => {
    const city = d.kind === "home" ? cities.get(d.text) : undefined;
    return city ? { ...d, city } : d;
  });
}

/**
 * A person's `now` as his phone's app gets it: with their `personNow`, the days they wrote (`exchangeCounts`) and each
 * home's `city` beside it, added once its lists are fitted, so they take none of their room. Any other read is given
 * back as it is.
 */
export async function withPhoneParts(read: string | Record<string, unknown>) {
  const now = PersonRead.safeParse(read);
  if (typeof read === "string" || !now.success) {
    return read;
  }
  const personNow = await personNowOfRead(now.data);
  const exchangeCounts = exchangeYearsOf(
    readExchangeCounts()?.people[now.data.ref] ?? []
  );
  return {
    ...read,
    details: await withCities(now.data),
    ...(exchangeCounts ? { exchangeCounts } : {}),
    ...(personNow ? { personNow } : {}),
  };
}
