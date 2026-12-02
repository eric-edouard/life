import { newestWithin } from "../core/lists";
import type { Observation } from "../records/observation";
import type { Situation } from "../records/situation";
import { shownKeyOf } from "./deletions";
import { laterShownOf, type MatterView, matterPeopleOf } from "./matter-read";
import {
  matterBookAgain,
  readMatterBookAndRecords,
  type readMatterRecords,
} from "./matters";
import { meContext } from "./model-context";
import { OWNER, readMayKeep } from "./read-truth";
import {
  begin,
  derivedRecordWriter,
  inBatches,
  inputsOf,
  readsOf,
} from "./run";
import {
  MATTER_SITUATIONS,
  matterSituationPath,
  MATTER_SITUATION_PROMPT as PROMPT,
  partsOf,
  promptNameNow,
  readStoredSituation,
} from "./situation-parts";
import { clip } from "./units";
import type { People } from "./who";
import { dayNow } from "./zones";

const NIGHT_CHARS = 120_000;
const SHOWN_STEPS = 12;
const SHOWN_CHARS = 200;
const NO_EVIDENCE = {
  payments: [] as { id: string }[],
  units: [] as { id: string; source: "memory" }[],
};

const matterShownOf = (
  v: MatterView,
  id: string,
  today: string,
  nameOf: (ref: string) => string,
  later: readonly Pick<
    Observation,
    "date" | "id" | "speaker" | "text" | "type"
  >[],
  idOf: (ref: string) => { id?: string }
) => ({
  id,
  name: v.name,
  ...(v.goal
    ? {
        goal: {
          by: v.goal.by === "owner" ? "owner" : "draft",
          text: v.goal.text,
        },
      }
    : {}),
  later: later.map((o) => ({
    day: o.date,
    id: o.id,
    kind: o.type,
    said_by: o.speaker === OWNER ? "me" : nameOf(o.speaker),
    text: clip(o.text, SHOWN_CHARS),
  })),
  open: v.openSteps.map((s) => ({
    ...idOf(s.ref),
    ...(s.when ? { due: s.when } : {}),
    kind: s.kind,
    text: clip(s.text, SHOWN_CHARS),
  })),
  people: matterPeopleOf(v).map(nameOf),
  projects: v.projects,
  steps: v.steps.slice(-SHOWN_STEPS).map((s) => ({
    ...idOf(s.ref),
    day: s.day,
    kind: s.kind,
    text: clip(s.text, SHOWN_CHARS),
    ...(s.ending ? { ended: true } : {}),
  })),
  today,
});

// `bun life memory matter-situations`: the matter situation step (docs/glossary.md: matter situation), run at night after
// the matter directions. For each matter of two steps or more whose steps, open steps, goal or later records changed,
// one call reads them as the direction call is shown them (`matterShownOf`) with the units and payments found near its words
// (`readEvidence`), and writes the page he sees when opening the matter, as Markdown parts to him, each citing what it
// rests on (`situation-parts.ts`). A matter of one step gets no call: its step is its page. The digest holds refs and
// words only, never a name, a status, the evidence (a search's) or the clock, so a matter with nothing new costs no call.
// Those with no reading yet first, then the newest, within the night's size (`NIGHT_CHARS`), like the directions. Nothing is sent.

/** The matters that have a page of their own: two steps or more. */
const isPaged = (v: MatterView) => v.steps.length >= 2;

const idOfEvery = (ref: string) => ({ id: ref });

/** A matter's call input and its digest: what it was shown, less its name, people, call-local id, the clock and who said a later record. */
export const matterSituationInputOf = (
  v: MatterView,
  later: Parameters<typeof matterShownOf>[4],
  today: string,
  nameOf: (ref: string) => string
) => {
  const { id: _id, ...input } = matterShownOf(
    v,
    v.id,
    today,
    nameOf,
    later,
    idOfEvery
  );
  const { name: _name, people: _people, today: _today, ...digested } = input;
  return {
    digested: {
      ...digested,
      later: digested.later.map(({ said_by: _by, ...o }) => o),
    },
    input,
  };
};

const readStored = (matter: string) =>
  readStoredSituation(
    matterSituationPath(matter),
    shownKeyOf.matterSituation(matter)
  );

/** `records`: the matter records the night already read (`readMatterRecords`), read here when not given. */
export async function matterSituations(
  people: People,
  {
    records,
    today = dayNow(),
  }: {
    records?: Awaited<ReturnType<typeof readMatterRecords>>;
    today?: string;
  } = {}
) {
  const mayKeep = readMayKeep();
  const { book, records: read } = records
    ? { book: matterBookAgain(records, today), records }
    : await readMatterBookAndRecords(people, today);
  const paged = book.filter(isPaged);
  const due = paged.flatMap((v) => {
    const later = laterShownOf(v, read.observations, read.refOf);
    const { digested, input } = matterSituationInputOf(
      v,
      later,
      today,
      people.nameOf
    );
    // His words on what Life may keep are an input, like the person situation's.
    const inputs = inputsOf(promptNameNow(PROMPT, mayKeep), {
      ...digested,
      ...(mayKeep === undefined ? {} : { mayKeep }),
    });
    const stored = readStored(v.id);
    return stored?.inputs === inputs
      ? []
      : [{ hasReading: stored !== null, input, inputs, later, v }];
  });
  const chosen = newestWithin(due, NIGHT_CHARS, {
    // A matter with no reading yet sorts before any read one ("~" is after every digit), like the directions; then the newest.
    at: (m) => `${m.hasReading ? "" : "~"}${m.v.steps.at(-1)?.at ?? ""}`,
    size: (m) => JSON.stringify(m.input).length,
  });
  const step = await begin("matter-situation", "main", { prompt: PROMPT });
  const writer = derivedRecordWriter();
  await inBatches(chosen, step, (m, dir) =>
    step.attempt(
      async () => {
        const found = NO_EVIDENCE;
        const input = { matter: { ...m.input, ...found } };
        const ids = [
          ...m.input.steps.map((s) => s.id),
          ...m.input.open.map((s) => s.id),
          ...m.input.later.map((o) => o.id),
        ].filter((id): id is string => id !== undefined);
        const shown = [
          ...ids,
          ...found.units.map((u) => u.id),
          ...found.payments.map((p) => p.id),
        ];
        const reply = await step.ask({
          context: meContext(people.truth),
          dir,
          input,
          prompt: PROMPT,
          reads: readsOf([
            ...ids.map((unit) => ({ source: "memory" as const, unit })),
            ...found.units.map((u) => ({ source: u.source, unit: u.id })),
          ]),
        });
        const situation: Situation = {
          built: step.now.toISOString(),
          inputs: m.inputs,
          madeBy: step.madeBy(PROMPT),
          parts: partsOf(reply, new Set(shown), input),
          schemaVersion: 2,
          shown,
          subject: m.v.id,
        };
        await writer.write(matterSituationPath(m.v.id), situation);
      },
      { matter: m.v.id }
    )
  );
  // A matter gone from the book, or left with one step, loses its situation.
  const counts = await writer.prune(
    MATTER_SITUATIONS,
    new Set(paged.map((v) => matterSituationPath(v.id)))
  );
  return step.end({ ...counts, due: due.length, matters: chosen.length });
}
