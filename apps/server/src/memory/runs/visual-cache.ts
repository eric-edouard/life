import { join } from "node:path";

import { z } from "zod";

import { readJson, writeJson } from "../../core/files";
import type { VisualBody } from "../../wire/answer-blocks";
import { BLOCKS } from "../../wire/answer-blocks";

// What every visual Life draws beside its text shares (a request's, a matter's, a person's): the reply's shape, the
// file under `LIFE_STATE_DIR/visuals/`, and which links it may keep. Each kind keeps its own loop, input and rules.

/** A drawing call's reply: the visual, or null when plain text says it better. */
export const VisualReply = z.object({
  visual: BLOCKS.visual.body.nullable(),
});

const CachedVisual = z
  .object({
    generatedAt: z.string().min(1),
    inputHash: z.string().min(1),
    schemaVersion: z.literal(1),
    visual: BLOCKS.visual.body.nullable(),
  })
  .strict();

export const visualFileOf = (dir: string, id: string) =>
  join(dir, `${id}.json`);

/** The visual kept for `id` with the digest of what it was drawn from; undefined when there is none or it is unreadable. */
export const readVisualFile = (dir: string, id: string) =>
  CachedVisual.safeParse(readJson(visualFileOf(dir, id))).data;

/** Keeps a drawing, or the explicit `null` when plain text won, whole. */
export const writeVisualFile = (
  dir: string,
  id: string,
  kept: { inputHash: string; now: Date; visual: VisualBody | null }
) => {
  writeJson(visualFileOf(dir, id), {
    generatedAt: kept.now.toISOString(),
    inputHash: kept.inputHash,
    schemaVersion: 1,
    visual: kept.visual,
  });
};

/** `candidate` with only the refs that are among `allowedBareRefs` and open now (`canOpenRef`, injected by host). */
export async function withOpenRefsOnly(
  candidate: VisualBody,
  allowedBareRefs: readonly string[],
  canOpenRef: (bareRef: string) => Promise<boolean>
): Promise<VisualBody> {
  const allowed = new Set(allowedBareRefs);
  const open: string[] = [];
  for (const raw of candidate.refs ?? []) {
    const bare = raw.startsWith("life:") ? raw.slice(5) : raw;
    if (allowed.has(bare) && (await canOpenRef(bare))) {
      open.push(`life:${bare}`);
    }
  }
  return { ...candidate, refs: open.length > 0 ? open : undefined };
}
