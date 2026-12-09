import { existsSync } from "node:fs";
import { join } from "node:path";
import { appendJsonl, linesOf } from "../core/files";
import { newId } from "../core/hash";
import { log } from "../core/log";
import { pinOfCorrection } from "../memory/matters/matter-carry";
import {
  emptyMatterFold,
  foldMatterEvents,
  isEventDeleted,
  readMatterLog,
  recordInstantsNow,
  withSendersOf,
} from "../memory/matters/matter-events";
import { readMatters } from "../memory/matters/matter-store";
import { deletionsNow } from "../memory/memory-files";
import { isDerivedRefOf } from "../memory/refs";
import { MatterEvent, type RawRef } from "../records/matter-event";

type MatterPin = Extract<MatterEvent, { kind: "pin" }>["pin"];
type LegacyMatter = ReturnType<typeof readMatters>[number];
type MatterEventDraft = MatterEvent extends infer E
  ? E extends MatterEvent
    ? Omit<E, "id">
    : never
  : never;

const FIX_3A_DAY = "2026-12-06";

const jsonObjectsOf = (file: string): Record<string, unknown>[] =>
  existsSync(file)
    ? linesOf(file).flatMap((l) => {
        try {
          return [JSON.parse(l) as Record<string, unknown>];
        } catch {
          return [];
        }
      })
    : [];

const correctionNamesMatter = (
  c: Record<string, unknown>,
  m: LegacyMatter
): boolean => {
  if (c.kind === "deleted") {
    return false;
  }
  if (c.matter === m.id) {
    return true;
  }
  if (typeof c.ref === "string" && c.ref.includes(m.id)) {
    return true;
  }
  if (typeof c.note === "string" && c.note.includes(m.id)) {
    return true;
  }
  const stepRefs = new Set(m.steps.map((s) => s.ref));
  if (Array.isArray(c.steps) && c.steps.some((r) => stepRefs.has(String(r)))) {
    return true;
  }
  return (
    Array.isArray(c.observations) &&
    c.observations.some((r) => stepRefs.has(String(r)))
  );
};

function pinsOfClosedMatter(
  m: LegacyMatter,
  corrections: readonly Record<string, unknown>[]
): MatterPin[] {
  const pins = new Map<string, MatterPin>();
  if (m.feedback) {
    pins.set("feedback", { field: "feedback", value: m.feedback });
  }
  if (m.rejectedClosures?.length) {
    pins.set("rejectedClosures", {
      field: "rejectedClosures",
      value: m.rejectedClosures,
    });
  }
  for (const c of corrections) {
    if (!correctionNamesMatter(c, m)) {
      continue;
    }
    const parsed = MatterEvent.safeParse({
      at: m.at,
      by: "owner",
      id: "mev_000000000000",
      kind: "pin",
      matterId: m.id,
      pin: pinOfCorrection(c),
    });
    if (parsed.success && parsed.data.kind === "pin") {
      pins.set(parsed.data.pin.field, parsed.data.pin);
    }
  }
  return [...pins.values()];
}

function rawByOf(refs: readonly RawRef[], isOwnerNamed: boolean) {
  if (refs.some((r) => !isDerivedRefOf(r.ref))) {
    return "code" as const;
  }
  return isOwnerNamed ? ("owner" as const) : undefined;
}

const makeMatterEvent = (draft: MatterEventDraft): MatterEvent =>
  withSendersOf(MatterEvent.parse({ ...draft, id: newId("mev") }));

function stepEventsOfClosedMatter(
  m: LegacyMatter,
  primary: RawRef,
  refAt: (ref: string, at: string) => RawRef,
  isOwnerNamed: boolean
): MatterEvent[] {
  const out: MatterEvent[] = [];
  for (const s of m.steps) {
    const stepRefs = [
      refAt(s.ref, m.at),
      ...(!isDerivedRefOf(primary.ref) && primary.ref !== s.ref
        ? [primary]
        : []),
    ].slice(0, 6);
    const by = rawByOf(stepRefs, isOwnerNamed);
    if (!by) {
      continue;
    }
    const step = makeMatterEvent({
      at: m.at,
      by,
      ...(s.due ? { due: s.due } : {}),
      kind: "step",
      matterId: m.id,
      owes: "owner",
      refs: stepRefs,
      ...(s.kind ? { stepKind: s.kind } : {}),
      text: s.ref.slice(0, 200),
    });
    out.push(step);
    if (s.ending === "done" || s.ending === "dismissed") {
      out.push(
        makeMatterEvent({
          at: m.closedAt ?? m.at,
          by,
          ending: s.ending === "done" ? "done" : "dropped",
          kind: "step_ended",
          matterId: m.id,
          refs: stepRefs,
          step: step.id,
        })
      );
    }
  }
  return out;
}

