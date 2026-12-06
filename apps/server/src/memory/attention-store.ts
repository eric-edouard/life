import { clock, DAY } from "../core/clock";
import { appendJsonl, readAppended } from "../core/files";
import { log } from "../core/log";
import {
  AttentionMatter,
  loneStepKeyOf,
  writtenLinesOf,
} from "../records/attention";
import { markOffered, shouldInterrupt } from "./attention-delivery";
import {
  primaryOfMatter,
  resolveAttentionPeople,
  sourceVersionsOf,
  withNextCheck,
} from "./attention-state";
import {
  type Deletions,
  type HoldsDeleted,
  isCut,
  isGone,
  isHiddenUntilRedone,
  refKeyOf,
  shownKeyOf,
  sourceRefOf,
} from "./deletions";
import { ATTENTION_MATTERS, deletionsNow } from "./memory-files";

// Append-only store for unified attention matters (`memory/attention-matters.jsonl`):
// single-line synchronous appends (never holding memory-lock across LLM calls),
// and read-time projection that hides any version citing a deleted or cut source
// so deleted words never leak through model-authored paraphrases.

/**
 * Single-line synchronous append of one validated `AttentionMatter` version, an open one with its next check
 * (`withNextCheck`); returns it as stored. Its `rev` is past every stored version of the matter: a writer counts from
 * the live one, which a deletion may have taken back, and a repeated number would fall under that deletion's hidden key.
 */
export function appendAttentionMatter(
  m: AttentionMatter,
  file = ATTENTION_MATTERS
) {
  const stored = withNextCheck({
    ...m,
    rev: readAllAttentionVersions(file).reduce(
      (rev, r) => (r.id === m.id ? Math.max(rev, r.rev + 1) : rev),
      m.rev
    ),
  });
  appendJsonl(file, AttentionMatter, [stored]);
  return stored;
}

/**
 * Appends `next`, a version a model or code worked out from the matter's live version `next.rev - 1` (none for a new
 * matter), only while that is still the live one: a version written meanwhile (his Dismiss, Done, mark or Reopen during
 * a 30-290 s model run) wins, and this stale write is dropped (`attention.stale_write`) for its writer's next pass to
 * work out again from the matter as it now stands. His own controls append directly and always win. Returns it as
 * stored, or undefined when dropped.
 */
export function appendUnlessMoved(
  next: AttentionMatter,
  file = ATTENTION_MATTERS
): AttentionMatter | undefined {
  const live = findAttentionMatter(next.id, file)?.rev ?? 0;
  if (live !== next.rev - 1) {
    log("attention.stale_write", { live, matter: next.id, rev: next.rev });
    return;
  }
  return appendAttentionMatter(next, file);
}

/**
 * One run's versions in order through `appendUnlessMoved`; once one of a matter is stale, every later one of that
 * matter is dropped too (an upsert then a resolve: the resolve would otherwise sit on his control). A later version
 * of a matter whose earlier one was stored renumbered moves by as much. The written ones, as stored.
 */
export function appendAllUnlessMoved(
  revs: readonly AttentionMatter[],
  file = ATTENTION_MATTERS
): AttentionMatter[] {
  const stale = new Set<string>();
  const shift = new Map<string, number>();
  return revs.flatMap((next) => {
    const moved = shift.get(next.id) ?? 0;
    const written =
      !stale.has(next.id) &&
      appendUnlessMoved({ ...next, rev: next.rev + moved }, file);
    if (!written) {
      stale.add(next.id);
      return [];
    }
    shift.set(next.id, written.rev - next.rev);
    return [written];
  });
}

const readAllAttentionVersions = (file = ATTENTION_MATTERS) =>
  readAppended(
    file,
    AttentionMatter,
    (last?: AttentionMatter[]) => [...(last ?? [])],
    (all, m) => {
      all.push(m);
    }
  );

/** The ref keys a deletion kept version `m` reading on without (`keptMatterVersions`). */
const droppedOf = (m: AttentionMatter, d: Deletions): ReadonlySet<string> =>
  d.keptMatterVersions?.get(shownKeyOf.attention(m.id, m.rev)) ?? new Set();

