import { clock, DAY, iso } from "../../core/clock";
import type { Engine } from "../../core/engine";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { readPreferences } from "../../core/settings";
import { rethrowModelPause } from "../../models/runtime-auth";
import type { MatterFollowedFor, MatterNow } from "../../records/matter-event";
import {
  isOneOfTheFour,
  isProtectedMatter,
  sourcesOfMatter,
} from "../../records/matter-event";
import { deletionsNow, refuseIfDeletedSince } from "../corrections/corrections";
import {
  instructionsNow,
  matterOverridesNow,
  policyHashOf,
} from "../matters/instructions";
import type { MatterBatchItem } from "../matters/matter-candidates";
import type { AskPreferences, GateMatter } from "../matters/matter-delivery";
import { askLookOf, readGateMatters } from "../matters/matter-delivery";
import {
  isActionableStepKind,
  isClosingMatter,
  isEligibleForMatterReview,
  isOpenMatter,
} from "../matters/matter-events";
import {
  readMatterById,
  readSweepMatters,
  resolveMatterPeople,
} from "../matters/matter-index-reads";
import { datedLookAtOf, judgingLookAtOf } from "../matters/matter-look";
import { isActiveWithinQuietDays } from "../matters/matter-steps";
import { isPolicyStale } from "../matters/matter-subject";
import type {
  AppendedMatterEvents,
  MatterEventDraft,
} from "../matters/matter-writer";
import { appendMatterEvents } from "../matters/matter-writer";
import { readPeople } from "../people/read-people";
import { MATTER_LOG } from "../store/memory-paths";
import { localDate } from "../time/zone-store";
import type { ObserveResult, ObserverAsk } from "./matter-observer";
import { observeMatter } from "./matter-observer";
import type { ObserverReaders } from "./matter-observer-readers";
import { defaultObserverReaders } from "./matter-observer-readers";

// Nightly / periodic matter sweep directly on `MatterNow` + `appendMatterEvents`.
// Selects open then closing matters due (`dueAtOf`), policy-stale or not judged yet, plus 7-day `QUIET_DAYS`
// auto-close for step-less open matters (owner ruling 10 Dec 2026).

export const MIN_SWEEP_MATTERS = 25;
export const SWEEP_NIGHTS = 7;
const RETRY_AFTER = DAY;
/** When a matter whose drop was refused (`protected`), or whose answer was unusable twice, is looked at again: neither changes overnight. */
const REFUSED_REST = SWEEP_NIGHTS * DAY;

/** When an active matter is next due: its stored dates (`datedLookAtOf`) or `askLookOf`. */
export const dueAtOf = (m: GateMatter, prefs?: AskPreferences) =>
  Math.min(datedLookAtOf(m), askLookOf(m, prefs) ?? Number.POSITIVE_INFINITY);

/** Due active matters: owed tonight first, then due by date before policy-stale, not judged yet or kept as `none`, open before closing, oldest first; the dynamic cap drains within `SWEEP_NIGHTS`. */
export function dueMatters(
  matters: readonly GateMatter[],
  opts: {
    cap?: number;
    now: Date;
    policyHashFor: (m: MatterNow) => string;
    prefs?: AskPreferences;
  }
): GateMatter[] {
  const nowMs = opts.now.getTime();
  const owedBefore = nowMs - (SWEEP_NIGHTS - 1) * DAY;
  const due: {
    atMs: number;
    isNextLook: boolean;
    isOwedTonight: boolean;
    m: GateMatter;
  }[] = [];
  for (const m of matters) {
    if (!isEligibleForMatterReview(m)) {
      continue;
    }
    const dueAt = dueAtOf(m, opts.prefs);
    const isNextLook = dueAt <= nowMs;
    if (
      isNextLook ||
      judgingLookAtOf(m) <= nowMs ||
      isPolicyStale(m, opts.now, opts.policyHashFor)
    ) {
      due.push({
        atMs: isNextLook ? dueAt : Date.parse(m.lastEventAt),
        isNextLook,
        isOwedTonight:
          (askLookOf(m, opts.prefs) ?? Number.POSITIVE_INFINITY) <= nowMs ||
          dueAt <= owedBefore,
        m,
      });
    }
  }
  const cap =
    opts.cap ??
    Math.max(
      MIN_SWEEP_MATTERS,
      Math.ceil(due.length / SWEEP_NIGHTS),
      due.filter((x) => x.isOwedTonight).length
    );
  return due
    .toSorted(
      (a, b) =>
        Number(b.isOwedTonight) - Number(a.isOwedTonight) ||
        Number(b.isNextLook) - Number(a.isNextLook) ||
        Number(isClosingMatter(a.m)) - Number(isClosingMatter(b.m)) ||
        a.atMs - b.atMs ||
        a.m.id.localeCompare(b.m.id)
    )
    .slice(0, cap)
    .map((x) => x.m);
}

