import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { OWNER } from "../../memory/identity/read-truth";
import {
  instructionsNow,
  standingInstructionsFor,
} from "../../memory/matters/instructions";
import type {
  PersonPortraitInput,
  PortraitStanding,
} from "../../memory/pages/person-portrait-pass";
import {
  portraitInputOf,
  readPersonPortrait,
  writePersonPortrait,
} from "../../memory/pages/person-portrait-pass";
import { readSituationRefs } from "../../memory/pages/situation-reads";
import { readExchangeCounts } from "../../memory/people/exchange-counts";
import type { People } from "../../memory/people/read-people";
import { readPeople } from "../../memory/people/read-people";
import { mayAskEngine } from "../../memory/runs/schedule";
import { readPortraitEngine } from "../../models/llm";
import {
  addOnInputsNow,
  readPortraitMaterial,
} from "../../personal/personal-add-ons";

// The person portrait's edge (`memory/pages/person-portrait-pass.ts`): what one is told from, who has one and on whose
// engine, and when his phone may show it.

/** Whether `ref` can have a portrait: a person, not him, and not someone who reads as another now. */
const isDrawn = (ref: string, people: People) =>
  ref !== OWNER &&
  people.refOf(ref) === ref &&
  people.partyOf(ref).kind === "person";

/** What `ref`'s portrait is told from now; undefined for one who can't have any, or with no month to tell. */
export function personPortraitInputNow(
  ref: string,
  people: People,
  counted: NonNullable<ReturnType<typeof readExchangeCounts>>
): PersonPortraitInput | undefined {
  const material = isDrawn(ref, people) ? readPortraitMaterial(ref) : undefined;
  if (!material) {
    return undefined;
  }
  // The lines that reach a page, the ones the person now follows: words alone, and what to handle with care.
  const { block } = standingInstructionsFor({ step: "person_now" });
  return portraitInputOf(material, counted.people[ref] ?? [], {
    ...(block ? { instructions: block } : {}),
    name: people.partyOf(ref).name,
  });
}

/** What hides a portrait of `ref` before any pass: an add-on off, or a line of his asking for care about them. */
function standingOf(ref: string, people: People): PortraitStanding {
  const asked = instructionsNow().flatMap(({ at, effect }) =>
    effect?.kind === "sensitive" &&
    (effect.about === "all" ||
      (effect.about.startsWith("person:") &&
        people.refOf(effect.about) === ref))
      ? [Date.parse(at)]
      : []
  );
  return {
    addOnsOn: addOnInputsNow().on,
    ...(asked.length > 0 ? { sensitiveAt: Math.max(...asked) } : {}),
  };
}

/**
 * Draws the portraits whose input changed (`writePersonPortrait`) of everyone with a situation, or `only` one of them.
 * Only Claude draws one: with another main engine and no `portraitEngine`, nothing is read or asked. The watcher's
 * `watch.person-portrait` runs it.
 */
export async function writePersonPortraits({
  mayAsk = () => mayAskEngine(readPortraitEngine()),
  only,
}: { mayAsk?: () => Promise<boolean>; only?: string } = {}) {
  const counted = readExchangeCounts();
  // Uncounted, no one can say which months are theirs: the night counts first.
  if (readPortraitEngine() !== "claude" || !counted) {
    return { failed: 0, written: 0 };
  }
  return await writePersonPortrait({
    isEveryone: only === undefined,
    mayAsk,
    // Read right before each call: another engine picked meanwhile sends nothing more to Claude.
    readInput: async (ref) =>
      readPortraitEngine() === "claude"
        ? personPortraitInputNow(ref, await readPeople(), counted)
        : undefined,
    standingOf: async (ref) => standingOf(ref, await readPeople()),
    subjects: only !== undefined ? [only] : await readSituationRefs(),
  });
}

/** The portrait his phone may show of `ref` now; undefined when there is none, it is hidden, or it can't be told. */
export async function readPersonPortraitNow(ref: string, loaded?: People) {
  try {
    const people = loaded ?? (await readPeople());
    return readPortraitEngine() === "claude" && isDrawn(ref, people)
      ? readPersonPortrait(ref, standingOf(ref, people))
      : undefined;
  } catch (error) {
    log("run.error", { ...errorOf(error), step: "fetch.person-portrait" });
    return undefined;
  }
}