/** A source's refs as a deletion may name them: as written, and channel-qualified. */
const sourceRefsOf = (s: AttentionMatter["sources"][number]) => {
  const qualified = sourceRefOf(s.channel, s.sourceRef);
  return qualified ? [s.sourceRef, qualified] : [s.sourceRef];
};

/**
 * Whether version `m` is hidden under `d`: its id deleted; a deletion hid it by key before it was written
 * (`isHiddenUntilRedone`: its own words held the deleted words, or it came before 6 Dec 2026); or it cites a deleted or
 * cut ref (a source, raw or channel-qualified, or a step) no deletion kept it reading on without.
 */
export function isAttentionVersionDeleted(
  m: AttentionMatter,
  d: Deletions
): boolean {
  if (
    isGone(m.id, d) ||
    isHiddenUntilRedone(shownKeyOf.attention(m.id, m.rev), m.at, d)
  ) {
    return true;
  }
  const dropped = droppedOf(m, d);
  const isHidden = (ref: string) =>
    (isGone(ref, d) || isCut(ref, d)) && !dropped.has(refKeyOf(ref));
  return (
    m.sources.some((s) => sourceRefsOf(s).some(isHidden)) ||
    m.steps.some((step) => isHidden(step.ref))
  );
}

/**
 * Version `m` as it reads after the deletions that kept it (never one whose closure goes): without the sources, steps
 * and rejected closures they drop, raised by its first source left, still notified only if it was of every source it held; none
 * when no source is left. Pure.
 */
export function withoutDroppedOf(
  m: AttentionMatter,
  d: Deletions
): AttentionMatter | undefined {
  const dropped = droppedOf(m, d);
  if (dropped.size === 0) {
    return m;
  }
  const isKept = (ref: string) => !dropped.has(refKeyOf(ref));
  const sources = m.sources.filter((s) => sourceRefsOf(s).every(isKept));
  const [first] = sources;
  if (!first) {
    return;
  }
  const { primarySource, rejectedClosures } = m;
  return {
    ...m,
    notifiedVersions:
      m.notifiedVersions === sourceVersionsOf(m.sources)
        ? sourceVersionsOf(sources)
        : m.notifiedVersions,
    primarySource:
      primarySource && isKept(primarySource) ? primarySource : first.sourceRef,
    ...(rejectedClosures && {
      rejectedClosures: rejectedClosures.filter((r) =>
        namedRefsOf(m, [r]).every(isKept)
      ),
    }),
    sources,
    steps: m.steps.filter((step) => isKept(step.ref)),
  };
}

/**
 * Current attention matters projected from `file` (latest unaffected version per `id`):
 * any version citing a deleted/cut source is skipped, falling back to an earlier
 * unaffected version if one exists (and `id` itself is not deleted), else hidden whole.
 * A matter whose last version folds it into another (`foldedInto`) is hidden while that one is deleted or its live
 * version holds the fold (is as new as it); when a deletion takes the survivor back before its fold, the folded
 * matter reads again as it was. A later version of its own (the same arrival again) brings it back.
 * When `refOf` is provided, `people[]` are dynamically folded at read time. Each as stored: what every writer reads.
 */
export const readAttentionMatters = (
  d: Deletions = deletionsNow(),
  refOf?: (ref: string) => string,
  file = ATTENTION_MATTERS
): AttentionMatter[] => projectAttentionMatters(d, refOf, file).live;

/**
 * `readAttentionMatters` as the gate reads them, never written back: a matter he closed himself (Done, dismiss) or
 * marked `not_useful` that a deletion hid whole leaves ids only (`HiddenClosure`); a new matter on one of its channels
 * with its people within `QUIET_AFTER_HIDDEN_CLOSE_MS` reads `private`, shown, never pushed, unless it is strong, high
 * impact and has a deadline (Nod's quiet-hours exception).
 */
export function readAttentionMattersForGate(
  d: Deletions = deletionsNow(),
  refOf?: (ref: string) => string,
  file = ATTENTION_MATTERS
): AttentionMatter[] {
  const { closures, firstAtOf, live } = projectAttentionMatters(d, refOf, file);
  return live.map((m) =>
    !isUrgent(m) && closures.some((k) => isEchoOf(m, k, firstAtOf(m)))
      ? { ...m, delivery: "private" }
      : m
  );
}