/** Close stepless open matters quiet past their newest source/event and deadline for `QUIET_DAYS`, excluding watches, matters still snoozed, owner-held matters and protected ones (`isProtectedMatter`: silence proves nothing there). */
export function quietSteplessClosuresOf(
  matters: readonly MatterNow[],
  now: Date
): MatterEventDraft[] {
  const at = now.toISOString();
  const today = localDate(at);
  const out: MatterEventDraft[] = [];
  for (const m of matters) {
    if (
      !isOpenMatter(m) ||
      m.watch ||
      (typeof m.snoozedUntil === "string" &&
        m.snoozedUntil !== "" &&
        Date.parse(m.snoozedUntil) > now.getTime()) ||
      m.control === "owner" ||
      isProtectedMatter(m)
    ) {
      continue;
    }
    if (m.steps.some((s) => !s.ending && isActionableStepKind(s.kind))) {
      continue;
    }
    const sources = sourcesOfMatter(m);
    if (
      !isActiveWithinQuietDays(
        [m.lastEventAt, ...sources.map((s) => s.at), m.deadline],
        today
      )
    ) {
      out.push({
        at,
        by: "code",
        ending: "done",
        kind: "closed",
        matterId: m.id,
        refs: sources.slice(-1),
        why: "quiet",
      });
    }
  }
  return out;
}

/**
 * What a look leaves on `m` as it stands after it: when it was made, the rules it was made under, the reason it judged,
 * and the next look: one still ahead stays (the later of it and his snooze's end), else `isRetry` comes back tomorrow, else
 * `restFor` later.
 */
function lookMarkOf(
  m: GateMatter,
  look: {
    followedFor?: MatterFollowedFor;
    isRetry: boolean;
    now: Date;
    policyHash?: string;
    restFor?: number;
  }
): MatterEventDraft {
  const nowMs = look.now.getTime();
  const [ahead] = [m.nextLook, m.snoozedUntil]
    .flatMap((at) =>
      typeof at === "string" && at !== "" && Date.parse(at) > nowMs ? [at] : []
    )
    .toSorted((a, b) => Date.parse(b) - Date.parse(a));
  const isJudging =
    m.followedFor === undefined ||
    (!isOneOfTheFour(m.followedFor) && isOneOfTheFour(look.followedFor));
  const followedFor = isJudging ? look.followedFor : undefined;
  const retryAt = nowMs + RETRY_AFTER;
  const restAt = look.restFor === undefined ? null : iso(nowMs + look.restFor);
  const next = ahead ?? (look.isRetry ? iso(retryAt) : restAt);
  // Only a retry has its exact date (`isRetryLook`): a good look's own choice of it moves a millisecond earlier.
  const isRetryDate = next !== null && Date.parse(next) === retryAt;
  return {
    at: look.now.toISOString(),
    by: "code",
    kind: "revised",
    lookedAt: look.now.toISOString(),
    matterId: m.id,
    nextLook: isRetryDate && !look.isRetry ? iso(retryAt - 1) : next,
    ...(followedFor && { followedFor }),
    ...(look.policyHash !== undefined && { policyHash: look.policyHash }),
    refs: sourcesOfMatter(m).slice(0, 6),
  };
}

export interface SweepResult {
  applied: MatterNow[];
  checked: number;
  failed: string[];
  /** Due, but not looked at to its end: not started, failed, or changed meanwhile so its write was refused. */
  missed: string[];
}

/** Whether the look `m` is due for is a retry: only one is given exactly this date (`lookMarkOf`). */
const isRetryLook = (m: MatterNow) =>
  m.lookedAt !== undefined &&
  typeof m.nextLook === "string" &&
  Date.parse(m.nextLook) === Date.parse(m.lookedAt) + RETRY_AFTER;

interface SweepRunnerContext {
  applied: MatterNow[];
  commitDrafts: (
    drafts: readonly MatterEventDraft[],
    evidence?: ObserveResult["readInRun"],
    expected?: ReadonlyMap<string, number>
  ) => AppendedMatterEvents["refused"];
  failed: string[];
  inspected: Set<string>;
  now: Date;
  persist: boolean;
  policyHashFor: (m: MatterNow) => string;
  pool: Map<string, GateMatter>;
  prefs: AskPreferences;
  readers: ObserverReaders;
  /** Why a look's answer was not written, by matter: an answer lost with no trace is never found. */
  rejected: string[];
}

