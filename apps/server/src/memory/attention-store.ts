import { clock } from "../core/clock";
import { appendJsonl, readAppended } from "../core/files";
import { type AttentionControl, AttentionMatter } from "../records/attention";
import { subjectOfMatter } from "./attention-filter";
import {
  applyControl,
  markOffered,
  resolveAttentionPeople,
  shouldInterrupt,
} from "./attention-state";
import {
  type Deletions,
  isCut,
  isGone,
  shownKeyOf,
  sourceRefOf,
} from "./deletions";
import { attentionPolicyHash, attentionRulesNow } from "./instructions";
import { ATTENTION_MATTERS, deletionsNow } from "./memory-files";

// Append-only store for unified attention matters (`memory/attention-matters.jsonl`):
// single-line synchronous appends (never holding memory-lock across LLM calls),
// and read-time projection that hides any revision citing a deleted or cut source
// so deleted words never leak through model-authored paraphrases.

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
  if (isGone(m.id, d) || d.hidden.has(shownKeyOf.attention(m.id, m.rev))) {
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
 * A matter whose last revision folds it into another (`foldedInto`) is hidden while that one is deleted or its live
 * revision holds the fold (is as new as it); when a deletion takes the survivor back before its fold, the folded
 * matter reads again as it was. A later revision of its own (the same arrival again) brings it back.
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
  const latestOf = (revs: readonly AttentionMatter[] = []) =>
    revs.findLast((r) => !isAttentionRevisionDeleted(r, d));
  const live: AttentionMatter[] = [];
  for (const [id, revs] of byId) {
    if (isGone(id, d)) {
      continue;
    }
    const fold = revs.at(-1)?.foldedInto ? revs.at(-1) : undefined;
    const into = fold?.foldedInto ?? "";
    const holder = latestOf(byId.get(into));
    if (fold && (isGone(into, d) || (holder && holder.at >= fold.at))) {
      continue;
    }
    const rev = latestOf(revs.filter((r) => !r.foldedInto));
    if (rev) {
      live.push(refOf ? resolveAttentionPeople(rev, refOf) : rev);
    }
  }
  return live;
}

/**
 * Advances `notifiedAt` / `notifiedVersions` / `state: "offered"` for offerable attention matters
 * when Desk is off, so inbox-only users do not re-trigger `shouldInterrupt` indefinitely.
 */
export function markOfferedForInbox(
  now: Date = clock(),
  file = ATTENTION_MATTERS
): number {
  let count = 0;
  const at = now.toISOString();
  for (const m of readAttentionMatters(deletionsNow(), undefined, file)) {
    if (shouldInterrupt(m, now)) {
      appendAttentionMatter(markOffered(m, at), file);
      count += 1;
    }
  }
  return count;
}

const revisionRefsOf = (m: AttentionMatter) => [
  ...new Set([
    ...m.steps.map((s) => s.ref),
    ...m.sources.flatMap((s) => {
      const qualified = sourceRefOf(s.channel, s.sourceRef);
      return qualified && qualified !== s.sourceRef
        ? [s.sourceRef, qualified]
        : [s.sourceRef];
    }),
  ]),
];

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
    steps: revisionRefsOf(m),
  }));
}

/**
 * Attention matter revisions as `DeletionLayers["shown"]` keyed per `(id, rev)` so deleting
 * a unit/observation hides only revisions citing it and falls back cleanly to earlier unaffected revisions.
 */
export const attentionShownLayers = (file = ATTENTION_MATTERS) =>
  readAllRevisions(file).map((m) => ({
    id: shownKeyOf.attention(m.id, m.rev),
    units: [m.id, ...revisionRefsOf(m)],
  }));

/** Looks up one live `AttentionMatter` by `id` (or undefined if absent/deleted). */
export function findAttentionMatter(
  id: string,
  file = ATTENTION_MATTERS
): AttentionMatter | undefined {
  return readAttentionMatters(deletionsNow(), undefined, file).find(
    (m) => m.id === id
  );
}

