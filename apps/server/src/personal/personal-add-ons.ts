import { type AddOn, addOnOf, hasAddOn } from "../core/add-ons";
import type { WithPeople } from "../memory/closeness";
import { collectShownDerived } from "../memory/delete-from-memory";
import { shownKeyOf } from "../memory/deletions";
import type { SituationReadings } from "../memory/situations";
import type { People } from "../memory/who";
import type { Unit } from "../records/unit";
import {
  HISTORIES,
  type HistoryWork,
  hasStoryNow,
  histories,
  readHistoryWork,
  storyTextOf,
} from "./histories";
export type { HistoryWork };
import { PERSONAS, personaReadingsOf, personas } from "./personas";

// The single add-on inventory (`personal/personal-add-ons.ts`): owns every personal add-on's kind, read parts, activation,
// situation inputs, step dispatch, and deletion targets. `core/add-ons.ts` stays the switch alone; `memory/` imports
// none of this. H4's shared processing-step registry consumes the step runners here rather than duplicating them.

export interface PersonalAddOnSpec {
  readonly kind: "page" | "step";
  readonly parts: readonly string[];
}

/** Every personal add-on in `Settings.shape.personal`, its kind (`page` sections vs `step` producers), and its read parts. */
export const PERSONAL_ADD_ONS = {
  aboutMe: { kind: "page", parts: [] },
  histories: { kind: "step", parts: ["story", "year", "month"] },
  personas: { kind: "step", parts: ["persona"] },
  relationships: { kind: "page", parts: [] },
} as const satisfies Record<AddOn, PersonalAddOnSpec>;

export const ADD_ON_STEP_NAMES = (
  Object.entries(PERSONAL_ADD_ONS) as [AddOn, PersonalAddOnSpec][]
)
  .filter(([, spec]) => spec.kind === "step")
  .map(([key]) => key);

export const ADD_ON_PAGE_NAMES = (
  Object.entries(PERSONAL_ADD_ONS) as [AddOn, PersonalAddOnSpec][]
)
  .filter(([, spec]) => spec.kind === "page")
  .map(([key]) => key);

const offError = (addOn: AddOn) => new Error(`the \`${addOn}\` add-on is off`);

/** Runs the `personas` step only while the add-on is on, before any source read; throws when `refuseWhenOff` (CLI). */
export async function runPersonasStep(
  getWithPeople: () => Promise<WithPeople>,
  o: { refuseWhenOff?: boolean } = {}
) {
  if (!hasAddOn("personas")) {
    if (o.refuseWhenOff) {
      throw offError("personas");
    }
    return null;
  }
  return await personas(await getWithPeople());
}

/** Reads pending `histories` work only while the add-on is on, before any source read; throws when `refuseWhenOff` (CLI). */
export async function readHistoriesStepWork(
  getInputs: () => Promise<{ people: People; withPeople: WithPeople }>,
  o: { from?: string; refuseWhenOff?: boolean; today: string }
): Promise<HistoryWork> {
  const history = addOnOf("histories");
  if (!history) {
    if (o.refuseWhenOff) {
      throw offError("histories");
    }
    return null;
  }
  const { people, withPeople } = await getInputs();
  return await readHistoryWork(withPeople, people, {
    from: o.from ?? history.from,
    today: o.today,
  });
}

/** Runs the `histories` step on pending work (`histories` itself self-gates on `hasAddOn("histories")`). */
export const runHistoriesStep = (pending: NonNullable<HistoryWork>) =>
  histories(pending);

/** The add-on inputs injected into `situations`, `readSituationNow`, `readPerson`, and `search`. */
export const situationReadingsNow = (): SituationReadings => ({
  extraLiveOf: (ref) => (hasStoryNow(ref) ? [`${ref}/story`] : []),
  personaOf: (ref, today) =>
    hasAddOn("personas") ? personaReadingsOf(ref, today) : undefined,
  storyOf: storyTextOf,
});

/** Extra situation wording for `read_people_and_organizations` when `relationships` is on. */
export const situationDescriptionSuffix = () =>
  hasAddOn("relationships") ? ", how they get along" : "";

/**
 * Add-on derived reads that `units` could have been shown (personas and history months).
 * Always scans on-disk files regardless of whether an add-on is currently off: deleting words while off must still
 * hide stored personas and histories if the add-on is turned back on later.
 */
export const addOnShownDerivedOf = (units: readonly Unit[]) =>
  collectShownDerived(units, [
    { dir: PERSONAS, keyOf: (ref) => shownKeyOf.persona(ref) },
    {
      dir: HISTORIES,
      keyOf: (ref, u) => shownKeyOf.history(ref, u.date.slice(0, 7)),
    },
  ]);