async function lookAtOneMatter(
  m: GateMatter,
  lookedAt: GateMatter,
  ctx: SweepRunnerContext,
  opts: Pick<Parameters<typeof sweepMatters>[0], "ask" | "engine" | "shownOf">
) {
  // Every matter a look writes to, as the look read it (its lookups too): a change since drops its events.
  const expectedOf = (
    drafts: readonly MatterEventDraft[]
  ): Map<string, number> =>
    new Map(
      drafts.flatMap((x) => {
        const read = x.matterId === m.id ? m : ctx.pool.get(x.matterId);
        return read ? [[x.matterId, read.revision] as const] : [];
      })
    );
  const startedAt = clock();
  try {
    const res = await observeMatter(
      {
        items: opts.shownOf?.(m.id) ?? [],
        lookup: [...ctx.pool.values()],
        matters: [lookedAt],
      },
      {
        ask: opts.ask,
        engine: opts.engine,
        now: ctx.now,
        readers: ctx.readers,
      }
    );
    // Words deleted meanwhile may be in this answer: it is not written.
    refuseIfDeletedSince(startedAt);
    ctx.rejected.push(...res.rejected.map((r) => `${m.id} ${r.reason}`));
    if (!res.rejected.some((r) => r.kind === "parse")) {
      ctx.inspected.add(m.id);
    }
    const events = opts.shownOf
      ? res.events.filter((e) => ctx.pool.has(e.matterId))
      : res.events;
    if (!ctx.persist) {
      ctx.applied.push(...res.applied);
      return;
    }
    const refused = ctx.commitDrafts(events, res.readInRun, expectedOf(events));
    // An episode's look settles one line: the night's own look stays due as it was.
    if (opts.shownOf) {
      return;
    }
    const after = ctx.pool.get(m.id) ?? m;
    const refusals = refused.filter((x) => x.draft.matterId === m.id);
    // Changed under the look, or the index was busy: not looked at, so still due.
    const isLost = refusals.some(
      (x) => x.reason === "stale" || x.reason === "busy"
    );
    if (isLost || !isEligibleForMatterReview(after)) {
      return;
    }
    const isDropRefused = refusals.some((x) => x.reason === "protected");
    // An answer Life can't use, or the writer refused, in whole or in part, is asked again once, then rests: never every
    // night, never for good. A rejected part is this matter's unless it names another; a `revised` or `watch` not accepted
    // only changed nothing.
    const isUnusable =
      res.rejected.some(
        (r) => r.id === undefined || r.id === m.id || !ctx.pool.has(r.id)
      ) ||
      refusals.some(
        (x) =>
          x.reason !== "protected" &&
          !(
            x.reason === "not_accepted" &&
            (x.draft.kind === "revised" || x.draft.kind === "watch")
          )
      );
    const isRetry = isUnusable && !isRetryLook(m);
    // Just judged optional: only a later look may let it go (`isLettingGoProtected`).
    const isNowOptional =
      m.followedFor === undefined &&
      (after.followedFor ?? res.followedFor) === "none";
    const refusedRest = isDropRefused || isUnusable ? REFUSED_REST : undefined;
    ctx.commitDrafts(
      [
        lookMarkOf(after, {
          followedFor: res.followedFor,
          isRetry,
          now: ctx.now,
          policyHash: ctx.policyHashFor(after),
          restFor: isNowOptional ? RETRY_AFTER : refusedRest,
        }),
      ],
      undefined,
      new Map([[m.id, after.revision]])
    );
  } catch (error) {
    rethrowModelPause(error);
    ctx.failed.push(m.id);
    log("run.error", { ...errorOf(error), matter: m.id, step: "matter.sweep" });
    // An episode's is shown again (`missed`).
    if (!opts.shownOf) {
      const mark = lookMarkOf(m, {
        isRetry: !isRetryLook(m),
        now: ctx.now,
        policyHash: ctx.policyHashFor(m),
        restFor: REFUSED_REST,
      });
      ctx.commitDrafts([mark], undefined, expectedOf([mark]));
    }
  }
}

