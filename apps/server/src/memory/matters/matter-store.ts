import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { clock, DAY } from "../../core/clock";
import { appendJsonl, readAppended } from "../../core/files";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import {
  loneStepKeyOf,
  Matter,
  writtenLinesOf,
} from "../../records/matter-version";
import {
  type Deletions,
  type HoldsDeleted,
  isCut,
  isGone,
  isHiddenUntilRedone,
  NO_DELETIONS,
  refKeyOf,
  shownKeyOf,
  sourceRefOf,
} from "../deletions";
import { deletionsNow, MATTER_VERSIONS } from "../memory-files";
import { type CarriedBy, carryLegacyMatter } from "./matter-carry";
import { markOffered, shouldInterrupt } from "./matter-delivery";
import { projectMatterLog } from "./matter-events";
import { matterOfNow } from "./matter-legacy";
import {
  primaryOfMatter,
  resolveMatterPeople,
  sourceVersionsOf,
  withNextLook,
} from "./matter-state";

// Append-only store for unified matters (`memory/matter-versions.jsonl`):
// single-line synchronous appends (never holding memory-lock across LLM calls),
// and read-time projection that hides any version citing a deleted or cut source
// so deleted words never leak through model-authored paraphrases.

/**
 * Single-line synchronous append of one validated `Matter` version, an open one with its next look
 * (`withNextLook`); returns it as stored. Its `rev` is past every stored version of the matter: a writer counts from
 * the live one, which a deletion may have taken back, and a repeated number would fall under that deletion's hidden key.
 * Then carried into the matter log beside it (`carryLegacyMatter`, as written `by`), the matters' store since E1 (#2443):
 * a carry that fails is logged, never the legacy write undone.
 */
export function appendMatter(
  m: Matter,
  file = MATTER_VERSIONS,
  by: CarriedBy = "model"
) {
  const stored = withNextLook({
    ...m,
    rev: readAllMatterVersions(file).reduce(
      (rev, r) => (r.id === m.id ? Math.max(rev, r.rev + 1) : rev),
      m.rev
    ),
  });
  appendJsonl(file, Matter, [stored]);
  try {
    carryLegacyMatter(stored, {
      by,
      file: join(dirname(file), "matter-log.jsonl"),
    });
  } catch (error) {
    log("matter.carry", { ...errorOf(error), matter: m.id, ok: false });
  }
  return stored;
}

/**
 * Appends `next`, a version a model or code worked out from the matter's live version `next.rev - 1` (none for a new
 * matter), only while that is still the live one: a version written meanwhile (his Dismiss, Done, mark or Reopen during
 * a 30-290 s model run) wins, and this stale write is dropped (`matter.stale_write`) for its writer's next pass to
 * work out again from the matter as it now stands. His own controls append directly and always win. Returns it as
 * stored, or undefined when dropped.
 */
export function appendUnlessMoved(
  next: Matter,
  file = MATTER_VERSIONS,
  by: CarriedBy = "model"
): Matter | undefined {
  const live = findMatter(next.id, file)?.rev ?? 0;
  if (live !== next.rev - 1) {
    log("matter.stale_write", { live, matter: next.id, rev: next.rev });
    return;
  }
  return appendMatter(next, file, by);
}

/**
 * One run's versions in order through `appendUnlessMoved`; once one of a matter is stale, every later one of that
 * matter is dropped too (an upsert then a resolve: the resolve would otherwise sit on his control). A later version
 * of a matter whose earlier one was stored renumbered moves by as much. The written ones, as stored (a model's run).
 */