type ReclosePlan =
  | { closedBy: "code" | "owner"; events: MatterEvent[]; kind: "events" }
  | { kind: "skipped_no_ref" };

function buildRecloseEvents(
  m: LegacyMatter,
  corrections: readonly Record<string, unknown>[]
): ReclosePlan {
  const isOwnerNamed = corrections.some((c) => correctionNamesMatter(c, m));
  const sourceRefs: RawRef[] = m.sources.map((s) => ({
    at: s.at,
    ref: s.sourceRef,
    ...(s.channel ? { channel: s.channel } : {}),
    ...(s.quote ? { quote: s.quote } : {}),
  }));
  const byRef = new Map(sourceRefs.map((r) => [r.ref, r]));
  const refAt = (ref: string, at: string): RawRef =>
    byRef.get(ref) ?? { at, ref };
  const sorted = sourceRefs.toSorted(
    (a, b) => Date.parse(a.at) - Date.parse(b.at)
  );
  const primary = sorted.find((r) => !isDerivedRefOf(r.ref)) ??
    (m.primarySource ? refAt(m.primarySource, m.at) : undefined) ??
    sorted[0] ?? { at: m.at, ref: m.id };
  const openedBy = rawByOf([primary], isOwnerNamed);
  if (!openedBy) {
    return { kind: "skipped_no_ref" };
  }

  const ending = m.state === "done" ? "done" : "dropped";
  const closedAt = m.closedAt ?? m.at;
  const isOwnerClose = isOwnerNamed && m.closedBy !== "life";
  let closedBy: "code" | "owner";
  let closedRefs: RawRef[];
  if (isOwnerClose) {
    closedBy = "owner";
    closedRefs = (m.closingRefs ?? [])
      .slice(0, 6)
      .map((ref) => refAt(ref, closedAt));
  } else {
    closedBy = "code";
    const rawClosing = (m.closingRefs ?? [])
      .map((ref) => refAt(ref, closedAt))
      .filter((r) => !isDerivedRefOf(r.ref));
    const fallbackRaw = sourceRefs.filter(
      (r) =>
        !isDerivedRefOf(r.ref) &&
        (ending === "dropped" || r.ref !== primary.ref)
    );
    const rawPool = [...rawClosing, ...fallbackRaw].filter(
      (r, i, a) => a.findIndex((x) => x.ref === r.ref) === i
    );
    const hasUsableRaw = rawPool.some(
      (r) => ending === "dropped" || r.ref !== primary.ref
    );
    if (!hasUsableRaw) {
      return { kind: "skipped_no_ref" };
    }
    closedRefs = rawPool.slice(0, 6);
  }

  const orderedSources = [
    ...sourceRefs.filter((r) => !isDerivedRefOf(r.ref)),
    ...sourceRefs.filter((r) => isDerivedRefOf(r.ref)),
  ].slice(0, 6);
  const revisedRefs =
    !isOwnerNamed &&
    orderedSources.length > 0 &&
    !orderedSources.some((r) => !isDerivedRefOf(r.ref))
      ? [primary, ...orderedSources].slice(0, 6)
      : orderedSources;

  const events: MatterEvent[] = [
    makeMatterEvent({
      at: m.at,
      by: openedBy,
      deadline: m.deadline,
      delivery: m.delivery,
      evidence: m.evidence,
      goal: m.goal,
      impact: m.impact,
      kind: "opened",
      materialChange: m.materialChange,
      matterId: m.id,
      matterKey: m.matterKey,
      nextLook: m.nextLook,
      origin: "inferred",
      people: m.people,
      policyHash: m.policyHash,
      primary,
      projects: m.projects,
      title: m.title,
    }),
  ];
  const revisedBy = rawByOf(revisedRefs, isOwnerNamed);
  if (revisedRefs.length > 0 && revisedBy) {
    events.push(
      makeMatterEvent({
        areas: m.areas,
        at: m.at,
        by: revisedBy,
        deadline: m.deadline,
        delivery: m.delivery,
        evidence: m.evidence,
        impact: m.impact,
        kind: "revised",
        materialChange: m.materialChange,
        matterId: m.id,
        matterKey: m.matterKey,
        nextLook: m.nextLook,
        nextStep: m.nextStep,
        policyHash: m.policyHash,
        refs: revisedRefs,
        title: m.title,
        unknowns: m.unknowns,
      })
    );
  }
  events.push(...stepEventsOfClosedMatter(m, primary, refAt, isOwnerNamed));
  for (const pin of pinsOfClosedMatter(m, corrections)) {
    events.push(
      makeMatterEvent({
        at: m.at,
        by: "owner",
        kind: "pin",
        matterId: m.id,
        pin,
      })
    );
  }
  events.push(
    makeMatterEvent({
      at: closedAt,
      by: closedBy,
      ending,
      kind: "closed",
      matterId: m.id,
      refs: closedRefs,
    })
  );
  return { closedBy, events, kind: "events" };
}

