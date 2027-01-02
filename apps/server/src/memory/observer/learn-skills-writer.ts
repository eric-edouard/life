import { join } from "node:path";

import { z } from "zod";

import { clock } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { appendJsonl } from "../../core/jsonl";
import { isModelPaused } from "../../models/runtime-auth";
import type { LearnedSkillEvent } from "../../records/learned-skill";
import {
  LearnedSkillEvent as LearnedSkillEventSchema,
  LearnedSkillId,
  learnedSkillIdOf,
  LearnedSkillScope,
  MAX_SKILL_REFS,
  MAX_SKILL_SOURCES,
  mergeNonWeakeningSkillScope,
  normalizeSkillScope,
} from "../../records/learned-skill";
import { deletionsNow, refuseIfDeletedSince } from "../corrections/corrections";
import { hiddenSourcesNow } from "../corrections/hidden-sources";
import { readLearnedSkillsCatalog } from "../reads/learned-skills";
import { sourceChannelOfSkillRef } from "../reads/skill-evidence";
import { begin, readsOf } from "../runs/run";
import { LEARNED_SKILLS, LEARNED_SKILLS_STATE } from "../store/memory-paths";
import type {
  CollectedFeedbackBatch,
  LearnedSkillsCursor,
} from "./learned-skills-feedback";
import { collectLearnedSkillFeedback } from "./learned-skills-feedback";

// Single bounded nightly tool-free learning writer (`memory/learned-skills.jsonl`).
// Only runs on new owner feedback, respects host provider & quota, keeps private provenance, never writes
// owner instructions or permissions, and advances its cursor only after a successful pass.

export const LEARNED_SKILLS_PROMPT = "memory-learned-skills.v2";

const MAX_WRITES_PER_RUN = 10;

const CursorSchema = z
  .object({
    lastFeedbackAt: z.string().optional(),
    lastInputDigest: z.string().optional(),
    lastRunAt: z.string().optional(),
  })
  .strict();

const LearnedItemOutput = z
  .object({
    description: z.string().trim().min(1).max(200),
    reason: z.string().trim().min(1).max(400),
    refs: z.array(z.string().min(1)).min(1).max(20),
    scope: LearnedSkillScope.optional(),
    text: z.string().trim().min(1).max(2000),
  })
  .strict();

const UpdatedItemOutput = LearnedItemOutput.extend({
  id: LearnedSkillId,
}).strict();

const RetiredItemOutput = z
  .object({
    id: LearnedSkillId,
    reason: z.string().trim().min(1).max(400),
    refs: z.array(z.string().min(1)).min(1).max(20),
  })
  .strict();

const ModelReplySchema = z
  .object({
    learn: z.array(LearnedItemOutput).max(MAX_WRITES_PER_RUN).default([]),
    retire: z.array(RetiredItemOutput).max(MAX_WRITES_PER_RUN).default([]),
    update: z.array(UpdatedItemOutput).max(MAX_WRITES_PER_RUN).default([]),
  })
  .strict();

const readCursor = (statePath: string): LearnedSkillsCursor => {
  const raw = readJson<unknown>(statePath);
  const parsed = CursorSchema.safeParse(raw);
  return parsed.success ? parsed.data : {};
};

const normalizedKeyOf = (
  description: string,
  scope?: z.infer<typeof LearnedSkillScope>
) =>
  JSON.stringify([
    description.trim().toLowerCase().replaceAll(/\s+/g, " "),
    scope?.person ?? "",
    scope?.project ?? "",
    scope?.channel ?? "",
    scope?.chat ?? "",
  ]);

/** Whether a skill's evidence fits its stored record: never trimmed to fit, or a deletion could not reach it. */
const isProvenanceStorable = (p: { refs: string[]; sources: string[] }) =>
  p.refs.length <= MAX_SKILL_REFS && p.sources.length <= MAX_SKILL_SOURCES;

