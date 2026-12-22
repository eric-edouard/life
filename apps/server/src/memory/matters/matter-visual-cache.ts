import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { VISUALS_STATE_DIR } from "../../core/paths";
import type { MatterNow } from "../../records/matter-event";
import { sourcesOfMatter } from "../../records/matter-event";
import type { VisualBody } from "../../wire/answer-blocks";
import { BLOCKS } from "../../wire/answer-blocks";
import { deletionsNow } from "../corrections/corrections";
import { inputsOf } from "../runs/run";
import type { MatterView } from "./matters";

// Host-local rebuildable cache of Matter visual briefings (`LIFE_STATE_DIR/visuals/matters/<matterId>.json`).
// Never exported (`KEPT_OUT`), never mutates append-only `memory/`, and invalidates immediately on any source deletion or state change.

export const MATTER_VISUALS_DIR = join(VISUALS_STATE_DIR, "matters");
export const MATTER_VISUAL_PROMPT = "matter-visual.v1";

const CachedMatterVisual = z
  .object({
    generatedAt: z.string().min(1),
    inputHash: z.string().min(1),
    schemaVersion: z.literal(1),
    visual: BLOCKS.visual.body.nullable(),
  })
  .strict();

export type MatterVisualView = Pick<
  MatterView,
  | "goal"
  | "id"
  | "name"
  | "nextStep"
  | "openSteps"
  | "people"
  | "project"
  | "status"
  | "steps"
>;

export type MatterVisualStored = Pick<
  MatterNow,
  | "body"
  | "bodySuppressed"
  | "control"
  | "deadline"
  | "lifecycle"
  | "primary"
  | "sources"
  | "steps"
  | "unknowns"
  | "watch"
>;

/** Visible undeleted sources of a stored Matter. */
function visibleSourcesOf(
  stored: MatterVisualStored | undefined,
  gone: ReadonlySet<string>
) {
  if (!stored) {
    return [];
  }
  return sourcesOfMatter(stored)
    .filter((s) => !gone.has(s.ref))
    .slice(-12)
    .map((s) => ({
      at: s.at,
      channel: s.channel ?? null,
      quote: s.quote ?? null,
      ref: s.ref,
    }));
}

/** Visible undeleted steps of a MatterView. */
function visibleStepsOf(view: MatterVisualView, gone: ReadonlySet<string>) {
  return view.steps
    .filter((s) => !gone.has(s.ref))
    .slice(-15)
    .map((s) => ({
      day: s.day,
      ended: s.ended ? { by: s.ended.by, why: s.ended.why ?? null } : null,
      kind: s.kind,
      ref: s.ref,
      text: s.text,
      when: s.when ?? null,
    }));
}

/** Bare refs already present on the visible Matter that may appear in `visual.refs`. */
export function allowedMatterRefsOf(
  stored: MatterVisualStored | undefined,
  view: MatterVisualView,
  gone: ReadonlySet<string> = deletionsNow().refs
): string[] {
  const refs = new Set<string>();
  for (const s of visibleSourcesOf(stored, gone)) {
    refs.add(s.ref);
  }
  for (const s of visibleStepsOf(view, gone)) {
    refs.add(s.ref);
  }
  if (view.project && !gone.has(`project:${view.project}`)) {
    refs.add(`project:${view.project}`);
  }
  return [...refs];
}

/**
 * One canonical visible input for a Matter's visual briefing.
 * Excludes `told` (conversation stays native) and filters hidden/deleted sources so deleted prose can never enter the prompt or survive in cache.
 */
