import { join } from "node:path";
import { appendJsonl, readAppended } from "../core/files";
import { AttentionMatter } from "../records/attention";
import { resolveAttentionPeople } from "./attention-state";
import { type Deletions, isCut, isGone, sourceRefOf } from "./deletions";
import { deletionsNow, MEMORY } from "./memory-files";

// Append-only store for unified attention matters (`memory/attention-matters.jsonl`):
// single-line synchronous appends (never holding memory-lock across LLM calls),
// and read-time projection that hides any revision citing a deleted or cut source
// so deleted words never leak through model-authored paraphrases.

export const ATTENTION_MATTERS = join(MEMORY, "attention-matters.jsonl");

/** Single-line synchronous append of one validated `AttentionMatter` revision. */
export function appendAttentionMatter(
  m: AttentionMatter,
  file = ATTENTION_MATTERS
) {
  appendJsonl(file, AttentionMatter, [m]);
}

const readAllRevisions = (file = ATTENTION_MATTERS) =>
  readAppended(
    file,
    AttentionMatter,
    (last?: AttentionMatter[]) => [...(last ?? [])],
    (all, m) => {
      all.push(m);
    }
  );

/**
 * Whether revision `m` cites any deleted or cut ref under `d`:
 * checks the matter's own id, every `sources[].sourceRef` (raw and channel-qualified),
 * and every `steps[].ref`.
 */
export function isAttentionRevisionDeleted(
  m: AttentionMatter,
  d: Deletions
): boolean {
  if (isGone(m.id, d)) {
    return true;
  }
  for (const s of m.sources) {
    if (isGone(s.sourceRef, d) || isCut(s.sourceRef, d)) {
      return true;
    }
    const qualified = sourceRefOf(s.channel, s.sourceRef);
    if (qualified && (isGone(qualified, d) || isCut(qualified, d))) {
      return true;
    }
  }
  return m.steps.some((step) => isGone(step.ref, d) || isCut(step.ref, d));
}

/**
 * Current attention matters projected from `file` (latest unaffected revision per `id`):
 * any revision citing a deleted/cut source is skipped, falling back to an earlier
 * unaffected revision if one exists (and `id` itself is not deleted), else hidden whole.
 * When `refOf` is provided, `people[]` are dynamically folded at read time.
 */
export function readAttentionMatters(
  d: Deletions = deletionsNow(),
  refOf?: (ref: string) => string,
  file = ATTENTION_MATTERS
): AttentionMatter[] {
  const byId = new Map<string, AttentionMatter[]>();
  for (const m of readAllRevisions(file)) {
    const list = byId.get(m.id) ?? [];
    list.push(m);
    byId.set(m.id, list);
  }
  const live: AttentionMatter[] = [];
  for (const [id, revs] of byId) {
    if (isGone(id, d)) {
      continue;
    }
    for (let i = revs.length - 1; i >= 0; i -= 1) {
      const rev = revs[i];
      if (rev && !isAttentionRevisionDeleted(rev, d)) {
        live.push(refOf ? resolveAttentionPeople(rev, refOf) : rev);
        break;
      }
    }
  }
  return live;
}

/**
 * Attention matters as `DeletionLayers["matters"]` for `planDeletion`:
 * lists each live matter's `steps[].ref` and `sources[].sourceRef` (channel-qualified too)
 * so deleting a message, voice turn, observation, or matter previews every reached attention matter.
 */
export function attentionDeletionLayers(
  d: Deletions = deletionsNow(),
  file = ATTENTION_MATTERS
): { id: string; steps: string[] }[] {
  return readAttentionMatters(d, undefined, file).map((m) => ({
    id: m.id,
    steps: [
      ...new Set([
        ...m.steps.map((s) => s.ref),
        ...m.sources.flatMap((s) => {
          const qualified = sourceRefOf(s.channel, s.sourceRef);
          return qualified && qualified !== s.sourceRef
            ? [s.sourceRef, qualified]
            : [s.sourceRef];
        }),
      ]),
    ],
  }));
}
