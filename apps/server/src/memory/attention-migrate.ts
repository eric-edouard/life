import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { DAY, iso, MIN } from "../core/clock";
import {
  appendJsonl,
  readAppended,
  writeJson,
  writeWhole,
} from "../core/files";
import { newId } from "../core/hash";
import {
  AttentionMatter,
  type AttentionSource,
  type AttentionStep,
  AttentionStepKind,
} from "../records/attention";
import { FactCheckAnswer } from "../records/fact-check";
import { isoDate, MadeBy, PersonRef, slug } from "../records/fields";
import { LedgerEntry } from "../records/ledger-entry";
import { LinkBatch } from "../records/link";
import {
  type DirectionPin,
  MatterBatch,
  MatterDirectionBatch,
  MatterId,
  NextStep,
} from "../records/matter";
import { Correction, Observation, Supersession } from "../records/observation";
import {
  isOpenTodoItem,
  todoItemsOf,
} from "../todo-list/todo-items-from-ledger";
import { subjectOfMatter } from "./attention-filter";
import { sourceVersionsOf } from "./attention-state";
import { appendAttentionMatter, readAttentionMatters } from "./attention-store";
import { deletionsOf } from "./deletions";
import {
  attentionPolicyHash,
  InstructionRequest,
  OwnerInstruction,
} from "./instructions";
import { FoldGroup, foldOf } from "./matter-endings";
import { chosenProjectsOf, importantIdsOf, pinnedOf } from "./matter-pins";
import { matterFinderOf } from "./matter-read";
import { mattersNow } from "./matters";
import { OWNER } from "./read-truth";
import { outdatedBy, reopenedAtOf } from "./retirements";
import { clip } from "./units";

// Pure & dir-scoped one-time migration builders for Phase 4 cutover:
// 1) Seed currently open legacy matters into `memory/attention-matters.jsonl`,
//    preserving `matter_*` IDs, `steps[]` anchors, people, and owner goals without flooding the inbox.
// 2) Replace live `what-to-ask` instructions with append-only `suppress` instructions.
// 3) Restore what the seed of 2 Dec 2026 dropped from the migrated matters (it read observations from a file that
//    does not exist): each open step's due date and kind, the matter's deadline and people (the owner's OK, 3 Dec 2026).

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

/** The fold list he approved (life#2035, 3 Dec 2026) in his data repo, and what applying it did, written once it ran. */
export const FOLD_PLAN = join("docs", "matter-folds-2026-12-03.json");
export const FOLD_APPLIED = join(
  "docs",
  "matter-folds-2026-12-03.applied.json"
);
const FoldPlan = z
  .object({ groups: z.array(FoldGroup), madeBy: MadeBy })
  .strict();

export const hasPendingFoldPlan = (dir: string) =>
  existsSync(join(dir, FOLD_PLAN)) && !existsSync(join(dir, FOLD_APPLIED));

/**
 * Folds each group of the approved plan in `dir` (`foldOf`; caller holds `memory-lock.ts`, after the attention
 * migration): of each group, the matters still live, open and in no earlier group fold, or nothing under two. What it
 * did goes to `FOLD_APPLIED`, so it runs once.
 */
export function runFoldPlanInDir(dir: string, now: Date) {
  const plan = FoldPlan.parse(
    JSON.parse(readFileSync(join(dir, FOLD_PLAN), "utf8"))
  );
  const file = join(dir, "memory", "attention-matters.jsonl");
  const deletions = deletionsOf(readDirCorrections(dir));
  const rules = liveRulesOf(readDirInstructions(dir), deletions.refs, now);
  const live = readAttentionMatters(deletions, undefined, file);
  const open = new Set(
    live
      .filter((m) => m.state === "open" || m.state === "offered")
      .map((m) => m.id)
  );
  let groups = 0;
  let folded = 0;
  for (const g of plan.groups) {
    const matters = [...new Set(g.matters)].filter((id) => open.has(id));
    for (const id of matters.length < 2 ? [] : matters) {
      open.delete(id);
    }
    const revs =
      matters.length < 2
        ? []
        : foldOf({ ...g, matters }, live, now.toISOString(), plan.madeBy, (m) =>
            attentionPolicyHash(subjectOfMatter(m), rules)
          );
    for (const r of revs) {
      appendAttentionMatter(r, file);
    }
    if (revs.length > 0) {
      groups += 1;
      folded += revs.length - 1;
    }
  }
  const result = { folded, groups, planned: plan.groups.length };
  writeJson(join(dir, FOLD_APPLIED), { ...result, at: now.toISOString() });
  return result;
}
