import { clock, DAY, iso } from "../../core/clock";
import type { Engine } from "../../core/engine";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { readPreferences } from "../../core/settings";
import type { MatterNow } from "../../records/matter-event";
import { isProtectedMatter, sourcesOfMatter } from "../../records/matter-event";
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
// Selects open then closing matters due (`dueAtOf`) or policy-stale, plus 7-day `QUIET_DAYS`
// auto-close for step-less open matters (owner ruling 10 Dec 2026).

export const MIN_SWEEP_MATTERS = 25;
export const SWEEP_NIGHTS = 7;
const RETRY_AFTER = DAY;
/** When a matter whose drop was refused (`protected`) is looked at again: its proof rarely comes overnight. */
const REFUSED_DROP_AFTER = SWEEP_NIGHTS * DAY;

/** When an active matter is next due: only its explicit `nextLook`, active watch fallback, or `askLookOf` (no synthetic 14/30/90d private rechecks). */
export const dueAtOf = (m: GateMatter, prefs?: AskPreferences) =>
  Math.min(
    m.nextLook ? Date.parse(m.nextLook) : Number.POSITIVE_INFINITY,
    m.watch?.until ? Date.parse(m.watch.until) : Number.POSITIVE_INFINITY,
    askLookOf(m, prefs) ?? Number.POSITIVE_INFINITY
  );

/** Due active matters: owed tonight first, open before closing, oldest due before policy-stale; the dynamic cap drains within `SWEEP_NIGHTS`. */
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
    if (isNextLook || isPolicyStale(m, opts.now, opts.policyHashFor)) {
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
        Number(isClosingMatter(a.m)) - Number(isClosingMatter(b.m)) ||
        Number(b.isNextLook) - Number(a.isNextLook) ||
        a.atMs - b.atMs ||
        a.m.id.localeCompare(b.m.id)
    )
    .slice(0, cap)
    .map((x) => x.m);
}

/** Close stepless open matters quiet past their newest source/event and deadline for `QUIET_DAYS`, excluding watches, owner-held matters and protected ones (`isProtectedMatter`: silence proves nothing there). */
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

function inspectedDraftOf(
  m: GateMatter,
  policyHash: string | undefined,
  now: Date,
  retryAfter: number | undefined,
  prefs: AskPreferences
): MatterEventDraft | undefined {
  const isDue = dueAtOf(m, prefs) <= now.getTime();
  if (!(isDue || m.policyHash !== policyHash)) {
    return;
  }
  const at = now.toISOString();
  const isSnoozed =
    Boolean(m.snoozedUntil) &&
    Date.parse(m.snoozedUntil as string) > now.getTime();
  const afterLook =
    retryAfter === undefined ? null : iso(now.getTime() + retryAfter);
  const nextLook = isSnoozed ? (m.snoozedUntil ?? null) : afterLook;
  return {
    at,
    by: "code",
    kind: "revised",
    matterId: m.id,
    nextLook: isDue ? nextLook : (m.nextLook ?? null),
    ...(policyHash !== undefined && { policyHash }),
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

/** `m`'s next look put off after its drop was refused, on `m` as the look's other events left it; else it costs a call every night. */
function backOffRefusedDrop(
  m: GateMatter,
  lookedAt: GateMatter,
  ctx: SweepRunnerContext
) {
  const left = ctx.pool.get(m.id);
  const now = left && left.revision !== m.revision ? left : lookedAt;
  const backedOff = inspectedDraftOf(
    now,
    ctx.policyHashFor(m),
    ctx.now,
    REFUSED_DROP_AFTER,
    ctx.prefs
  );
  if (backedOff) {
    ctx.commitDrafts([backedOff], undefined, new Map([[m.id, now.revision]]));
  }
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
    if (events.length > 0) {
      if (ctx.persist) {
        const refused = ctx.commitDrafts(
          events,
          res.readInRun,
          expectedOf(events)
        );
        if (refused.some((r) => r.reason === "protected")) {
          backOffRefusedDrop(m, lookedAt, ctx);
        }
      } else {
        ctx.applied.push(...res.applied);
      }
      return;
    }
    const advanced = inspectedDraftOf(
      lookedAt,
      ctx.policyHashFor(m),
      ctx.now,
      res.rejected.length > 0 ? RETRY_AFTER : undefined,
      ctx.prefs
    );
    if (advanced) {
      ctx.commitDrafts([advanced], undefined, expectedOf([advanced]));
    }
  } catch (error) {
    ctx.failed.push(m.id);
    log("run.error", { ...errorOf(error), matter: m.id, step: "matter.sweep" });
    const backedOff = inspectedDraftOf(
      lookedAt,
      m.policyHash,
      ctx.now,
      RETRY_AFTER,
      ctx.prefs
    );
    if (backedOff) {
      ctx.commitDrafts([backedOff], undefined, expectedOf([backedOff]));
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
        (m) => opts.only?.includes(m.id) && isEligibleForMatterReview(m)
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
          (m) => m.closed && !rawMatters.find((x) => x.id === m.id)?.closed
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
