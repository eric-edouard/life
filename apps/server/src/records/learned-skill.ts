import { z } from "zod";

import { digest } from "../core/digest";
import { isoDateTime, MadeBy } from "./fields";

// Situational skills learned from recurring owner feedback (`memory/learned-skills.jsonl`): private, append-only,
// separate from explicit owner instructions (`instructions.jsonl`), never granting permissions or authority.

export const LearnedSkillId = z.string().regex(/^lsk_[0-9a-f]{12}$/);
export type LearnedSkillId = z.infer<typeof LearnedSkillId>;

/** Deterministic `lsk_<12 hex>` id from a stable seed string. */
export const learnedSkillIdOf = (seed: string): LearnedSkillId =>
  `lsk_${digest("sha256", seed, 12)}`;

/** Optional recipient, project, channel or chat scope narrowing where a learned skill applies. */
export const LearnedSkillScope = z
  .object({
    channel: z.string().trim().min(1).max(120).optional(),
    chat: z.string().trim().min(1).max(200).optional(),
    person: z.string().trim().min(1).max(200).optional(),
    project: z.string().trim().min(1).max(200).optional(),
  })
  .strict();
export type LearnedSkillScope = z.infer<typeof LearnedSkillScope>;

/** Strips unset fields so `{}` normalizes to `undefined`. */
export function normalizeSkillScope(
  scope?: LearnedSkillScope
): LearnedSkillScope | undefined {
  if (!scope) {
    return undefined;
  }
  const out: LearnedSkillScope = {
    ...(scope.channel !== undefined && scope.channel !== ""
      ? { channel: scope.channel }
      : {}),
    ...(scope.chat !== undefined && scope.chat !== ""
      ? { chat: scope.chat }
      : {}),
    ...(scope.person !== undefined && scope.person !== ""
      ? { person: scope.person }
      : {}),
    ...(scope.project !== undefined && scope.project !== ""
      ? { project: scope.project }
      : {}),
  };
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Keeps every existing scope field intact; allows narrowing, rejects conflicting retargets. */
export function mergeNonWeakeningSkillScope(
  current?: LearnedSkillScope,
  proposed?: LearnedSkillScope
): { ok: true; scope?: LearnedSkillScope } | { ok: false } {
  const base = normalizeSkillScope(current);
  const next = normalizeSkillScope(proposed);
  if (!base) {
    return { ok: true, scope: next };
  }
  if (
    (base.channel !== undefined &&
      next?.channel !== undefined &&
      next.channel !== base.channel) ||
    (base.chat !== undefined &&
      next?.chat !== undefined &&
      next.chat !== base.chat) ||
    (base.person !== undefined &&
      next?.person !== undefined &&
      next.person !== base.person) ||
    (base.project !== undefined &&
      next?.project !== undefined &&
      next.project !== base.project)
  ) {
    return { ok: false };
  }
  return { ok: true, scope: normalizeSkillScope({ ...next, ...base }) };
}

/** How much evidence one skill may rest on: a lesson several cards show keeps every ref, or a deletion could not reach it. */
export const MAX_SKILL_REFS = 200;
export const MAX_SKILL_SOURCES = 40;

const LearnedSkillAddedOrUpdated = z
  .object({
    at: isoDateTime,
    description: z.string().trim().min(1).max(200),
    id: LearnedSkillId,
    kind: z.literal("learned"),
    madeBy: MadeBy,
    reason: z.string().trim().min(1).max(400),
    refs: z.array(z.string().min(1)).min(1).max(MAX_SKILL_REFS),
    schemaVersion: z.literal(1),
    scope: LearnedSkillScope.optional(),
    sources: z.array(z.string().min(1)).max(MAX_SKILL_SOURCES).optional(),
    text: z.string().trim().min(1).max(2000),
  })
  .strict();

const LearnedSkillRetired = z
  .object({
    at: isoDateTime,
    id: LearnedSkillId,
    kind: z.literal("retired"),
    madeBy: MadeBy,
    reason: z.string().trim().min(1).max(400),
    refs: z.array(z.string().min(1)).min(1).max(MAX_SKILL_REFS),
    schemaVersion: z.literal(1),
  })
  .strict();

const LearnedSkillEdited = z
  .object({
    at: isoDateTime,
    description: z.string().trim().min(1).max(200),
    id: LearnedSkillId,
    kind: z.literal("edited"),
    reason: z.string().trim().min(1).max(400).optional(),
    schemaVersion: z.literal(1),
    scope: LearnedSkillScope.optional(),
    text: z.string().trim().min(1).max(2000),
  })
  .strict();

const LearnedSkillDisabled = z
  .object({
    at: isoDateTime,
    id: LearnedSkillId,
    kind: z.literal("disabled"),
    schemaVersion: z.literal(1),
    why: z.string().trim().min(1).max(400).optional(),
  })
  .strict();

const LearnedSkillEnabled = z
  .object({
    at: isoDateTime,
    id: LearnedSkillId,
    kind: z.literal("enabled"),
    schemaVersion: z.literal(1),
  })
  .strict();

const LearnedSkillRemoved = z
  .object({
    at: isoDateTime,
    id: LearnedSkillId,
    kind: z.literal("removed"),
    schemaVersion: z.literal(1),
    why: z.string().trim().min(1).max(400).optional(),
  })
  .strict();

export const LearnedSkillEvent = z.discriminatedUnion("kind", [
  LearnedSkillAddedOrUpdated,
  LearnedSkillRetired,
  LearnedSkillEdited,
  LearnedSkillDisabled,
  LearnedSkillEnabled,
  LearnedSkillRemoved,
]);
export type LearnedSkillEvent = z.infer<typeof LearnedSkillEvent>;