/**
 * Fix 3A data repair body (#2881, PR 4a; deleted in PR 4b): re-closes the matters closed on 6 Dec 2026 in the legacy
 * versions file that the 6 Dec migration left out of `matter-log.jsonl`, appending each matter's events as one batch.
 */
export function repairFix3aInDir(dir: string) {
  const memory = join(dir, "memory");
  const logFile = join(memory, "matter-log.jsonl");
  const versionsFile = join(memory, "matter-versions.jsonl");
  const byAttribution = { code: 0, owner: 0 };
  const byKind: Record<string, number> = {};
  if (!(existsSync(logFile) && existsSync(versionsFile))) {
    return { appended: 0, byAttribution, byKind, matters: 0, skippedNoRef: 0 };
  }
  const corrFile = join(memory, "corrections.jsonl");
  const d = deletionsNow(corrFile);
  const logEvents = readMatterLog(logFile).filter((e) => !isEventDeleted(e, d));
  const closedInLog = new Set(
    logEvents.filter((e) => e.kind === "closed").map((e) => e.matterId)
  );
  const missing = readMatters(d, undefined, versionsFile).filter(
    (m) =>
      (m.state === "done" || m.state === "dismissed") &&
      m.at.startsWith(FIX_3A_DAY) &&
      !closedInLog.has(m.id)
  );
  if (missing.length === 0) {
    return { appended: 0, byAttribution, byKind, matters: 0, skippedNoRef: 0 };
  }
  const corrections = jsonObjectsOf(corrFile);
  const instants = recordInstantsNow();
  let appended = 0;
  let matters = 0;
  let skippedNoRef = 0;
  for (const m of missing) {
    const plan = buildRecloseEvents(m, corrections);
    if (plan.kind === "skipped_no_ref") {
      skippedNoRef += 1;
      continue;
    }
    const existing = logEvents.filter((e) => e.matterId === m.id);
    const fold = foldMatterEvents(emptyMatterFold(), existing, instants);
    const accepted = plan.events.filter((e) => {
      foldMatterEvents(fold, [e], instants);
      return !fold.refused.includes(e.id);
    });
    if (accepted.at(-1)?.kind !== "closed") {
      continue;
    }
    appendJsonl(logFile, MatterEvent, accepted);
    appended += accepted.length;
    matters += 1;
    byAttribution[plan.closedBy] += 1;
    for (const e of accepted) {
      byKind[e.kind] = (byKind[e.kind] ?? 0) + 1;
    }
  }
  const done = { appended, byAttribution, byKind, matters, skippedNoRef };
  log("run.end", { step: "memory.repair.fix_3a_closes", ...done });
  return done;
}
