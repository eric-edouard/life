import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { LIFE_STATE_DIR } from "../../core/paths";
import type { VisualBody } from "../../wire/answer-blocks";
import { BLOCKS } from "../../wire/answer-blocks";
import { inputsOf } from "../runs/run";
import type { SubmittedRequestForOwner } from "./submitted-request-events";

// Host-local rebuildable cache of backfilled `Ask.visual` payloads (`LIFE_STATE_DIR/visuals/asks/<id>.json`).
// Never exported (`KEPT_OUT`), never mutates append-only `memory/requests-for-owner.jsonl`, and leaves `cardVersion` untouched.

/** Rebuildable host-local folder for generated visuals (`KEPT_OUT`, `.claude/rules/derived.md`). */
export const VISUALS_STATE_DIR = join(LIFE_STATE_DIR, "visuals");
/** Per-ask cached visual files (`<id>.json`), keyed by `inputsOf(ASK_VISUAL_PROMPT, input)`. */
export const ASK_VISUALS_DIR = join(VISUALS_STATE_DIR, "asks");
/** Prompt used to backfill visuals for open requests created before `Ask.visual`. */
export const ASK_VISUAL_PROMPT = "ask-visual-backfill.v1";

const CachedAskVisual = z
  .object({
    generatedAt: z.string().min(1),
    inputHash: z.string().min(1),
    schemaVersion: z.literal(1),
    visual: BLOCKS.visual.body.nullable(),
  })
  .strict();

export type AskVisualCandidate = Pick<
  SubmittedRequestForOwner,
  | "draft"
  | "handEditedAt"
  | "id"
  | "matter"
  | "needs"
  | "options"
  | "origin"
  | "question"
  | "subject"
  | "title"
  | "visual"
> & {
  context?: string;
};

/** Pure input fingerprint for an ask's backfilled visual so any change to prompt or ask content invalidates the cache. */
export const askVisualInputOf = (d: AskVisualCandidate) => ({
  context: d.context ?? "",
  draftTo: d.draft?.to ?? null,
  hasDraft: d.draft !== undefined,
  matter: d.matter ?? null,
  needs: d.needs?.map((n) => n.kind) ?? [],
  options: d.options.map((o) => o.label),
  question: d.question,
  subject: d.subject ?? null,
  title: d.title,
});

/** Stable short digest of prompt + ask inputs (`inputsOf`). */
export const askVisualInputHashOf = (d: AskVisualCandidate) =>
  inputsOf(ASK_VISUAL_PROMPT, askVisualInputOf(d));

/** Whether an ask is eligible for host-side visual backfill (never typed, never hand-edited, never already carrying a visual). */
export const isAskVisualBackfillEligible = (d: AskVisualCandidate) =>
  d.origin !== "typed" &&
  d.visual === undefined &&
  d.handEditedAt === undefined &&
  typeof d.context === "string" &&
  d.context.trim().length > 0;

/** Reads the cached backfill entry if present and fresh for `d`'s current `inputHash`; returns `undefined` on miss/stale/invalid. */
export function readCachedAskVisualEntry(
  d: AskVisualCandidate,
  dir = ASK_VISUALS_DIR
): { visual: VisualBody | null } | undefined {
  if (!isAskVisualBackfillEligible(d)) {
    return undefined;
  }
  try {
    const raw = JSON.parse(
      readFileSync(join(dir, `${d.id}.json`), "utf8")
    ) as unknown;
    const parsed = CachedAskVisual.safeParse(raw);
    if (!parsed.success || parsed.data.inputHash !== askVisualInputHashOf(d)) {
      return undefined;
    }
    return { visual: parsed.data.visual };
  } catch {
    return undefined;
  }
}

/** Reads the validated cached `VisualBody` for `d`, or `null` if none/stale/ineligible/null-judged. */
export const readCachedAskVisual = (
  d: AskVisualCandidate,
  dir = ASK_VISUALS_DIR
): VisualBody | null => readCachedAskVisualEntry(d, dir)?.visual ?? null;

/** Atomically writes a cached backfill result (`visual` or explicit `null` when plain text won). */
export function writeCachedAskVisual(
  id: string,
  inputHash: string,
  visual: VisualBody | null,
  now: Date,
  dir = ASK_VISUALS_DIR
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
