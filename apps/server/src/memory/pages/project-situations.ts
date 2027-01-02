import { newestWithin } from "../../core/lists";
import { isUnderway } from "../../records/project";
import type { Situation } from "../../records/situation";
import { refuseIfDeletedSince } from "../corrections/corrections";
import { shownKeyOf } from "../corrections/deletions";
import { readMayKeep } from "../identity/read-truth";
import type { People } from "../people/read-people";
import { meContext } from "../runs/model-context";
import {
  begin,
  derivedRecordWriter,
  inBatches,
  inputsOf,
  readsOf,
} from "../runs/run";
import { clip } from "../units/units";
import type { ProjectMatter } from "./situation-parts";
import {
  PROJECT_SITUATIONS,
  PROJECT_SITUATION_PROMPT as PROMPT,
  projectOf,
  projectSituationPath,
  promptNameNow,
  readStoredSituation,
  situationPartsOf,
} from "./situation-parts";

// `bun life memory project-situations`: the project situation step (docs/glossary.md: situation). For each project underway
// (`isUnderway`) that shows a running matter, one call reads its directory entry and those matters as they read now and
// writes the page he sees when opening the project, as Markdown parts to him (`situation-parts.ts`), each citing the
// matter steps it rests on. Rebuilt whole, never from its last version, and only when what
// it was shown changed: its directory entry and the open matters under it, by refs, never the clock (a matter going
// dormant by days alone, a renamed project or person rebuilds nothing). Who is eligible today (a running matter) is the clock's.
// Nothing is sent. A project's situation is read by `read_matters` of that project and by an agent's packet.

/** A step of a matter as the call is shown it. */
interface ShownStep {
  at: string;
  day: string;
  ending?: unknown;
  kind: string;
  ref: string;
  text: string;
  when?: string;
  with?: string;
}

/** A matter as the project situations read it (the matters' `MatterView`). */
export interface SituationMatter extends ProjectMatter {
  goal?: { text: string };
  name: string;
  openSteps: readonly ShownStep[];
  status: string;
  steps: readonly ShownStep[];
}

/** His open cards, as a matter's next step reads them (`nextStepNow`). */
type OpenOwnerRequests = readonly {
  matter?: string;
  question: string;
  subject?: string;
}[];

/** The matters' rules the step reads with, given by its edge: matters sit above pages. */
export interface MatterRules<V extends SituationMatter> {
  isOpenAndNotDormant: (v: V) => boolean;
  isOpenMatter: (v: V) => boolean;
  nextStepNow: (
    v: V,
    requestsForOwner: OpenOwnerRequests
  ) => { text: string } | undefined;
}

/** The most characters of matters one project's call is shown, the newest first. */
const CALL_CHARS = 30_000;
/** How many of a matter's newest steps the call sees, and how long each one's words. */
const SHOWN_STEPS = 12;
const SHOWN_OPEN = 30;
const SHOWN_CHARS = 200;

/**
 * A matter as the call is shown it, its words bounded so a large matter still fits: the goal, the next step as it reads
 * now (`nextStepNow`: his pending request while a card is open), its newest open steps and steps. `withOf` names who a
 * step is with: the call's names, the digest's refs. Never its name or status: those move with a rename or the clock.
 */
const shownOf = <V extends SituationMatter>(
  v: V,
  requestsForOwner: OpenOwnerRequests,
  withOf: (ref: string) => string,
  { nextStepNow }: Pick<MatterRules<V>, "nextStepNow">
) => {
  const next = nextStepNow(v, requestsForOwner);
  return {
    ...(v.goal ? { goal: v.goal.text } : {}),
    ...(next ? { next_step: next.text } : {}),
    open: v.openSteps.slice(-SHOWN_OPEN).map((s) => ({
      ...(typeof s.when === "string" && s.when !== "" ? { due: s.when } : {}),
      kind: s.kind,
      ref: s.ref,
      text: clip(s.text, SHOWN_CHARS),
      ...(typeof s.with === "string" && s.with !== ""
        ? { with: withOf(s.with) }
        : {}),
    })),
    steps: v.steps.slice(-SHOWN_STEPS).map((s) => ({
      day: s.day,
      ...(s.ending !== undefined && s.ending !== null ? { ended: true } : {}),
      kind: s.kind,
      ref: s.ref,
      text: clip(s.text, SHOWN_CHARS),
    })),
  };
};

/** The steps a matter's call shows, whose refs a line may cite. */
const shownStepsOf = (v: SituationMatter) => [
  ...v.openSteps.slice(-SHOWN_OPEN),
  ...v.steps.slice(-SHOWN_STEPS),
];

/**
 * Who gets a situation and what its call is shown: each project underway with a running matter today (the clock's
 * eligibility), shown all the open matters under it, dormant ones too (so one going dormant changes nothing), the
 * newest within `CALL_CHARS`.
 */
