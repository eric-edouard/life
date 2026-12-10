import { type AddOn, hasAddOn } from "../core/add-ons";
import { shownKeyOf } from "../memory/corrections/deletions";
import { collectShownDerived } from "../memory/delete-from-memory";
import type { SituationReadings } from "../memory/pages/situations";
import type { Unit } from "../records/unit";
import {
  HISTORIES,
  type HistoryWork,
  hasStoryNow,
  histories,
  readHistoryWork,
  storyTextOf,
} from "./histories";
import { PERSONAS, personaReadingsOf, personas } from "./personas";

export type PersonalHistoryWork = HistoryWork;

// The single add-on inventory (`personal/personal-add-ons.ts`): owns every personal add-on's kind, read parts,
// situation inputs, step dispatch, and deletion targets. `core/add-ons.ts` stays the switch alone; `memory/` imports
// none of this. H4's shared processing-step registry consumes the step runners here rather than duplicating them.

interface PersonalAddOnSpec {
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

/** Runs the `personas` step (`personas` owns the add-on gate, before calling its input reader). */
export const runPersonasStep = personas;

/** Reads pending `histories` work (`readHistoryWork` owns the add-on gate, before calling its input reader). */
export const readHistoriesStepWork = readHistoryWork;

/** Runs the `histories` step on pending work (`histories` owns the add-on gate). */
export const runHistoriesStep = histories;

/** The add-on inputs injected into `situations`, `readSituationNow`, `readPerson`, and `search`. */
export const situationReadingsNow = (): SituationReadings => ({
  extraLiveOf: (ref) => (hasStoryNow(ref) ? [`${ref}/story`] : []),
  personaOf: personaReadingsOf,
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