export function appendAllUnlessMoved(
  revs: readonly Matter[],
  file = MATTER_VERSIONS
): Matter[] {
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

const readAllMatterVersions = (file = MATTER_VERSIONS) =>
  readAppended(
    file,
    Matter,
    (last?: Matter[]) => [...(last ?? [])],
    (all, m) => {
      all.push(m);
    }
  );

/** The ref keys a deletion kept version `m` reading on without (`keptMatterVersions`). */
const droppedOf = (m: Matter, d: Deletions): ReadonlySet<string> =>
  d.keptMatterVersions?.get(shownKeyOf.matterVersion(m.id, m.rev)) ?? new Set();

/** A source's refs as a deletion may name them: as written, and channel-qualified. */
const sourceRefsOf = (s: Matter["sources"][number]) => {
  const qualified = sourceRefOf(s.channel, s.sourceRef);
  return qualified ? [s.sourceRef, qualified] : [s.sourceRef];
};

/**
 * Whether version `m` is hidden under `d`: its id deleted; a deletion hid it by key before it was written
 * (`isHiddenUntilRedone`: its own words held the deleted words, or it came before 6 Dec 2026); or it cites a deleted or
 * cut ref (a source, raw or channel-qualified, or a step) no deletion kept it reading on without.
 */
export function isMatterVersionDeleted(m: Matter, d: Deletions): boolean {
  if (
    isGone(m.id, d) ||
    isHiddenUntilRedone(shownKeyOf.matterVersion(m.id, m.rev), m.at, d)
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
export function withoutDroppedOf(m: Matter, d: Deletions): Matter | undefined {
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
 * Current matters projected from `file` (latest unaffected version per `id`):
 * any version citing a deleted/cut source is skipped, falling back to an earlier
 * unaffected version if one exists (and `id` itself is not deleted), else hidden whole.
 * A matter whose last version folds it into another (`foldedInto`) is hidden while that one is deleted or its live
 * version holds the fold (is as new as it); when a deletion takes the survivor back before its fold, the folded
 * matter reads again as it was. A later version of its own (the same arrival again) brings it back.
 * When `refOf` is provided, `people[]` are dynamically folded at read time. Each as stored: what every writer reads.
 */
export const readMatters = (
  d: Deletions = deletionsNow(),
  refOf?: (ref: string) => string,
  file = MATTER_VERSIONS
): Matter[] => projectMatters(d, refOf, file).live;

/**
 * `readMatters` as the gate reads them, never written back: a matter he closed himself (Done, dismiss) or
 * marked `not_useful` that a deletion hid whole leaves ids only (`HiddenClosure`); a new matter on one of its channels
 * with its people within `QUIET_AFTER_HIDDEN_CLOSE_MS` reads `private`, shown, never pushed, unless it is strong, high
 * impact and has a deadline (Nod's quiet-hours exception).
 */
export function readMattersForGate(
  d: Deletions = deletionsNow(),
  refOf?: (ref: string) => string,
  file = MATTER_VERSIONS
): Matter[] {
  const { closures, firstAtOf, live } = projectMatters(d, refOf, file);
  return gatedOf(live, closures, firstAtOf);
}

/** `live` with each echo of a hidden closure (`isEchoOf`) read `private`, unless urgent. Pure. */
const gatedOf = (
  live: readonly Matter[],
  closures: readonly HiddenClosure[],
  firstAtOf: (m: Matter) => string
) =>
  live.map((m) =>
    !isUrgent(m) && closures.some((k) => isEchoOf(m, k, firstAtOf(m)))
      ? { ...m, delivery: "private" as const }
      : m
  );

/** The matter log beside legacy store `file` (as `appendMatter` carries into). */
const logBeside = (file: string) => join(dirname(file), "matter-log.jsonl");

/** `file`'s live versions by id, the marks the log doesn't hold yet (`matterOfNow`); none without it. */
const versionsById = (d: Deletions, file: string) =>
  new Map(
    existsSync(file)
      ? readMatters(d, undefined, file).map((m) => [m.id, m])
      : []
  );

/**
 * The matters as their readers read them (#2443, E2b-1): the matter log beside `file`, folded with `d` applied
 * (`projectMatterLog`), each in its readers' shape (`matterOfNow`, its marks from its legacy version), a merged one
 * gone; `readMatters` over `file` only while no log exists (an install not moved yet). People folded by `refOf`.
 * Writers of `file` read `readMatters`, never this.
 */
// ponytail: folds the whole log per call (its lines parsed once per process), closed matters included, as `read_matters`
// lists them; keep closed matters' last state in the open-matter index if a read ever costs.
export function readMattersNow(
  d: Deletions = deletionsNow(),
  refOf?: (ref: string) => string,
  file = MATTER_VERSIONS
): Matter[] {
  const logFile = logBeside(file);
  if (!existsSync(logFile)) {
    return readMatters(d, refOf, file);
  }
  const versions = versionsById(d, file);
  return projectMatterLog(d, undefined, logFile)
    .matters.filter((m) => !m.mergedInto)
    .map((m) => {
      const read = matterOfNow(m, versions.get(m.id));
      return refOf ? resolveMatterPeople(read, refOf) : read;
    });
}

/**
 * `readMattersNow` as the gate reads them (`readMattersForGate`'s rule over the log): a matter he closed, or marked not
 * useful, that a deletion took whole (its opening deleted, its id not) leaves its hidden closure.
 */
export function readMattersForGateNow(
  d: Deletions = deletionsNow(),
  refOf?: (ref: string) => string,
  file = MATTER_VERSIONS
): Matter[] {
  const logFile = logBeside(file);
  if (!existsSync(logFile)) {
    return readMattersForGate(d, refOf, file);
  }
  const live = readMattersNow(d, refOf, file);
  const shown = new Set(live.map((m) => m.id));
  const marks = versionsById(NO_DELETIONS, file);
  const closures = projectMatterLog(NO_DELETIONS, undefined, logFile)
    .matters.filter(
      (m) =>
        !(shown.has(m.id) || isGone(m.id, d)) &&
        (m.closed?.proof === "owner" ||
          marks.get(m.id)?.feedback === "not_useful")
    )
    .map((m) => {
      const read = matterOfNow(m, marks.get(m.id));
      return hiddenClosureOf(refOf ? resolveMatterPeople(read, refOf) : read);
    });
  const opened = new Map(
    projectMatterLog(d, undefined, logFile).matters.map((m) => [
      m.id,
      m.openedAt,
    ])
  );
  return gatedOf(live, closures, (m) => opened.get(m.id) ?? m.at);
}

function projectMatters(
  d: Deletions,
  refOf: ((ref: string) => string) | undefined,
  file: string
) {
  const byId = new Map<string, Matter[]>();
  for (const m of readAllMatterVersions(file)) {
    const list = byId.get(m.id) ?? [];
    list.push(m);
    byId.set(m.id, list);
  }
  const latestOf = (revs: readonly Matter[] = []) => {
    for (const r of revs.toReversed()) {
      const shown = isMatterVersionDeleted(r, d)
        ? undefined
        : withoutDroppedOf(r, d);
      if (shown) {
        return shown;
      }
    }
  };
  const fold = (m: Matter) => (refOf ? resolveMatterPeople(m, refOf) : m);
  const live: Matter[] = [];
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
  const firstAtOf = (m: Matter) => byId.get(m.id)?.[0]?.at ?? m.at;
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
const isUrgent = (m: Matter) =>
  m.evidence === "strong" && m.impact === "high" && m.deadline !== null;

/**
 * Whether a matter's versions `revs` end closed by him: marked not useful (his alone), or closed and not by Life
 * (`closedBy`): dismissed, or done by his Done (`handled`, `endMatterSteps`). A close made before 5 Dec 2026 carries
 * no `closedBy`: his Done kept the version before's `closingRefs` and `evidence`, Life's close set fresh `closingRefs`
 * from open and `strong` evidence from `ending_unconfirmed` (they quiet only `QUIET_AFTER_HIDDEN_CLOSE_MS` after it). Pure.
 */
function isHisClosure(revs: readonly Matter[]) {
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

const hiddenClosureOf = (m: Matter): HiddenClosure => ({
  channels: new Set(m.sources.flatMap((s) => (s.channel ? [s.channel] : []))),
  closedAt: Date.parse(m.closedAt ?? m.at),
  people: new Set(m.people),
});

/**
 * Whether live matter `m`, first written at `firstAt`, echoes hidden closure `k`: made within the span after the closure,
 * on one of its channels (a matter stores no chat id), with exactly its people (some). Pure.
 */
function isEchoOf(m: Matter, k: HiddenClosure, firstAt: string) {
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
 * Advances `notifiedAt` / `notifiedVersions` / `state: "offered"` for offerable matters
 * when Desk is off, so inbox-only users do not re-trigger `shouldInterrupt` indefinitely. A mark on a matter moved since
 * `matters` was read is dropped (`appendUnlessMoved`).
 */
export function markOfferedForInbox(
  now: Date = clock(),
  file = MATTER_VERSIONS,
  matters = readMattersForGate(deletionsNow(), undefined, file)
): number {
  let count = 0;
  const at = now.toISOString();
  for (const m of matters) {
    if (
      shouldInterrupt(m, now) &&
      appendUnlessMoved(markOffered(m, at), file, "code")
    ) {
      count += 1;
    }
  }
  return count;
}

/** `refs` as a deletion may name them: each as written, and channel-qualified when it is one of `m`'s sources. */
const namedRefsOf = (m: Matter, refs: readonly string[]) => [
  ...refs,
  ...m.sources.filter((s) => refs.includes(s.sourceRef)).flatMap(sourceRefsOf),
];

/** Every ref version `m` cites: its steps, its sources, and the closures it rests on or refused. */
const versionRefsOf = (m: Matter) => [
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
 * The matter versions a deletion reaching `reached` (their `shownKeyOf.matterVersion` keys) keeps, each with the refs it
 * reads on without: every one still shown, unless what it is about goes (its id, its primary source, a lone step's
 * step, a closure it rests on, each as written or channel-qualified) or its own words (written lines, `matterKey`, its
 * wait's text matches) hold the deleted words (`holdsWords`). Those stay hidden whole.
 */
export function keptMatterVersionsOf(
  reached: readonly string[],
  holdsWords: HoldsDeleted,
  isReached: (ref: string) => boolean,
  d: Deletions = deletionsNow(),
  file = MATTER_VERSIONS
) {
  const keys = new Set(reached);
  return readAllMatterVersions(file).flatMap((m) => {
    const key = shownKeyOf.matterVersion(m.id, m.rev);
    if (!keys.has(key) || isMatterVersionDeleted(m, d)) {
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
 * Matters as `DeletionLayers["matters"]` for `planDeletion`:
 * lists each live matter's `steps[].ref` and `sources[].sourceRef` (channel-qualified too)
 * so deleting a message, voice turn, observation, or matter previews every reached matter.
 */
export function matterDeletionLayers(
  d: Deletions = deletionsNow(),
  file = MATTER_VERSIONS
): { id: string; steps: string[] }[] {
  return readMattersNow(d, undefined, file).map((m) => ({
    id: m.id,
    steps: versionRefsOf(m),
  }));
}

/**
 * Matter versions as `DeletionLayers["shown"]` keyed per `(id, rev)` so deleting
 * a unit/observation hides only versions citing it and falls back cleanly to earlier unaffected versions.
 */
export const matterShownLayers = (file = MATTER_VERSIONS) =>
  readAllMatterVersions(file).map((m) => ({
    id: shownKeyOf.matterVersion(m.id, m.rev),
    units: [m.id, ...versionRefsOf(m)],
  }));

/** Looks up one live `Matter` by `id` (or undefined if absent/deleted). */
export function findMatter(
  id: string,
  file = MATTER_VERSIONS
): Matter | undefined {
  return readMatters(deletionsNow(), undefined, file).find((m) => m.id === id);
}

/** The version of matter `id` stored just before its version `rev` (the newest with a lower `rev`), or undefined. */
export const matterVersionBefore = (
  id: string,
  rev: number,
  file = MATTER_VERSIONS
): Matter | undefined =>
  readAllMatterVersions(file).findLast((m) => m.id === id && m.rev < rev);