export function matterVisualInputOf(
  stored: MatterVisualStored | undefined,
  view: MatterVisualView,
  gone: ReadonlySet<string> = deletionsNow().refs
) {
  const body = stored?.body && !stored.bodySuppressed ? stored.body : null;
  return {
    body,
    control: stored?.control ?? "life",
    deadline: stored?.deadline ?? null,
    goal: view.goal?.text ?? null,
    id: view.id,
    lifecycle: stored?.lifecycle ?? "open",
    name: view.name,
    nextStep: view.nextStep
      ? {
          context: view.nextStep.context ?? null,
          kind: view.nextStep.kind,
          text: view.nextStep.text,
          waitsOn: view.nextStep.waitsOn ?? null,
        }
      : null,
    sources: visibleSourcesOf(stored, gone),
    status: view.status,
    steps: visibleStepsOf(view, gone),
    unknowns: stored?.unknowns ?? [],
    watch: stored?.watch
      ? {
          expects: stored.watch.expects,
          until: stored.watch.until ?? null,
          who: stored.watch.who ?? null,
        }
      : null,
  };
}

/** Stable fingerprint of prompt + canonical visible Matter state. */
export const matterVisualInputHashOf = (
  stored: MatterVisualStored | undefined,
  view: MatterVisualView,
  gone: ReadonlySet<string> = deletionsNow().refs
) => inputsOf(MATTER_VISUAL_PROMPT, matterVisualInputOf(stored, view, gone));

/** Whether a Matter is eligible for visual generation (open, not suppressed, non-trivial). */
export function isMatterVisualEligible(
  stored: MatterVisualStored | undefined,
  view: MatterVisualView,
  gone: ReadonlySet<string> = deletionsNow().refs
): boolean {
  if (!stored || stored.lifecycle === "closed" || stored.bodySuppressed) {
    return false;
  }
  if (view.status === "done" || view.status === "dormant") {
    return false;
  }
  const visibleSteps = view.steps.filter((s) => !gone.has(s.ref));
  const visibleSources = visibleSourcesOf(stored, gone);
  return (
    Boolean(stored.body?.trim()) ||
    stored.watch !== undefined ||
    (stored.unknowns?.length ?? 0) > 0 ||
    visibleSteps.length >= 2 ||
    visibleSources.length >= 2
  );
}

/** Reads the cached visual entry if present, eligible, and fresh for current visible state + deletions. */
export function readCachedMatterVisualEntry(
  stored: MatterVisualStored | undefined,
  view: MatterVisualView,
  gone: ReadonlySet<string> = deletionsNow().refs,
  dir = MATTER_VISUALS_DIR
): { visual: VisualBody | null } | undefined {
  if (!isMatterVisualEligible(stored, view, gone)) {
    return undefined;
  }
  try {
    const raw = JSON.parse(
      readFileSync(join(dir, `${view.id}.json`), "utf8")
    ) as unknown;
    const parsed = CachedMatterVisual.safeParse(raw);
    if (
      !parsed.success ||
      parsed.data.inputHash !== matterVisualInputHashOf(stored, view, gone)
    ) {
      return undefined;
    }
    const visual = parsed.data.visual;
    if (
      visual?.refs?.some((r) =>
        gone.has(r.startsWith("life:") ? r.slice(5) : r)
      )
    ) {
      return undefined;
    }
    return { visual };
  } catch {
    return undefined;
  }
}

/** Reads the validated cached `VisualBody` for a Matter, or `null` if none/stale/ineligible/suppressed. */
export const readCachedMatterVisual = (
  stored: MatterVisualStored | undefined,
  view: MatterVisualView,
  gone: ReadonlySet<string> = deletionsNow().refs,
  dir = MATTER_VISUALS_DIR
): VisualBody | null =>
  readCachedMatterVisualEntry(stored, view, gone, dir)?.visual ?? null;

/** Atomically writes a cached Matter visual (`visual` or explicit `null` when plain text won). */
export function writeCachedMatterVisual(
  id: string,
  inputHash: string,
  visual: VisualBody | null,
  now: Date,
  dir = MATTER_VISUALS_DIR
): void {
  mkdirSync(dir, { recursive: true });
  const target = join(dir, `${id}.json`);
  const tmp = `${target}.${process.pid}.${now.getTime()}.tmp`;
  const payload = {
    generatedAt: now.toISOString(),
    inputHash,
    schemaVersion: 1 as const,
    visual,
  };
  writeFileSync(tmp, `${JSON.stringify(payload)}\n`, "utf8");
  renameSync(tmp, target);
}
