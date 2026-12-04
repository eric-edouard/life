import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DAY, iso, MIN } from "@life/server/src/core/clock";
import {
  appendJsonl,
  readAppended,
  writeWhole,
} from "@life/server/src/core/files";
import { newId } from "@life/server/src/core/hash";
import { subjectOfMatter } from "@life/server/src/memory/attention-filter";
import { sourceVersionsOf } from "@life/server/src/memory/attention-state";
import { readAttentionMatters } from "@life/server/src/memory/attention-store";
import { deletionsOf } from "@life/server/src/memory/deletions";
import {
  attentionPolicyHash,
  InstructionRequest,
  OwnerInstruction,
} from "@life/server/src/memory/instructions";
import {
  chosenProjectsOf,
  importantIdsOf,
  pinnedOf,
} from "@life/server/src/memory/matter-pins";
import { matterFinderOf } from "@life/server/src/memory/matter-read";
import { OWNER } from "@life/server/src/memory/read-truth";
import { outdatedBy, reopenedAtOf } from "@life/server/src/memory/retirements";
import { clip } from "@life/server/src/memory/units";
import { isPromptVersion } from "@life/server/src/models/prompt-parts";
import {
  AttentionMatter,
  type AttentionSource,
  type AttentionStep,
  AttentionStepKind,
} from "@life/server/src/records/attention";
import { FactCheckAnswer } from "@life/server/src/records/fact-check";
import {
  EpisodeId,
  isoDate,
  isoDateTime,
  MadeBy,
  PersonRef,
  SubjectRef,
  slug,
} from "@life/server/src/records/fields";
import { LedgerEntry } from "@life/server/src/records/ledger-entry";
import {
  GoalText,
  LATER_SHOWN,
  MatterId,
  NextStep,
  PINNED,
  type Pin,
} from "@life/server/src/records/matter";
import {
  Correction,
  Observation,
  ObservationId,
  Supersession,
} from "@life/server/src/records/observation";
import {
  isOpenTodoItem,
  todoItemsOf,
} from "@life/server/src/todo-list/todo-items-from-ledger";
import { z } from "zod";

// Pure & dir-scoped one-time migration builders for Phase 4 cutover:
// 1) Seed currently open legacy matters into `memory/attention-matters.jsonl`,
//    preserving `matter_*` IDs, `steps[]` anchors, people, and owner goals without flooding the inbox.
// 2) Replace live `what-to-ask` instructions with append-only `suppress` instructions.
// 3) Restore what the seed of 2 Dec 2026 dropped from the migrated matters (it read observations from a file that
//    does not exist): each open step's due date and kind, the matter's deadline and people (the owner's OK, 3 Dec 2026).

// The legacy stores this step reads (`matters.jsonl`, `links.jsonl`, `matter-directions.jsonl`), gone from the server
// once the step ran on his data (4 Dec 2026, life#2051): kept here only for the replay's copies older than that.
// Delete this file once the replay window starts after 4 Dec 2026.

const MatterStep = z
  .object({
    day: isoDate,
    quote: z.string().min(1).max(300),
    ref: z.string().min(1),
  })
  .strict();
type MatterStep = z.infer<typeof MatterStep>;

const Matter = z
  .object({
    areas: z.array(slug),
    id: MatterId,
    name: z.string().trim().min(1).max(120),
    projects: z.array(slug),
    steps: z.array(MatterStep).min(1),
  })
  .strict();
type Matter = z.infer<typeof Matter>;

export const MatterBatch = z
  .object({
    at: isoDateTime,
    madeBy: MadeBy,
    matters: z.array(Matter),
    offered: z.array(z.string().min(1)),
    schemaVersion: z.literal(1),
  })
  .strict();
type MatterBatch = z.infer<typeof MatterBatch>;

const MatterDirectionFields = z.object({
  endingRecords: z.array(z.string().min(1)).max(3).optional(),
  goal: GoalText,
  nextStep: NextStep.optional(),
});

const isNextStepOrOver = (d: { endingRecords?: unknown; nextStep?: unknown }) =>
  (d.nextStep === undefined) !== (d.endingRecords === undefined);

const ONE_OF =
  "a direction gives a next step or the records that show it is over";

const MatterDirectionDraft = MatterDirectionFields.extend({
  laterShown: z.array(z.string().min(1)).max(LATER_SHOWN).optional(),
  ...PINNED,
})
  .strict()
  .refine(isNextStepOrOver, ONE_OF);