const expandProvenanceOf = (
  cited: readonly string[],
  batch: Pick<CollectedFeedbackBatch, "refProvenance" | "refSources">,
  scope?: z.infer<typeof LearnedSkillScope>
): { refs: string[]; sources: string[] } => {
  const refs = new Set<string>();
  const sources = new Set<string>();
  if (scope?.channel !== undefined && scope.channel !== "") {
    sources.add(scope.channel);
  }
  for (const ref of cited) {
    refs.add(ref);
    const prov = batch.refProvenance.get(ref);
    for (const underlying of prov?.refs ?? []) {
      refs.add(underlying);
    }
    for (const source of prov?.sources ?? batch.refSources.get(ref) ?? []) {
      sources.add(source);
    }
  }
  for (const ref of refs) {
    const channel = sourceChannelOfSkillRef(ref);
    if (channel !== undefined) {
      sources.add(channel);
    }
  }
  return { refs: [...refs], sources: [...sources] };
};

export interface LearnSkillsResult {
  calls: number;
  failed: number;
  learned: number;
  retired: number;
  updated: number;
}

/**
 * Runs one bounded, tool-free nightly review over new owner feedback since the last successful cursor.
 * Returns immediately with 0 calls when no new feedback (or reversal candidate) exists or input is unchanged.
 */