function projectAttentionMatters(
  d: Deletions,
  refOf: ((ref: string) => string) | undefined,
  file: string
) {
  const byId = new Map<string, AttentionMatter[]>();
  for (const m of readAllAttentionVersions(file)) {
    const list = byId.get(m.id) ?? [];
    list.push(m);
    byId.set(m.id, list);
  }
  const latestOf = (revs: readonly AttentionMatter[] = []) => {
    for (const r of revs.toReversed()) {
      const shown = isAttentionVersionDeleted(r, d)
        ? undefined
        : withoutDroppedOf(r, d);
      if (shown) {
        return shown;
      }
    }
  };
  const fold = (m: AttentionMatter) =>
    refOf ? resolveAttentionPeople(m, refOf) : m;
  const live: AttentionMatter[] = [];
  const closures: HiddenClosure[] = [];
  for (const [id, revs] of byId) {
    if (isGone(id, d)) {
      continue;
    }
    const folded = revs.at(-1)?.foldedInto ? revs.at(-1) : undefined;
    const into = folded?.foldedInto ?? "";
    const holder = latestOf(byId.get(into));
    if (folded && (isGone(into, d) || (holder && holder.at >= folded.at))) {
      continue;
    }
    const unfolded = revs.filter((r) => !r.foldedInto);
    const rev = latestOf(unfolded);
    const last = unfolded.at(-1);
    if (rev) {
      live.push(fold(rev));
    } else if (last && isHisClosure(unfolded)) {
      closures.push(hiddenClosureOf(fold(last)));
    }
  }
  const firstAtOf = (m: AttentionMatter) => byId.get(m.id)?.[0]?.at ?? m.at;
  return { closures, firstAtOf, live };
}

/** How long a closed matter hidden whole by a deletion keeps a new one on its channels with its people quiet. */
const QUIET_AFTER_HIDDEN_CLOSE_MS = 30 * DAY;

/** The ids a matter he closed or marked not useful, hidden whole by a deletion, leaves (never `matterKey`, title or quotes: the model wrote them from the deleted words). */
interface HiddenClosure {
  channels: Set<string>;
  closedAt: number;
  people: Set<string>;
}

/** Strong, high impact, with a deadline: pushed even after a hidden closure, as Nod pushes it in quiet hours. */
const isUrgent = (m: AttentionMatter) =>
  m.evidence === "strong" && m.impact === "high" && m.deadline !== null;

/**
 * Whether a matter's versions `revs` end closed by him: marked not useful (his alone), or closed and not by Life
 * (`closedBy`): dismissed, or done by his Done (`handled`, `endAttentionSteps`). A close made before 5 Dec 2026 carries
 * no `closedBy`: his Done kept the version before's `closingRefs` and `evidence`, Life's close set fresh `closingRefs`
 * from open and `strong` evidence from `ending_unconfirmed` (they quiet only `QUIET_AFTER_HIDDEN_CLOSE_MS` after it). Pure.
 */
function isHisClosure(revs: readonly AttentionMatter[]) {
  const last = revs.at(-1);
  if (last?.feedback === "not_useful") {
    return true;
  }
  if (last?.closedBy === "life") {
    return false;
  }
  if (last?.state === "dismissed") {
    return true;
  }
  if (last?.state !== "done") {
    return false;
  }
  // The version that closed it: the first of its last run of `done` ones.
  const i = revs.findLastIndex((r) => r.state !== "done") + 1;
  const [before, closing] = [revs[i - 1], revs[i]];
  return Boolean(
    before &&
      closing &&
      before.evidence === closing.evidence &&
      String(before.closingRefs ?? []) === String(closing.closingRefs ?? [])
  );
}

const hiddenClosureOf = (m: AttentionMatter): HiddenClosure => ({
  channels: new Set(m.sources.flatMap((s) => (s.channel ? [s.channel] : []))),
  closedAt: Date.parse(m.closedAt ?? m.at),
  people: new Set(m.people),
});

/**
 * Whether live matter `m`, first written at `firstAt`, echoes hidden closure `k`: made within the span after the closure,
 * on one of its channels (a matter stores no chat id), with exactly its people (some). Pure.
 */