export const MatterDirectionBatch = z
  .object({
    at: isoDateTime,
    directions: z.array(MatterDirectionDraft),
    madeBy: MadeBy,
    schemaVersion: z.literal(1),
  })
  .strict();

interface DirectionPin extends Pin {
  by: "life" | "owner";
  endingRecords?: readonly string[];
  goal?: string;
  laterShown?: readonly string[];
  nextStep?: NextStep;
  prompt?: string;
}

const Link = z
  .object({
    earlier: ObservationId,
    later: z.union([ObservationId, EpisodeId]),
    quote: z.string().min(1).max(300),
    relation: z.literal("ends"),
  })
  .strict();

const LinkBatch = z
  .object({
    at: isoDateTime,
    links: z.array(Link),
    madeBy: MadeBy,
    offered: z.array(z.union([ObservationId, EpisodeId])),
    open: z.array(ObservationId),
    schemaVersion: z.literal(1),
    subject: z.union([MatterId, SubjectRef]),
  })
  .strict();

export const MATTERS_PROMPT = "memory-matters.v2";

/** The legacy matters as `matters.jsonl` read: the latest line naming a step's matter holds it. */
function mattersNow(all: MatterBatch[], deleted: ReadonlySet<string>) {
  const byId = new Map<string, Matter & { steps: MatterStep[] }>();
  const placedIn = new Map<string, string>();
  for (const b of all.filter((x) =>
    isPromptVersion(x.madeBy.prompt, MATTERS_PROMPT)
  )) {
    for (const m of b.matters) {
      const steps = new Map(byId.get(m.id)?.steps.map((x) => [x.ref, x]));
      for (const step of m.steps) {
        const was = placedIn.get(step.ref);
        const from = was && was !== m.id ? byId.get(was) : undefined;
        if (from) {
          from.steps = from.steps.filter((x) => x.ref !== step.ref);
        }
        placedIn.set(step.ref, m.id);
        steps.set(step.ref, step);
      }
      byId.set(m.id, { ...m, steps: [...steps.values()] });
    }
  }
  return {
    matters: [...byId.values()].filter(
      (m) => m.steps.length > 0 && !deleted.has(m.id)
    ),
  };
}

/** Minimal shape of a stored instruction needed for `what-to-ask` -> `suppress` migration. */
export interface MigratableInstruction {
  effect?: string;
  id: string;
  replaces?: string;
  said: string;
  scope: string;
  text: string;
  until?: string;
}

/**
 * Returns append-only `suppress` replacement requests for every live `what-to-ask` instruction
 * (not already replaced, not expired at `now`, not deleted). Pure.
 */
export function migratedWhatToAskOf(
  all: readonly MigratableInstruction[],
  deleted: ReadonlySet<string>,
  now: Date
): (typeof InstructionRequest._input)[] {
  const replaced = new Set(
    all.flatMap((i) => (i.replaces ? [i.replaces] : []))
  );
  const nowMs = now.getTime();
  return all
    .filter(
      (i) =>
        i.effect === "what-to-ask" &&
        !replaced.has(i.id) &&
        !deleted.has(i.id) &&
        !(i.until && Date.parse(i.until) <= nowMs)
    )
    .map((i) => ({
      effect: "suppress" as const,
      replaces: i.id,
      said: i.said,
      scope: i.scope,
      text: i.text,
      ...(i.until ? { until: i.until } : {}),
    }));
}

const readJsonlList = <T>(
  path: string,
  schema: Parameters<typeof readAppended<T, T[]>>[1]
) =>
  existsSync(path)
    ? readAppended(
        path,
        schema,
        (last?: T[]) => [...(last ?? [])],
        (all, item) => {
          all.push(item);
        }
      )
    : [];

const readDirCorrections = (dir: string) =>
  readJsonlList(join(dir, "memory", "corrections.jsonl"), Correction);

const readDirInstructions = (dir: string) =>
  readJsonlList(join(dir, "memory", "instructions.jsonl"), OwnerInstruction);

/** Whether `dir` still needs the open-matters seed, the `what-to-ask` -> `suppress` migration or the restore. */
export function hasPendingAttentionMigration(dir: string, now: Date): boolean {
  const mem = join(dir, "memory");
  if (
    existsSync(join(mem, "matters.jsonl")) &&
    !existsSync(join(mem, "attention-matters.jsonl"))
  ) {
    return true;
  }
  const corrections = readDirCorrections(dir);
  if (unrestoredOf(dir, corrections).length > 0) {
    return true;
  }
  const instructionsPath = join(mem, "instructions.jsonl");
  if (!existsSync(instructionsPath)) {
    return false;
  }
  const deleted = deletionsOf(corrections).refs;
  return migratedWhatToAskOf(readDirInstructions(dir), deleted, now).length > 0;
}

