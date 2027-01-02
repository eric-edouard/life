import type { AddOn } from "../core/add-ons";
import { ADD_ON_SECTIONS, hasAddOn } from "../core/add-ons";
import { daysBefore } from "../core/clock";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import { collectShownDerived } from "../memory/delete-from-memory";
import type { PortraitMaterial } from "../memory/pages/pages";
import type { SituationReadings } from "../memory/pages/situations";
import type { People } from "../memory/people/read-people";
import { dayNow, localDate } from "../memory/time/zone-store";
import type { Unit } from "../records/unit";
import type { HistoryWork } from "./histories";
import {
  HISTORIES,
  hasStoryNow,
  histories,
  historyShownKeyOf,
  readHistory,
  readHistoryWork,
  readStoryText,
} from "./histories";
import {
  PERSONAS,
  personaShownKeyOf,
  personas,
  readingsOf,
  readPersona,
  readPersonaReadings,
} from "./personas";

// The single add-on inventory: every personal add-on's kind, read parts, page sections, step and deletion targets.
// `core/add-ons.ts` stays the switch alone; `memory/` imports none of this; host reaches add-ons only through here.

/** What a step add-on's night and CLI run share: the night's context (its `historyWork` read once) and host's reads. */
export interface AddOnStepContext {
  historyWork?: HistoryWork | null;
  now: Date;
}
interface AddOnStepOptions {
  force?: boolean;
  from?: string;
  refuseWhenOff?: boolean;
}
/** Host's own reads a step needs (`people` cached on the night's context). */
interface AddOnStepDeps {
  people: () => Promise<People>;
}

const personasStep = {
  name: "personas",
  perNight:
    "Nothing while no paged person is a week past their persona; else the stored inputs (`persona_inputs`) of the eligible whose chats, recordings and people did not move, and every month of the chats of the rest (him: of everyone paged, once a week).",
  run: (_ctx: AddOnStepContext, opts: AddOnStepOptions = {}) =>
    personas({ refuseWhenOff: opts.refuseWhenOff }),
} as const;

const historiesStep = {
  logStep: "memory.history",
  name: "histories",
  perNight:
    "The chat directory's moved cells and its summary and correction cursors; only the (person, month)s whose digest moved, and the months the cap left, are read from their sources: an unchanged night reads no source.",
  /**
   * The night reads the pending months once, before closeness and the pages move anything (a failure is logged and
   * leaves none); the only step that needs it, kept a hook so the night names no add-on.
   */
  prepare: async (ctx: AddOnStepContext, deps: AddOnStepDeps) => {
    ctx.historyWork = await readHistoryWork(await deps.people(), {
      today: localDate(ctx.now.toISOString()),
    }).catch((e: unknown) => {
      log("run.error", { ...errorOf(e), step: "memory.history" });
      return null;
    });
  },
  run: async (
    ctx: AddOnStepContext,
    opts: AddOnStepOptions,
    deps: AddOnStepDeps
  ): Promise<
    Awaited<ReturnType<typeof histories>> | { failed: number; months?: number }
  > => {
    if (ctx.historyWork !== undefined) {
      return ctx.historyWork ? await histories(ctx.historyWork) : { failed: 0 };
    }
    const pending = await readHistoryWork(await deps.people(), {
      estimate: opts.force !== true,
      from: opts.from,
      refuseWhenOff: opts.refuseWhenOff,
      today: dayNow(),
    });
    if (!pending) {
      return { failed: 1 };
    }
    if (opts.force !== true) {
      return { ...pending.counts, failed: 0 };
    }
    return await histories(pending);
  },
} as const;

/** The step add-ons' steps, in night order: the night and the CLI run these, never a second registration. */
export const ADD_ON_STEPS = [personasStep, historiesStep] as const;

/** Every personal add-on in `Settings.shape.personal`: a `page` one switches page sections, a `step` one runs a step. */
export const PERSONAL_ADD_ONS = {
  aboutMe: { kind: "page", parts: [], sections: ADD_ON_SECTIONS.aboutMe },
  histories: {
    kind: "step",
    parts: ["story", "year", "month"],
    shownDerived: {
      dir: HISTORIES,
      // An exchange is its first message's month's: one past midnight on the 1st may be the month before's.
      keysOf: (ref: string, u: Unit) =>
        [
          ...new Set([u.date, daysBefore(u.date, 1)].map((d) => d.slice(0, 7))),
        ].map((month) => historyShownKeyOf(ref, month)),
    },
    step: "histories",
  },
  personas: {
    kind: "step",
    parts: ["persona"],
    shownDerived: {
      dir: PERSONAS,
      keysOf: (ref: string) => [personaShownKeyOf(ref)],
    },
    step: "personas",
  },
  relationships: {
    kind: "page",
    parts: [],
    sections: ADD_ON_SECTIONS.relationships,
  },
} as const satisfies Record<
  AddOn,
  | { kind: "page"; parts: readonly []; sections: readonly string[] }
  | {
      kind: "step";
      parts: readonly string[];
      shownDerived: {
        dir: string;
        keysOf: (ref: string, u: Unit) => readonly string[];
      };
      /** Its step's name in `ADD_ON_STEPS` (a name, so a read of the inventory never reaches a writer). */
      step: (typeof ADD_ON_STEPS)[number]["name"];
    }
>;

/** The add-on inputs injected into `situations`, `readSituationNow`, `readPerson`, and `search`. */
export const situationReadingsNow = (): SituationReadings => ({
  extraLiveOf: (ref) => (hasStoryNow(ref) ? [`${ref}/story`] : []),
  personaOf: readPersonaReadings,
  storyOf: readStoryText,
});

/**
 * What a portrait of `ref` is told from: their closed months, story and persona, of the add-ons on now, with what he
 * deleted out; undefined with no month. A persona's quotes are left out: they don't say who wrote them.
 */
export function readPortraitMaterial(
  ref: string
): PortraitMaterial | undefined {
  if (!hasAddOn("histories")) {
    return undefined;
  }
  const { months, story } = readHistory(ref);
  if (months.length === 0) {
    return undefined;
  }
  const persona = hasAddOn("personas") ? readPersona(ref) : null;
  return {
    addOns: ["histories", ...(persona ? ["personas"] : [])],
    months: months.map(({ month, parts }) => ({
      month,
      parts: parts.map(({ quotes, summary }) => ({
        quotes: quotes.map(({ at, text, writer }) => ({ at, text, writer })),
        summary,
      })),
    })),
    ...(persona
      ? {
          persona: {
            gist: persona.gist,
            lines: readingsOf(persona.lines).map(({ facet, text }) => ({
              facet,
              text,
            })),
          },
        }
      : {}),
    ...(story ? { story: story.text } : {}),
  };
}

const isPersonalAddOn = (key: string): key is AddOn =>
  Object.hasOwn(PERSONAL_ADD_ONS, key);

/** The add-ons on now and the read parts they supply, with the situation inputs: one supplier for every reader. */
export const addOnInputsNow = () => {
  const on = Object.keys(PERSONAL_ADD_ONS)
    .filter(isPersonalAddOn)
    .filter(hasAddOn);
  return {
    on,
    parts: on.flatMap(
      (addOn): readonly string[] => PERSONAL_ADD_ONS[addOn].parts
    ),
    situation: situationReadingsNow(),
  };
};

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
    PERSONAL_ADD_ONS.personas.shownDerived,
    PERSONAL_ADD_ONS.histories.shownDerived,
  ]);
