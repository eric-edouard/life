import { clock, DAY } from "../../core/clock";
import { readAppended } from "../../core/files";
import { log } from "../../core/log";
import { readPreferences } from "../../core/settings";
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
import { matterOverridesNow } from "../instructions";
import { deletionsNow, MATTER_LOG, MATTER_VERSIONS } from "../memory-files";
import { appendMatterAsEvents, type CarriedBy } from "./matter-carry";
import { markOffered, shouldInterrupt } from "./matter-delivery";
import { projectMatterLog } from "./matter-events";
import { matterOfNow } from "./matter-legacy";
import {
  primaryOfMatter,
  resolveMatterPeople,
  sourceVersionsOf,
  withNextLook,
} from "./matter-state";

// The matters' one writer and reads over the matter log (`memory/matter-log.jsonl`, #2443, E2b-2): Life's writers
// work a matter out whole (`Matter`) and append it as the narrow events that bring the log's matter to it
// (`appendMatter`), never from a matter that moved since they read it; every reader folds the log (`readMattersNow`).
// `matter-versions.jsonl` is read-only history: read whole only by the migration (`readMatters`), and by a deletion's
// preview of the versions it reaches (`keptMatterVersionsOf`, `matterShownLayers`), so a not yet moved install's
// migration reads it as he left it. Its versions' deletion hiding is kept for that read.

/**
 * Appends `next`, a matter Life (a model or code, `by`) worked out from the log's matter at revision `next.rev - 1`
 * (none for a new matter), as narrow events (`appendMatterAsEvents`): only while that is still its revision, so a
 * change written meanwhile (his Dismiss, Done, mark or Reopen during a 30-290 s model run) wins, and this stale write
 * is dropped (`matter.stale_write`) for its writer's next pass to work out again from the matter as it now stands. A
 * new matter enters only past the admission bar. Returns the matter as it now stands, or undefined when dropped or
 * not admitted.
 */
export function appendMatter(
  next: Matter,
  file = MATTER_LOG,
  by: CarriedBy = "model"
): Matter | undefined {
  const live = findMatter(next.id, file)?.rev ?? 0;
  if (live !== next.rev - 1) {
    log("matter.stale_write", { live, matter: next.id, rev: next.rev });
    return;
  }
  const { outcome } = appendMatterAsEvents(withNextLook(next), { by, file });
  if (outcome !== "written" && outcome !== "unchanged") {
    log("matter.carry", { matter: next.id, ok: false, outcome });
    return;
  }
  return findMatter(next.id, file);
}

/**
 * One run's matters in order through `appendMatter`; once one of a matter is stale, every later one of that matter is
 * dropped too (an upsert then a resolve: the resolve would otherwise sit on his control). A later one of a matter
 * whose earlier one was written counts from where that one left it. The written ones as they now stand, and the ids
 * dropped as stale (`stale`; a new matter short of the admission bar is neither).
 */