const MIGRATED_KEY = "migrated:";
/** A restored deadline is a day: noon UTC keeps it on that day in every zone. */
const dayDeadlineOf = (day: string) => Date.parse(`${day}T12:00:00.000Z`);

/** The live migrated matters still as the seed wrote them (rev 1, open): what the restore rewrites, each once. */
function unrestoredOf(
  dir: string,
  corrections: readonly Correction[]
): AttentionMatter[] {
  const path = join(dir, "memory", "attention-matters.jsonl");
  return existsSync(path)
    ? readAttentionMatters(deletionsOf(corrections), undefined, path).filter(
        (m) =>
          m.matterKey.startsWith(MIGRATED_KEY) &&
          m.rev === 1 &&
          (m.state === "open" || m.state === "offered")
      )
    : [];
}

/**
 * A migrated matter with what the seed dropped put back: each open step's due day (its observation's `when`, its
 * to-do item's `due`) and kind, the people of its steps when it has none, and a deadline from the earliest open
 * due day still ahead (a passed one stays on its step only: a past deadline would refuse every later update).
 */
export function restoredMatterOf(
  m: AttentionMatter,
  ctx: LegacyContext,
  rules: Parameters<typeof attentionPolicyHash>[1],
  now: Date
): AttentionMatter {
  const nowMs = now.getTime();
  const steps = m.steps.map((step) => {
    const due =
      step.due ??
      (isStepOpen(step.ref, ctx)
        ? (ctx.obsById.get(step.ref)?.when ?? ctx.todoDue.get(step.ref))
        : undefined);
    return {
      ...step,
      kind: legacyStepKindOf(step.ref, ctx),
      ...(due ? { due } : {}),
    };
  });
  const ahead = steps
    .flatMap((step) =>
      step.due && !step.ending ? [dayDeadlineOf(step.due)] : []
    )
    .filter((ms) => ms > nowMs);
  const deadline =
    m.deadline ?? (ahead.length > 0 ? iso(Math.min(...ahead)) : null);
  const checkMs = deadline ? Date.parse(deadline) - DAY : null;
  const nextCheck =
    m.nextCheck ??
    (checkMs !== null && checkMs > nowMs + 15 * MIN ? iso(checkMs) : null);
  const draft = {
    ...m,
    at: now.toISOString(),
    deadline,
    nextCheck,
    people: m.people.length > 0 ? m.people : peopleOfLegacySteps(m.steps, ctx),
    rev: m.rev + 1,
    steps,
  };
  return AttentionMatter.parse({
    ...draft,
    policyHash: attentionPolicyHash(subjectOfMatter(draft), rules),
  });
}

/** His `suppress` and `catch` rules in force at `now` among `all` (the dir-scoped `attentionRulesNow`). */
const liveRulesOf = (
  all: readonly OwnerInstruction[],
  deleted: ReadonlySet<string>,
  now: Date
) => {
  const replaced = new Set(
    all.flatMap((i) => (i.replaces ? [i.replaces] : []))
  );
  return all.filter(
    (i) =>
      (i.effect === "suppress" || i.effect === "catch") &&
      !replaced.has(i.id) &&
      !deleted.has(i.id) &&
      !(i.until && Date.parse(i.until) <= now.getTime())
  );
};

/** Appends one restored revision for each migrated matter still as seeded (`restoredMatterOf`). */
function restoreMigratedMattersInDir(
  dir: string,
  corrections: Correction[],
  rules: Parameters<typeof attentionPolicyHash>[1],
  now: Date
): number {
  const unrestored = unrestoredOf(dir, corrections);
  if (unrestored.length === 0) {
    return 0;
  }
  const ctx = readLegacyContext(dir, corrections);
  appendJsonl(
    join(dir, "memory", "attention-matters.jsonl"),
    AttentionMatter,
    unrestored.map((m) => restoredMatterOf(m, ctx, rules, now))
  );
  return unrestored.length;
}

const ACTIONABLE_OBS = new Set(["promise", "to_do", "waiting_on_someone"]);

