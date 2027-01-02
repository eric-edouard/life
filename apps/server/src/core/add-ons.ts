import type { Settings } from "./settings";
import { settings } from "./settings";

// The personal add-ons (docs/glossary.md, "add-on"): memory layers about him and the people close to him, each off
// while its key is absent from `settings().personal`. Not an output: an output writes outside Life, an add-on only
// adds to what Life keeps. Each module does its own work; nothing else reads `personal`.

export type AddOn = keyof NonNullable<Settings["personal"]>;

/** An add-on's settings, undefined while it is off. */
export const addOnOf = <A extends AddOn>(addOn: A) =>
  settings().personal?.[addOn];

export const hasAddOn = (addOn: AddOn) => Boolean(addOnOf(addOn));

/**
 * The page sections each page add-on switches, by memory's section keys (`memory/pages/page-format.ts`): the one place
 * a page section knows its add-on, so memory asks for a section (`isSectionOn`), never an add-on.
 */
export const ADD_ON_SECTIONS = {
  aboutMe: ["views", "health"],
  relationships: ["between_us"],
} as const satisfies Partial<Record<AddOn, readonly string[]>>;
export type SwitchedSection =
  (typeof ADD_ON_SECTIONS)[keyof typeof ADD_ON_SECTIONS][number];

const isAddOnSectionKey = (key: string): key is keyof typeof ADD_ON_SECTIONS =>
  Object.hasOwn(ADD_ON_SECTIONS, key);

/** Whether a switched page section is on now: while its add-on is. */
export const isSectionOn = (section: SwitchedSection) =>
  Object.keys(ADD_ON_SECTIONS).some(
    (addOn) =>
      isAddOnSectionKey(addOn) &&
      ADD_ON_SECTIONS[addOn].some((s) => s === section) &&
      hasAddOn(addOn)
  );