export function appendMatters(
  revs: readonly Matter[],
  file = MATTER_LOG
): { stale: ReadonlySet<string>; written: Matter[] } {
  const stale = new Set<string>();
  const shift = new Map<string, number>();
  const written = revs.flatMap((next) => {
    if (stale.has(next.id)) {
      return [];
    }
    const rev = next.rev + (shift.get(next.id) ?? 0);
    if ((findMatter(next.id, file)?.rev ?? 0) !== rev - 1) {
      stale.add(next.id);
    }
    const done = !stale.has(next.id) && appendMatter({ ...next, rev }, file);
    if (!done) {
      return [];
    }
    shift.set(next.id, done.rev - next.rev);
    return [done];
  });
  return { stale, written };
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
 * The read-only history's matters (`matter-versions.jsonl`; latest unaffected version per `id`), for the migration
 * alone: any version citing a deleted/cut source is skipped, falling back to an earlier unaffected version if one
 * exists (and `id` itself is not deleted), else hidden whole. A matter whose last version folds it into another
 * (`foldedInto`) is hidden while that one is deleted or its live version holds the fold (is as new as it); when a
 * deletion takes the survivor back before its fold, the folded matter reads again as it was. When `refOf` is provided,
 * `people[]` are dynamically folded at read time.
 */
export function readMatters(
  d: Deletions = deletionsNow(),
  refOf?: (ref: string) => string,
  file = MATTER_VERSIONS
): Matter[] {
  const byId = Map.groupBy(readAllMatterVersions(file), (m) => m.id);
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
  const live: Matter[] = [];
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
    const rev = latestOf(revs.filter((r) => !r.foldedInto));
    if (rev) {
      live.push(refOf ? resolveMatterPeople(rev, refOf) : rev);
    }
  }
  return live;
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

/**
 * The matters as their readers and Life's writers read them (#2443): the matter log at `file`, folded with `d` applied
 * (`projectMatterLog`), each in the shape they read (`matterOfNow`), a merged one gone. People folded by `refOf`.
 */
// ponytail: folds the whole log per call (its lines parsed once per process), closed matters included, as `read_matters`
// lists them; keep closed matters' last state in the open-matter index if a read ever costs.
export function readMattersNow(
  d: Deletions = deletionsNow(),
  refOf?: (ref: string) => string,
  file = MATTER_LOG
): Matter[] {
  return projectMatterLog(d, undefined, file)
    .matters.filter((m) => !m.mergedInto)
    .map((m) => {
      const read = matterOfNow(m);
      return refOf ? resolveMatterPeople(read, refOf) : read;
    });
}

/**
 * `readMattersNow` as the gate reads them (the push, the inbox mark, decisions, matter reads), never written back: a
 * matter he closed himself (Done, dismiss) or marked `not_useful` that a deletion took whole (its opening deleted, its
 * id not) leaves ids only (`HiddenClosure`); a new matter on one of its channels with its people within
 * `QUIET_AFTER_HIDDEN_CLOSE_MS` reads `private`, shown, never pushed, unless it is strong, high impact and has a
 * deadline (Nod's quiet-hours exception).
 */
export function readMattersForGateNow(
  d: Deletions = deletionsNow(),
  refOf?: (ref: string) => string,
  file = MATTER_LOG
): Matter[] {
  const live = readMattersNow(d, refOf, file);
  const shown = new Set(live.map((m) => m.id));
  const closures = projectMatterLog(NO_DELETIONS, undefined, file)
    .matters.filter(
      (m) =>
        !(shown.has(m.id) || isGone(m.id, d)) &&
        (m.closed?.proof === "owner" || m.feedback === "not_useful")
    )
    .map((m) => {
      const read = matterOfNow(m);
      return hiddenClosureOf(refOf ? resolveMatterPeople(read, refOf) : read);
    });
  const opened = new Map(
    projectMatterLog(d, undefined, file).matters.map((m) => [m.id, m.openedAt])
  );
  return gatedOf(live, closures, (m) => opened.get(m.id) ?? m.at);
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
 * Marks offerable matters shown (`markOffered`: `notified`) when Desk is off, so inbox-only users do not re-trigger
 * `shouldInterrupt` indefinitely. A mark on a matter moved since `matters` was read is dropped (`appendMatter`).
 */
export function markOfferedForInbox(
  now: Date = clock(),
  file = MATTER_LOG,
  matters = readMattersForGateNow(deletionsNow(), undefined, file)
): number {
  const at = now.toISOString();
  const { minInterruptImpact } = readPreferences();
  const overrides = matterOverridesNow(now);
  return matters.filter(
    (m) =>
      shouldInterrupt(m, now, minInterruptImpact, overrides) &&
      appendMatter(markOffered(m, at), file, "code")
  ).length;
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
  file = MATTER_LOG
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

/** Looks up one matter of the log by `id`, open or closed (undefined if absent, deleted or merged). */
export function findMatter(id: string, file = MATTER_LOG): Matter | undefined {
  return readMattersNow(deletionsNow(), undefined, file).find(
    (m) => m.id === id
  );
}