interface LegacyContext {
  byUnit: ReadonlyMap<string, Observation[]>;
  closedRefs: ReadonlySet<string>;
  obsById: ReadonlyMap<string, Observation>;
  reopened: ReadonlyMap<string, string>;
  /** Each to-do item's due day, by ledger key. */
  todoDue: ReadonlyMap<string, string>;
  todoKeys: ReadonlySet<string>;
}

/** Every observation in `dir`, oldest month first (`memory/observations/<yyyy-mm>.jsonl`). */
function readDirObservations(dir: string): Observation[] {
  const folder = join(dir, "memory", "observations");
  return existsSync(folder)
    ? readdirSync(folder)
        .filter((n) => n.endsWith(".jsonl"))
        .toSorted()
        .flatMap((n) => readJsonlList(join(folder, n), Observation))
    : [];
}

function readLegacyContext(
  dir: string,
  corrections: Correction[]
): LegacyContext {
  const mem = join(dir, "memory");
  const reopened = reopenedAtOf(corrections);
  const notReopened = (ref: string, closedAt: string) =>
    (reopened.get(ref) ?? "") <= closedAt;

  const ledger = readJsonlList(join(mem, "ledger.jsonl"), LedgerEntry);
  const todos = [...todoItemsOf(ledger).values()];
  const todoKeys = new Set(todos.map((t) => t.key));
  const todoDue = new Map(
    todos.flatMap((t) => {
      const day = isoDate.safeParse(String(t.fields.due ?? "").slice(0, 10));
      return day.success ? [[t.key, day.data] as const] : [];
    })
  );

  const latestAnswers = new Map<string, FactCheckAnswer>();
  for (const a of readJsonlList(
    join(mem, "fact-check-answers.jsonl"),
    FactCheckAnswer
  )) {
    latestAnswers.set(a.ref, a);
  }
  const answeredOutdated = [...latestAnswers.values()]
    .filter((a) => a.answer === "outdated" && notReopened(a.ref, a.at))
    .map((a) => a.ref);

  const superseded = readJsonlList(
    join(mem, "supersessions.jsonl"),
    Supersession
  )
    .filter((s) => notReopened(s.observation, s.at))
    .map((s) => s.observation);

  const linkedClosed = readJsonlList(
    join(mem, "links.jsonl"),
    LinkBatch
  ).flatMap((b) =>
    b.links.filter((l) => notReopened(l.earlier, b.at)).map((l) => l.earlier)
  );

  const closedRefs = new Set([
    ...todos.filter((t) => !isOpenTodoItem(t)).map((t) => t.key),
    ...outdatedBy(corrections).map((r) => r.observation),
    ...answeredOutdated,
    ...superseded,
    ...linkedClosed,
  ]);

  const obs = readDirObservations(dir);
  return {
    byUnit: Map.groupBy(obs, (o) => o.unit),
    closedRefs,
    obsById: new Map(obs.map((o) => [o.id, o])),
    reopened,
    todoDue,
    todoKeys,
  };
}

function isStepOpen(ref: string, ctx: LegacyContext): boolean {
  if (ctx.closedRefs.has(ref)) {
    return false;
  }
  if (ref.startsWith("unit_")) {
    const unitObs = ctx.byUnit.get(ref) ?? [];
    if (unitObs.length === 0) {
      return true;
    }
    return unitObs.some(
      (o) => ACTIONABLE_OBS.has(o.type) && !ctx.closedRefs.has(o.id)
    );
  }
  return true;
}

function isLegacyMatterOpen(
  steps: readonly { ref: string }[],
  ctx: LegacyContext,
  overAt: string | undefined
): boolean {
  if (overAt && !steps.some((s) => (ctx.reopened.get(s.ref) ?? "") > overAt)) {
    return false;
  }
  return steps.some((s) => isStepOpen(s.ref, ctx));
}

function peopleOfLegacySteps(
  steps: readonly { ref: string }[],
  ctx: LegacyContext
): string[] {
  const out = new Set<string>();
  const addObs = (o: Observation) => {
    for (const r of [o.speaker, ...o.subjects]) {
      if (r !== OWNER && PersonRef.safeParse(r).success) {
        out.add(r);
      }
    }
  };
  for (const s of steps) {
    const direct = ctx.obsById.get(s.ref);
    if (direct) {
      addObs(direct);
    }
    for (const uo of ctx.byUnit.get(s.ref) ?? []) {
      addObs(uo);
    }
  }
  return [...out];
}