export async function learnSkills(opts?: {
  now?: Date;
  since?: string;
}): Promise<LearnSkillsResult> {
  const readAt = clock();
  const now = opts?.now ?? readAt;
  const cursor = readCursor(LEARNED_SKILLS_STATE);
  const deletions = deletionsNow();
  const hiddenSources = hiddenSourcesNow();
  const existing = readLearnedSkillsCatalog({ deletions, hiddenSources });

  const batch = collectLearnedSkillFeedback({
    cursor,
    deletions,
    existing,
    hiddenSources,
    now,
    since: opts?.since,
  });

  const hasActiveSkill = existing.some((s) => s.status === "active");
  const hasNewReversal =
    hasActiveSkill && batch.instructions.some((i) => i.isNew);
  if (batch.feedback.length === 0 && !hasNewReversal) {
    return { calls: 0, failed: 0, learned: 0, retired: 0, updated: 0 };
  }
  if (cursor.lastInputDigest === batch.inputDigest) {
    return { calls: 0, failed: 0, learned: 0, retired: 0, updated: 0 };
  }

  const step = await begin("learned-skills", "main", {
    prompt: LEARNED_SKILLS_PROMPT,
  });
  let learned = 0;
  let updated = 0;
  let retired = 0;
  let failed = 0;
  /** Skills left out since their evidence is too much to store: counted on the run, so it is seen. */
  let tooMuchEvidence = 0;

  try {
    const reply = await step.ask({
      dir: join(step.dir, "call"),
      input: {
        existing: existing.slice(-40).map((s) => ({
          description: s.description,
          id: s.id,
          ownerEdited: s.ownerEdited,
          reason: s.reason,
          refs: s.refs,
          ...(s.scope ? { scope: s.scope } : {}),
          status: s.status,
          text: s.text,
        })),
        feedback: batch.feedback,
        ...(batch.recentDrafts.length > 0
          ? { recentDrafts: batch.recentDrafts }
          : {}),
        instructions: batch.instructions,
        now: now.toISOString(),
      },
      prompt: LEARNED_SKILLS_PROMPT,
      reads: readsOf([{ source: "memory", unit: "learned-skills" }]),
    });

    // Any deletion while the model call was in flight invalidates these inputs: drop result and retry next run.
    refuseIfDeletedSince(readAt);

    const parsed = ModelReplySchema.parse(reply);
    const byId = new Map(existing.slice(-40).map((s) => [s.id, s]));
    const seenKeys = new Set(
      existing
        .filter((s) => s.status !== "retired")
        .map((s) => normalizedKeyOf(s.description, s.scope))
    );
    const at = step.now.toISOString();
    const madeBy = step.madeBy(LEARNED_SKILLS_PROMPT);
    const events: LearnedSkillEvent[] = [];

    // Explicit instructions can retire a suggestion, but cannot seed or rewrite one.
    const feedbackRefs = new Set(batch.feedback.map((f) => f.ref));
    const recentRefs = new Set(batch.recentDrafts.map((f) => f.ref));
    /** The refs an entry cites that it was shown; none unless one of them is new: earlier drafts alone decide nothing again. */
    const citedOf = (refs: readonly string[], fresh: ReadonlySet<string>) => {
      const shown = [...new Set(refs)].filter(
        (r) => fresh.has(r) || recentRefs.has(r)
      );
      return shown.some((r) => fresh.has(r)) ? shown : [];
    };
    for (const item of parsed.learn) {
      if (events.length >= MAX_WRITES_PER_RUN) {
        break;
      }
      const citedRefs = citedOf(item.refs, feedbackRefs);
      if (citedRefs.length === 0) {
        continue;
      }
      const scope = normalizeSkillScope(item.scope);
      const key = normalizedKeyOf(item.description, scope);
      if (seenKeys.has(key)) {
        continue;
      }
      const expanded = expandProvenanceOf(citedRefs, batch, scope);
      // Never trim provenance to make a suggestion fit the stored record.
      if (!isProvenanceStorable(expanded)) {
        tooMuchEvidence += 1;
        continue;
      }
      seenKeys.add(key);
      events.push({
        at,
        description: item.description,
        id: learnedSkillIdOf(`${key}\0${expanded.refs.toSorted().join(",")}`),
        kind: "learned",
        madeBy,
        reason: item.reason,
        refs: expanded.refs,
        schemaVersion: 1,
        ...(scope ? { scope } : {}),
        ...(expanded.sources.length > 0 ? { sources: expanded.sources } : {}),
        text: item.text,
      });
      learned += 1;
    }

    for (const item of parsed.update) {
      if (events.length >= MAX_WRITES_PER_RUN) {
        break;
      }
      const current = byId.get(item.id);
      if (!current || current.status !== "active" || current.ownerEdited) {
        continue;
      }
      const mergedScope = mergeNonWeakeningSkillScope(
        current.scope,
        item.scope
      );
      if (!mergedScope.ok) {
        continue;
      }
      const support = citedOf(item.refs, feedbackRefs);
      if (support.length === 0) {
        continue;
      }
      const expanded = expandProvenanceOf(support, batch, mergedScope.scope);
      const validRefs = [...new Set([...current.refs, ...expanded.refs])];
      const mergedSources = [
        ...new Set([...current.sources, ...expanded.sources]),
      ];
      // Never trim provenance to make a revised suggestion fit the stored record.
      if (!isProvenanceStorable({ refs: validRefs, sources: mergedSources })) {
        tooMuchEvidence += 1;
        continue;
      }
      events.push({
        at,
        description: item.description,
        id: item.id,
        kind: "learned",
        madeBy,
        reason: item.reason,
        refs: validRefs,
        schemaVersion: 1,
        ...(mergedScope.scope ? { scope: mergedScope.scope } : {}),
        ...(mergedSources.length > 0 ? { sources: mergedSources } : {}),
        text: item.text,
      });
      updated += 1;
    }

    for (const item of parsed.retire) {
      if (events.length >= MAX_WRITES_PER_RUN) {
        break;
      }
      const current = byId.get(item.id);
      if (!current || current.status !== "active" || current.ownerEdited) {
        continue;
      }
      const citedRefs = citedOf(item.refs, batch.allowedRefs);
      if (citedRefs.length === 0) {
        continue;
      }
      // The cited refs alone past the limit: a retirement holds back a skill, and they reach the rest at read.
      const expanded = expandProvenanceOf(citedRefs, batch).refs;
      const validRefs =
        expanded.length <= MAX_SKILL_REFS ? expanded : citedRefs;
      events.push({
        at,
        id: item.id,
        kind: "retired",
        madeBy,
        reason: item.reason,
        refs: validRefs,
        schemaVersion: 1,
      });
      retired += 1;
    }

    refuseIfDeletedSince(readAt);

    if (events.length > 0) {
      appendJsonl(LEARNED_SKILLS, LearnedSkillEventSchema, events);
    }

    // Advance cursor only after a successful pass so failures retry on the next night.
    writeJson(LEARNED_SKILLS_STATE, {
      lastFeedbackAt:
        batch.newestFeedbackAt ?? cursor.lastFeedbackAt ?? now.toISOString(),
      lastInputDigest: batch.inputDigest,
      lastRunAt: now.toISOString(),
    } satisfies LearnedSkillsCursor);

    step.end({
      learned,
      retired,
      updated,
      ...(tooMuchEvidence > 0 ? { tooMuchEvidence } : {}),
    });
    return { calls: 1, failed: 0, learned, retired, updated };
  } catch (error) {
    if (isModelPaused(error)) {
      step.end({ offline: true });
      throw error;
    }
    failed = 1;
    step.end({ failed });
    throw error;
  }
}

export { SkillChange, changeLearnedSkill } from "./change-learned-skill";
