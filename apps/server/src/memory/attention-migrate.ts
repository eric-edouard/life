import { existsSync } from "node:fs";
import { join } from "node:path";
import { appendJsonl, readAppended, writeWhole } from "../core/files";
import { newId } from "../core/hash";
import {
  AttentionMatter,
  type AttentionSource,
  type AttentionStep,
} from "../records/attention";
import { slug } from "../records/fields";
import { LedgerEntry } from "../records/ledger-entry";
import {
  type DirectionPin,
  MatterBatch,
  MatterDirectionBatch,
  MatterId,
  NextStep,
} from "../records/matter";
import { Correction } from "../records/observation";
import {
  isOpenTodoItem,
  todoItemsOf,
} from "../todo-list/todo-items-from-ledger";
import { subjectOfMatter } from "./attention-filter";
import { sourceVersionsOf } from "./attention-state";
import { deletionsOf } from "./deletions";
import {
  attentionPolicyHash,
  InstructionRequest,
  OwnerInstruction,
} from "./instructions";
import { chosenProjectsOf, importantIdsOf, pinnedOf } from "./matter-pins";
import { matterFinderOf } from "./matter-read";
import { mattersNow } from "./matters";
import { outdatedBy, reopenedAtOf } from "./retirements";
import { clip } from "./units";

// Pure & dir-scoped one-time migration builders for Phase 4 cutover:
// 1) Seed currently open legacy matters into `memory/attention-matters.jsonl`,
//    preserving `matter_*` IDs and `steps[]` anchors without flooding the inbox.
// 2) Replace live `what-to-ask` instructions with append-only `suppress` instructions.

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

function readDirCorrections(dir: string) {
  const path = join(dir, "memory", "corrections.jsonl");
  return readJsonlList(path, Correction);
}

function readDirInstructions(dir: string) {
  const path = join(dir, "memory", "instructions.jsonl");
  return readJsonlList(path, OwnerInstruction);
}

/** Whether `dir` still needs either the open-matters seed or `what-to-ask` -> `suppress` migration. */
export function hasPendingAttentionMigration(dir: string, now: Date): boolean {
  const mem = join(dir, "memory");
  if (
    existsSync(join(mem, "matters.jsonl")) &&
    !existsSync(join(mem, "attention-matters.jsonl"))
  ) {
    return true;
  }
  const instructionsPath = join(mem, "instructions.jsonl");
  if (!existsSync(instructionsPath)) {
    return false;
  }
  const deleted = deletionsOf(readDirCorrections(dir)).refs;
  return migratedWhatToAskOf(readDirInstructions(dir), deleted, now).length > 0;
}

function isLegacyMatterOpen(
  steps: readonly { ref: string }[],
  closedRefs: ReadonlySet<string>,
  overAt: string | undefined,
  reopened: ReadonlyMap<string, string>
): boolean {
  if (overAt && !steps.some((s) => (reopened.get(s.ref) ?? "") > overAt)) {
    return false;
  }
  return steps.some((s) => !closedRefs.has(s.ref));
}

function seedMatterFromLegacy(
  m: ReturnType<typeof mattersNow>["matters"][number],
  pins: {
    goal?: string;
    important: boolean;
    nextStep?: NextStep;
    project?: string;
  },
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
    kind: s.ref.startsWith("obs_") ? "to_do" : "fact",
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
    people: [] as string[],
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
    { goal?: string; nextStep?: NextStep; overAt?: string }
  >();
  for (const [m, p] of pinnedOf(find, directions)) {
    const cur = out.get(m.id) ?? {};
    const nextStep = p.nextStep
      ? NextStep.safeParse(p.nextStep).data
      : undefined;
    out.set(m.id, {
      goal: p.goal ?? cur.goal,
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
  const replaced = new Set(
    allInstructions.flatMap((i) => (i.replaces ? [i.replaces] : []))
  );
  const liveRules = allInstructions.filter(
    (i) =>
      (i.effect === "suppress" || i.effect === "catch") &&
      !replaced.has(i.id) &&
      !deleted.has(i.id) &&
      !(i.until && Date.parse(i.until) <= now.getTime())
  );
  const legacy = mattersNow(
    readJsonlList(mattersPath, MatterBatch),
    deleted
  ).matters;
  const ledger = readJsonlList(join(mem, "ledger.jsonl"), LedgerEntry);
  const closedRefs = new Set([
    ...[...todoItemsOf(ledger).values()]
      .filter((t) => !isOpenTodoItem(t))
      .map((t) => t.key),
    ...outdatedBy(corrections).map((r) => r.observation),
  ]);
  const reopened = reopenedAtOf(corrections);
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
    if (!isLegacyMatterOpen(m.steps, closedRefs, d?.overAt, reopened)) {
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
): { instructionsMigrated: number; mattersSeeded: number } {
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
  return { instructionsMigrated: replacements.length, mattersSeeded };
}