function legacyStepKindOf(
  ref: string,
  ctx: LegacyContext
): AttentionStep["kind"] {
  if (ctx.todoKeys.has(ref) || ref.startsWith("entry_")) {
    return "todo_item";
  }
  if (ref.startsWith("unit_")) {
    return "episode";
  }
  const obs = ctx.obsById.get(ref);
  if (obs) {
    const parsed = AttentionStepKind.safeParse(obs.type);
    return parsed.success ? parsed.data : "to_do";
  }
  return ref.startsWith("obs_") ? "to_do" : "fact";
}

function seedMatterFromLegacy(
  m: ReturnType<typeof mattersNow>["matters"][number],
  pins: {
    goal?: string;
    important: boolean;
    nextStep?: NextStep;
    project?: string;
  },
  ctx: LegacyContext,
  rules: Parameters<typeof attentionPolicyHash>[1],
  at: string
): AttentionMatter {
  const sources: AttentionSource[] = [
    ...new Map(
      m.steps.slice(-6).map((s): [string, AttentionSource] => {
        const stepAt = `${s.day}T00:00:00.000Z`;
        const quote = s.quote.trim().slice(0, 300);
        return [
          `${s.ref}\0${stepAt}`,
          { at: stepAt, ...(quote ? { quote } : {}), sourceRef: s.ref },
        ];
      })
    ).values(),
  ].slice(-6);
  const steps: AttentionStep[] = m.steps.map((s) => ({
    kind: legacyStepKindOf(s.ref, ctx),
    ref: s.ref,
  }));
  const areas = m.areas.filter((a) => slug.safeParse(a).success);
  const projects = (pins.project ? [pins.project] : m.projects).filter(
    (p) => slug.safeParse(p).success
  );
  const title = clip(m.name.trim() || m.id, 160);
  const goal = clip((pins.goal ?? m.name).trim() || title, 200);
  const draft = {
    areas,
    at,
    deadline: null,
    delivery: "offer" as const,
    evidence: "strong" as const,
    feedback: null,
    goal,
    id: m.id,
    impact: pins.important ? ("high" as const) : ("medium" as const),
    materialChange: "none" as const,
    matterKey: `migrated:${m.id}`,
    nextCheck: null,
    ...(pins.nextStep ? { nextStep: pins.nextStep } : {}),
    notifiedAt: at,
    notifiedDeadline: null,
    notifiedVersions: sourceVersionsOf(sources),
    people: peopleOfLegacySteps(m.steps, ctx),
    policyHash: "0000000000000000",
    projects,
    rev: 1,
    schemaVersion: 1 as const,
    snoozedUntil: null,
    sources,
    state: "offered" as const,
    steps,
    title,
    unknowns: [],
  };
  const policyHash = attentionPolicyHash(subjectOfMatter(draft), rules);
  return AttentionMatter.parse({ ...draft, policyHash });
}

function ownerPinFromCorrection(c: Correction) {
  if (c.kind === "matter-direction") {
    return {
      dir: {
        at: c.at,
        by: "owner" as const,
        ...(c.matter ? { matter: c.matter } : {}),
        steps: c.steps,
        ...(c.goal ? { goal: c.goal } : {}),
        ...(c.nextStep ? { nextStep: c.nextStep } : {}),
      },
    };
  }
  if (c.kind === "matter-important") {
    return {
      imp: {
        at: c.at,
        important: c.important,
        ...(c.matter ? { matter: c.matter } : {}),
        steps: c.steps,
      },
    };
  }
  if (c.kind === "matter-project") {
    return {
      proj: {
        at: c.at,
        ...(c.matter ? { matter: c.matter } : {}),
        project: c.project,
        steps: c.steps,
      },
    };
  }
  return {};
}

function readLegacyPinsInDir(dir: string, corrections: Correction[]) {
  const dirPath = join(dir, "memory", "matter-directions.jsonl");
  const drafts: DirectionPin[] = readJsonlList(
    dirPath,
    MatterDirectionBatch
  ).flatMap((b) =>
    b.directions.map((d) => ({
      at: b.at,
      by: "life" as const,
      prompt: b.madeBy.prompt,
      ...d,
    }))
  );
  const mapped = corrections.map(ownerPinFromCorrection);
  return {
    directions: [...drafts, ...mapped.flatMap((x) => (x.dir ? [x.dir] : []))],
    important: mapped.flatMap((x) => (x.imp ? [x.imp] : [])),
    projects: mapped.flatMap((x) => (x.proj ? [x.proj] : [])),
  };
}