/** Runs a bounded periodic sweep over due matters and persists validated events via `appendMatterEvents`. */
export async function sweepMatters(opts: {
  ask?: ObserverAsk;
  cap?: number;
  engine?: Engine;
  file?: string;
  /** Asked before each matter; a no leaves the rest due for the next sweep. */
  mayStart: () => Promise<boolean>;
  now?: Date;
  only?: readonly string[];
  persist?: boolean;
  readers?: ObserverReaders;
  refOf?: (ref: string) => string;
  /** Life's own accounts to look at a matter with: it may change then, and nothing new is opened. */
  shownOf?: (id: string) => readonly MatterBatchItem[];
}): Promise<SweepResult> {
  const now = opts.now ?? clock();
  const file = opts.file ?? MATTER_LOG;
  const refOf = opts.refOf ?? (await readPeople()).refOf;
  const d = deletionsNow();
  const policyHash = policyHashOf(instructionsNow(now));
  const policyHashFor = () => policyHash;
  const prefs = { ...readPreferences(), overrides: matterOverridesNow(now) };
  const candidates = opts.only
    ? opts.only.flatMap((id) => {
        const m = readMatterById(id, d, file);
        return m ? [m] : [];
      })
    : readSweepMatters(now, d, file);
  const rawMatters = readGateMatters(d, refOf, file, {
    now,
    storedMatters: candidates,
  });
  const applied: MatterNow[] = [];
  const failed: string[] = [];
  const inspected = new Set<string>();
  const refused = new Set<string>();
  const pool = new Map(rawMatters.map((x) => [x.id, x]));

  const commitDrafts: SweepRunnerContext["commitDrafts"] = (
    drafts,
    evidence,
    expected
  ) => {
    if (drafts.length === 0 || opts.persist === false) {
      return [];
    }
    const res = appendMatterEvents(drafts, {
      d,
      evidence,
      expectedRevisions: expected,
      file,
    });
    for (const [id, next] of res.matters) {
      const resolved = resolveMatterPeople(next, refOf);
      applied.push(resolved);
      pool.set(id, { ...resolved, delivered: pool.get(id)?.delivered });
    }
    for (const r of res.refused) {
      if (r.reason === "stale" || r.reason === "busy") {
        refused.add(r.draft.matterId);
      }
      if (r.reason !== "stale") {
        continue;
      }
      const live = readMatterById(r.draft.matterId, d, file);
      if (live) {
        pool.set(live.id, {
          ...resolveMatterPeople(live, refOf),
          delivered: pool.get(live.id)?.delivered,
        });
      }
    }
    return res.refused;
  };

  if (!opts.only) {
    const quiet = quietSteplessClosuresOf([...pool.values()], now);
    commitDrafts(
      quiet,
      undefined,
      new Map(
        quiet.map((q) => [q.matterId, pool.get(q.matterId)?.revision ?? 0])
      )
    );
  }
  const due = opts.only
    ? [...pool.values()].filter(
        (m) =>
          opts.only?.includes(m.id) === true && isEligibleForMatterReview(m)
      )
    : dueMatters([...pool.values()], {
        cap: opts.cap,
        now,
        policyHashFor,
        prefs,
      });
  const ctx: SweepRunnerContext = {
    applied,
    commitDrafts,
    failed,
    inspected,
    now,
    persist: opts.persist !== false,
    policyHashFor,
    pool,
    prefs,
    readers: opts.readers ?? defaultObserverReaders(now),
    rejected: [],
  };
  for (const queued of due) {
    const m = pool.get(queued.id) ?? queued;
    if (m.revision !== queued.revision) {
      continue;
    }
    if (!(await opts.mayStart())) {
      break;
    }
    const lookedAt =
      opts.only && !opts.shownOf ? { ...m, nextLook: now.toISOString() } : m;
    await lookAtOneMatter(m, lookedAt, ctx, opts);
  }

  log("matter.sweep", {
    closed: new Set(
      applied
        .filter(
          (m) =>
            m.closed !== undefined &&
            rawMatters.find((x) => x.id === m.id)?.closed === undefined
        )
        .map((m) => m.id)
    ).size,
    due: due.length,
    failed: failed.length,
    lookedAt: inspected.size,
    ...(ctx.rejected.length > 0 && { rejected: ctx.rejected }),
  });
  return {
    applied,
    checked: due.length,
    failed,
    missed: due
      .map((m) => m.id)
      .filter(
        (id) => !inspected.has(id) || refused.has(id) || failed.includes(id)
      ),
  };
}

export { runMatterArrival } from "./matter-arrival";
export { lookAtOwnerSteps } from "./owner-step-look";
export type { ObserverReaders } from "./matter-observer-readers";
export { defaultObserverReaders } from "./matter-observer-readers";