export const projectTargetsOf = <V extends SituationMatter>(
  book: readonly V[],
  people: {
    nameOf: People["nameOf"];
    truth: Pick<People["truth"], "projects">;
  },
  requestsForOwner: OpenOwnerRequests,
  rules: MatterRules<V>
) => {
  const { truth } = people;
  const of = projectOf(truth);
  return truth.projects.filter(isUnderway).flatMap((p) => {
    const open = book.filter(
      (v) => rules.isOpenMatter(v) && of(v)?.id === p.id
    );
    if (!open.some(rules.isOpenAndNotDormant)) {
      return [];
    }
    // Only a matter with an open step is shown: one open only for being recent (nothing to do on it) closes with the
    // clock alone, which must not regenerate the situation. Sized as the call renders it, its name and status too.
    const matters = newestWithin(
      open.filter((v) => v.openSteps.length > 0),
      CALL_CHARS,
      {
        at: (v) => v.steps.at(-1)?.at ?? "",
        size: (v) =>
          JSON.stringify({
            ...shownOf(v, requestsForOwner, people.nameOf, rules),
            name: v.name,
            status: v.status,
          }).length,
      }
    );
    return matters.length === 0 ? [] : [{ matters, project: p }];
  });
};

interface Target<V extends SituationMatter> {
  matters: V[];
  project: People["truth"]["projects"][number];
}

/** What a project's digest holds: its directory entry's facts and its matters' words by refs, never a name, a status or the clock. */
export const projectInputOf = <V extends SituationMatter>(
  t: Target<V>,
  requestsForOwner: OpenOwnerRequests,
  rules: Pick<MatterRules<V>, "nextStepNow">
) => ({
  entry: {
    deadlines: t.project.deadlines,
    notes: clip(t.project.notes.trim(), 2000),
    project: t.project.id,
    status: t.project.status,
  },
  matters: t.matters.map((v) => shownOf(v, requestsForOwner, String, rules)),
});

/** `matters`: the matter book as of a day and his open cards, read by the step's edge, with the matters' rules. */
export async function projectSituations<V extends SituationMatter>(
  people: Pick<People, "nameOf" | "truth">,
  {
    book,
    requestsForOwner: readRequestsForOwner,
    ...rules
  }: MatterRules<V> & {
    book: (today: string) => Promise<readonly V[]>;
    requestsForOwner: () => OpenOwnerRequests;
  }
) {
  const mayKeep = readMayKeep();
  const step = await begin("project-situation", "main", { prompt: PROMPT });
  const requestsForOwner = readRequestsForOwner();
  const targets = projectTargetsOf(
    await book(step.today),
    people,
    requestsForOwner,
    rules
  );
  const writer = derivedRecordWriter();
  await inBatches(targets, step, (t, dir) =>
    step.attempt(
      async () => {
        const { project: p } = t;
        const { entry, matters } = projectInputOf(t, requestsForOwner, rules);
        // His words on what Life may keep are an input, like the person situation's.
        const inputs = inputsOf(promptNameNow(PROMPT, mayKeep), {
          entry,
          matters,
          ...(mayKeep === undefined ? {} : { mayKeep }),
        });
        const stored = readStoredSituation(
          projectSituationPath(p.id),
          shownKeyOf.projectSituation(p.id)
        );
        if (stored?.inputs === inputs) {
          return;
        }
        const shownRefs = t.matters.flatMap(shownStepsOf);
        const shown = [...new Set(shownRefs.map((s) => s.ref))];
        const input = {
          entry: { ...entry, name: t.project.name },
          matters: t.matters.map((v) => ({
            ...shownOf(v, requestsForOwner, people.nameOf, rules),
            name: v.name,
            status: v.status,
          })),
          today: step.today,
        };
        refuseIfDeletedSince(step.now);
        const reply = await step.ask({
          context: meContext(people.truth),
          dir,
          input,
          prompt: PROMPT,
          reads: readsOf(
            shownRefs.map((s) => ({ source: "memory", unit: s.ref }))
          ),
        });
        refuseIfDeletedSince(step.now);
        const situation: Situation = {
          built: step.now.toISOString(),
          inputs,
          madeBy: step.madeBy(PROMPT),
          parts: situationPartsOf(reply, new Set(shown), input),
          schemaVersion: 2,
          shown,
          subject: p.id,
        };
        await writer.write(projectSituationPath(p.id), situation);
      },
      { project: t.project.id }
    )
  );
  // A project no longer underway, or with no running matter, loses its situation.
  const counts = await writer.prune(
    PROJECT_SITUATIONS,
    new Set(targets.map((t) => projectSituationPath(t.project.id)))
  );
  return step.end({ ...counts, projects: targets.length });
}