function latestDirectionsMap(
  find: ReturnType<
    typeof matterFinderOf<ReturnType<typeof mattersNow>["matters"][number]>
  >,
  directions: readonly DirectionPin[]
) {
  const out = new Map<
    string,
    {
      goal?: string;
      goalBy?: "life" | "owner";
      nextStep?: NextStep;
      overAt?: string;
    }
  >();
  for (const [m, p] of pinnedOf(find, directions)) {
    const cur = out.get(m.id) ?? {};
    const nextStep = p.nextStep
      ? NextStep.safeParse(p.nextStep).data
      : undefined;
    // Match `directionsOf`: an owner's goal is never overwritten by a later Life draft.
    const keepGoal = p.goal && !(cur.goalBy === "owner" && p.by === "life");
    out.set(m.id, {
      goal: keepGoal ? p.goal : cur.goal,
      goalBy: keepGoal ? p.by : cur.goalBy,
      nextStep: p.nextStep || p.by === "life" ? nextStep : cur.nextStep,
      overAt: p.by === "life" && p.endingRecords?.length ? p.at : undefined,
    });
  }
  return out;
}

function seedOpenMattersInDir(
  dir: string,
  corrections: Correction[],
  deleted: ReadonlySet<string>,
  allInstructions: OwnerInstruction[],
  now: Date
): number {
  const mem = join(dir, "memory");
  const mattersPath = join(mem, "matters.jsonl");
  const attentionPath = join(mem, "attention-matters.jsonl");
  if (!(existsSync(mattersPath) && !existsSync(attentionPath))) {
    return 0;
  }
  const at = now.toISOString();
  const liveRules = liveRulesOf(allInstructions, deleted, now);
  const legacy = mattersNow(
    readJsonlList(mattersPath, MatterBatch),
    deleted
  ).matters;
  const ctx = readLegacyContext(dir, corrections);
  const pins = readLegacyPinsInDir(dir, corrections);
  const find = matterFinderOf(legacy);
  const importantIds = importantIdsOf(find, pins.important);
  const projectMap = chosenProjectsOf(find, pins.projects);
  const dirByMatter = latestDirectionsMap(find, pins.directions);

  const seeded = legacy.flatMap((m) => {
    if (!MatterId.safeParse(m.id).success) {
      return [];
    }
    const d = dirByMatter.get(m.id);
    if (!isLegacyMatterOpen(m.steps, ctx, d?.overAt)) {
      return [];
    }
    return [
      seedMatterFromLegacy(
        m,
        {
          goal: d?.goal,
          important: importantIds.has(m.id),
          nextStep: d?.nextStep,
          project: projectMap.get(m.id),
        },
        ctx,
        liveRules,
        at
      ),
    ];
  });
  if (seeded.length > 0) {
    appendJsonl(attentionPath, AttentionMatter, seeded);
  } else {
    writeWhole(attentionPath, "");
  }
  return seeded.length;
}

/**
 * Executes the idempotent Phase 4 migration strictly inside `dir` (caller holds `memory-lock.ts`):
 * 1) Appends `suppress` replacements for any live `what-to-ask` instructions in `dir/memory/instructions.jsonl`.
 * 2) Seeds open legacy matters from `dir/memory/matters.jsonl` + pins into `dir/memory/attention-matters.jsonl`.
 */
export function runAttentionMigrationInDir(
  dir: string,
  now: Date
): {
  instructionsMigrated: number;
  mattersRestored: number;
  mattersSeeded: number;
} {
  const mem = join(dir, "memory");
  const at = now.toISOString();
  const corrections = readDirCorrections(dir);
  const deleted = deletionsOf(corrections).refs;
  const instructionsPath = join(mem, "instructions.jsonl");
  let allInstructions = readDirInstructions(dir);
  const replacements = migratedWhatToAskOf(allInstructions, deleted, now);
  if (replacements.length > 0) {
    const newLines = replacements.map((r) =>
      OwnerInstruction.parse({
        ...InstructionRequest.parse(r),
        at,
        id: newId("ins"),
        schemaVersion: 1,
      })
    );
    appendJsonl(instructionsPath, OwnerInstruction, newLines);
    allInstructions = [...allInstructions, ...newLines];
  }
  const mattersSeeded = seedOpenMattersInDir(
    dir,
    corrections,
    deleted,
    allInstructions,
    now
  );
  const mattersRestored = restoreMigratedMattersInDir(
    dir,
    corrections,
    liveRulesOf(allInstructions, deleted, now),
    now
  );
  return {
    instructionsMigrated: replacements.length,
    mattersRestored,
    mattersSeeded,
  };
}