/**
 * Applies an owner `AttentionControl` (`handled`, `dismiss`, `snooze`, `useful`, `not_useful`, `reject_closure`)
 * to `matterId` if it exists in `file`, persisting one validated revision. Returns the new revision or undefined.
 */
export function recordAttentionControl(
  matterId: string,
  control: AttentionControl,
  opts: { file?: string; now?: Date } = {}
): AttentionMatter | undefined {
  const file = opts.file ?? ATTENTION_MATTERS;
  const current = findAttentionMatter(matterId, file);
  if (!current) {
    return undefined;
  }
  const now = opts.now ?? clock();
  const policyHash = attentionPolicyHash(
    subjectOfMatter(current),
    attentionRulesNow(now)
  );
  const next = applyControl(current, control, {
    at: now.toISOString(),
    policyHash,
  });
  appendAttentionMatter(next, file);
  return next;
}

/**
 * Marks specific `stepRefs` on `matterId` as ended (`done` or `dismissed`) by owner word,
 * closing the whole matter only when no actionable steps remain open. Returns the new revision or undefined.
 */
export function endAttentionSteps(
  matterId: string,
  stepRefs: readonly string[],
  isDropped: boolean,
  opts: { file?: string; now?: Date } = {}
): AttentionMatter | undefined {
  const file = opts.file ?? ATTENTION_MATTERS;
  const current = findAttentionMatter(matterId, file);
  if (!current || stepRefs.length === 0) {
    return undefined;
  }
  const refs = new Set(stepRefs);
  const ending = isDropped ? ("dismissed" as const) : ("done" as const);
  const updatedSteps = current.steps.map((s) =>
    refs.has(s.ref) ? { ...s, ending } : s
  );
  const actionable = new Set([
    "promise",
    "to_do",
    "todo_item",
    "waiting_on_someone",
  ]);
  const hasOpen = updatedSteps.some((s) => actionable.has(s.kind) && !s.ending);
  const now = opts.now ?? clock();
  const at = now.toISOString();
  const policyHash = attentionPolicyHash(
    subjectOfMatter(current),
    attentionRulesNow(now)
  );
  const next: AttentionMatter = hasOpen
    ? {
        ...current,
        at,
        policyHash,
        rev: current.rev + 1,
        steps: updatedSteps,
      }
    : {
        ...current,
        at,
        closedAt: at,
        nextCheck: null,
        policyHash,
        rev: current.rev + 1,
        snoozedUntil: null,
        state: ending,
        steps: updatedSteps,
      };
  appendAttentionMatter(next, file);
  return next;
}

/**
 * Reopens a closed or `probably_done` `AttentionMatter` by owner word: rejects every ref in
 * `closingRefs` (so none of them can re-close the matter) and appends a clean open revision.
 */
export function reopenAttentionMatter(
  matterId: string,
  opts: { file?: string; now?: Date } = {}
): AttentionMatter | undefined {
  const file = opts.file ?? ATTENTION_MATTERS;
  const current = findAttentionMatter(matterId, file);
  if (!current || current.state === "open" || current.state === "offered") {
    return undefined;
  }
  const now = opts.now ?? clock();
  const policyHash = attentionPolicyHash(
    subjectOfMatter(current),
    attentionRulesNow(now)
  );
  const rejected = [
    ...new Set([
      ...(current.rejectedClosures ?? []),
      ...(current.closingRefs ?? []),
    ]),
  ];
  const { closedAt: _c, closingRefs: _k, ...openBase } = current;
  const next: AttentionMatter = {
    ...openBase,
    at: now.toISOString(),
    policyHash,
    ...(rejected.length > 0 ? { rejectedClosures: rejected } : {}),
    rev: current.rev + 1,
    snoozedUntil: null,
    state: "open",
    steps: current.steps.map(({ ending: _e, ...s }) => s),
  };
  appendAttentionMatter(next, file);
  return next;
}