function isEchoOf(m: AttentionMatter, k: HiddenClosure, firstAt: string) {
  const madeMs = Date.parse(firstAt);
  return (
    madeMs > k.closedAt &&
    madeMs <= k.closedAt + QUIET_AFTER_HIDDEN_CLOSE_MS &&
    k.people.size > 0 &&
    new Set(m.people).size === k.people.size &&
    m.people.every((p) => k.people.has(p)) &&
    m.sources.some((s) => s.channel && k.channels.has(s.channel))
  );
}

/**
 * Advances `notifiedAt` / `notifiedVersions` / `state: "offered"` for offerable attention matters
 * when Desk is off, so inbox-only users do not re-trigger `shouldInterrupt` indefinitely. A mark on a matter moved since
 * `matters` was read is dropped (`appendUnlessMoved`).
 */
export function markOfferedForInbox(
  now: Date = clock(),
  file = ATTENTION_MATTERS,
  matters = readAttentionMattersForGate(deletionsNow(), undefined, file)
): number {
  let count = 0;
  const at = now.toISOString();
  for (const m of matters) {
    if (
      shouldInterrupt(m, now) &&
      appendUnlessMoved(markOffered(m, at), file)
    ) {
      count += 1;
    }
  }
  return count;
}

/** `refs` as a deletion may name them: each as written, and channel-qualified when it is one of `m`'s sources. */
const namedRefsOf = (m: AttentionMatter, refs: readonly string[]) => [
  ...refs,
  ...m.sources.filter((s) => refs.includes(s.sourceRef)).flatMap(sourceRefsOf),
];

/** Every ref version `m` cites: its steps, its sources, and the closures it rests on or refused. */
const versionRefsOf = (m: AttentionMatter) => [
  ...new Set([
    ...m.steps.map((s) => s.ref),
    ...m.sources.flatMap(sourceRefsOf),
    ...namedRefsOf(m, [
      ...(m.closingRefs ?? []),
      ...(m.rejectedClosures ?? []),
    ]),
  ]),
];

/**
 * The matter versions a deletion reaching `reached` (their `shownKeyOf.attention` keys) keeps, each with the refs it
 * reads on without: every one still shown, unless what it is about goes (its id, its primary source, a lone step's
 * step, a closure it rests on, each as written or channel-qualified) or its own words (written lines, `matterKey`, its
 * wait's text matches) hold the deleted words (`holdsWords`). Those stay hidden whole.
 */
export function keptMatterVersionsOf(
  reached: readonly string[],
  holdsWords: HoldsDeleted,
  isReached: (ref: string) => boolean,
  d: Deletions = deletionsNow(),
  file = ATTENTION_MATTERS
) {
  const keys = new Set(reached);
  return readAllAttentionVersions(file).flatMap((m) => {
    const key = shownKeyOf.attention(m.id, m.rev);
    if (!keys.has(key) || isAttentionVersionDeleted(m, d)) {
      return [];
    }
    const primary = primaryOfMatter(m);
    const about = [
      m.id,
      // A closure on a source that goes: the version before it reads instead.
      ...namedRefsOf(m, [
        ...(primary ? [primary] : []),
        ...(m.closingRefs ?? []),
      ]),
      ...m.steps
        .filter((s) => m.matterKey === loneStepKeyOf(s.ref))
        .map((s) => s.ref),
    ];
    if (
      about.some(isReached) ||
      holdsWords(
        [
          ...writtenLinesOf(m),
          m.matterKey,
          ...(m.wait?.events.flatMap((e) => e.text_matches ?? []) ?? []),
        ],
        []
      )
    ) {
      return [];
    }
    const dropped = [...new Set(versionRefsOf(m).filter(isReached))];
    return dropped.length > 0 ? [{ dropped, key }] : [];
  });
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
    steps: versionRefsOf(m),
  }));
}

/**
 * Attention matter versions as `DeletionLayers["shown"]` keyed per `(id, rev)` so deleting
 * a unit/observation hides only versions citing it and falls back cleanly to earlier unaffected versions.
 */
export const attentionShownLayers = (file = ATTENTION_MATTERS) =>
  readAllAttentionVersions(file).map((m) => ({
    id: shownKeyOf.attention(m.id, m.rev),
    units: [m.id, ...versionRefsOf(m)],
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
