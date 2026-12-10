import { clock, DAY, isMeasuredCopy, iso } from "../../core/clock";
import type { Engine } from "../../core/engine";
import { writeJson } from "../../core/files";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { PREFERENCE_DEFAULTS } from "../../core/preferences";
import { readPreferences } from "../../core/settings";
import type { MatterNow } from "../../records/matter-event";
import { sourcesOfMatter } from "../../records/matter-event";
import { deletionsNow } from "../corrections/corrections";
import {
  matterOverridesNow,
  matterPolicyHash,
  matterRulesNow,
} from "../ledger/instructions";
import { readPeople } from "../people/read-people";
import { MATTER_LOG } from "../store/memory-paths";
import { localDate } from "../time/zone-store";
import { askLookAtOf, matterRecheckOf } from "./matter-attention";
import { isActiveMatter } from "./matter-candidates";
import { recordMatterControl } from "./matter-controls";
import type { GateMatter, MatterOverrides } from "./matter-delivery";
import {
  matterGateOf,
  readGateMatters,
  shouldInterrupt,
} from "./matter-delivery";
import { isClosingMatter, isOpenMatter } from "./matter-events";
import { isPolicyStale, matterSubjectOf } from "./matter-filter";
import {
  readMatterByIdIndexed,
  readUnmergedMattersIndexed,
  resolveMatterPeople,
} from "./matter-index-reads";
import type { ObserveResult, ObserverAsk } from "./matter-observer";
import { observeMatter } from "./matter-observer";
import type { ObserverReaders } from "./matter-observer-readers";
import { defaultObserverReaders } from "./matter-observer-readers";
import {
  isActionable,
  isActiveWithinQuietDays,
  isOwedByHim,
} from "./matter-steps";
import type { MatterEventDraft } from "./matter-writer";
import { appendMatterEvents } from "./matter-writer";

// Nightly / periodic matter sweep directly on `MatterNow` + `appendMatterEvents`.
// Selects open then closing matters due (`dueAtOf`) or policy-stale, plus 7-day `QUIET_DAYS`
// auto-close for step-less open matters (owner ruling 10 Dec 2026).

export const MIN_SWEEP_MATTERS = 25;
export const SWEEP_NIGHTS = 7;
const RETRY_AFTER = DAY;

type SweepPreferences = Pick<
  typeof PREFERENCE_DEFAULTS,
  "askWithinDays" | "minInterruptImpact"
> & { overrides?: MatterOverrides };

/** When the observer looks before an owed step asks him (`look-1-asked-before-looked`). Pure. */
export function askLookOf(
  m: GateMatter,
  {
    askWithinDays,
    minInterruptImpact,
    overrides,
  }: SweepPreferences = PREFERENCE_DEFAULTS
): number | undefined {
  return askLookAtOf(
    m.steps.flatMap((s) =>
      s.due && isOwedByHim(s.kind ?? "to_do") && !s.ending ? [s.due] : []
    ),
    m.lastEventAt,
    askWithinDays,
    (when) => matterGateOf(m, when, minInterruptImpact, overrides) !== undefined
  );
}

/** When an active matter is next due: its `nextLook` (else private back-off `matterRecheckOf`) or `askLookOf`. */
export const dueAtOf = (m: GateMatter, prefs?: SweepPreferences) =>
  Math.min(
    Date.parse(m.nextLook ?? matterRecheckOf(m)),
    askLookOf(m, prefs) ?? Number.POSITIVE_INFINITY
  );

/**
 * Selects due active matters: owed tonight first (`askLookOf` or overdue `SWEEP_NIGHTS - 1` days),
 * open before closing, due `nextLook` oldest first, then policy-stale; dynamic cap drains queue within `SWEEP_NIGHTS`.
 */
export function dueMatters(
  matters: readonly GateMatter[],
  opts: {
    cap?: number;
    now: Date;
    policyHashFor: (m: MatterNow) => string;
    prefs?: SweepPreferences;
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
    if (!isActiveMatter(m)) {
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

/**
 * Step-less open matters that have been quiet for more than `QUIET_DAYS` (7 days) past their newest source/event
 * and deadline (with no active watch or owner step): auto-close as `done` (`why: "quiet"`). Pure.
 */
export function quietSteplessClosuresOf(
  matters: readonly MatterNow[],
  now: Date
): MatterEventDraft[] {
  const at = now.toISOString();
  const today = localDate(at);
  const out: MatterEventDraft[] = [];
  for (const m of matters) {
    if (!isOpenMatter(m) || m.watch || m.control === "owner") {
      continue;
    }
    if (m.steps.some((s) => !s.ending && isActionable(s.kind ?? "to_do"))) {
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
  isRejected: boolean,
  prefs: SweepPreferences
): MatterEventDraft | undefined {
  const isDue = dueAtOf(m, prefs) <= now.getTime();
  if (!(isDue || m.policyHash !== policyHash)) {
    return;
  }
  const at = now.toISOString();
  const isSnoozed =
    Boolean(m.snoozedUntil) &&
    Date.parse(m.snoozedUntil as string) > now.getTime();
  const afterLook = isRejected
    ? iso(now.getTime() + RETRY_AFTER)
    : matterRecheckOf({ ...m, lastEventAt: at });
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
}

interface SweepRunnerContext {
  applied: MatterNow[];
  commitDrafts: (
    drafts: readonly MatterEventDraft[],
    evidence?: ObserveResult["readInRun"],
    expected?: ReadonlyMap<string, number>
  ) => void;
  failed: string[];
  inspected: Set<string>;
  now: Date;
  persist: boolean;
  policyHashFor: (m: MatterNow) => string;
  pool: Map<string, GateMatter>;
  prefs: SweepPreferences;
  readers: ObserverReaders;
}

async function lookAtOneMatter(
  m: GateMatter,
  lookedAt: GateMatter,
  ctx: SweepRunnerContext,
  opts: { ask?: ObserverAsk; engine?: Engine }
) {
  const expected = new Map([[m.id, m.revision]]);
  try {
    const res = await observeMatter(
      { items: [], lookup: [...ctx.pool.values()], matters: [lookedAt] },
      { ask: opts.ask, engine: opts.engine, now: ctx.now, readers: ctx.readers }
    );
    ctx.inspected.add(m.id);
    if (res.events.length > 0) {
      if (ctx.persist) {
        ctx.commitDrafts(res.events, res.readInRun, expected);
      } else {
        ctx.applied.push(...res.applied);
      }
      return;
    }
    const advanced = inspectedDraftOf(
      lookedAt,
      ctx.policyHashFor(m),
      ctx.now,
      res.rejected.length > 0,
      ctx.prefs
    );
    if (advanced) {
      ctx.commitDrafts([advanced], undefined, expected);
    }
  } catch (e) {
    ctx.failed.push(m.id);
    log("run.error", { ...errorOf(e), matter: m.id, step: "matter.sweep" });
    const backedOff = inspectedDraftOf(
      lookedAt,
      m.policyHash,
      ctx.now,
      true,
      ctx.prefs
    );
    if (backedOff) {
      ctx.commitDrafts([backedOff], undefined, expected);
    }
  }
}

/** Runs a bounded periodic sweep over due matters and persists validated events via `appendMatterEvents`. */
export async function sweepMatters(
  opts: {
    ask?: ObserverAsk;
    cap?: number;
    engine?: Engine;
    file?: string;
    now?: Date;
    only?: readonly string[];
    persist?: boolean;
    readers?: ObserverReaders;
    refOf?: (ref: string) => string;
  } = {}
): Promise<SweepResult> {
  const now = opts.now ?? clock();
  const file = opts.file ?? MATTER_LOG;
  const refOf = opts.refOf ?? (await readPeople()).refOf;
  const d = deletionsNow();
  const gateById = new Map(
    readGateMatters(d, refOf, file).map((g) => [g.id, g])
  );
  const rawMatters = readUnmergedMattersIndexed(d, file).map((m) => {
    const resolved = resolveMatterPeople(m, refOf);
    return {
      ...resolved,
      delivered: gateById.get(m.id)?.delivered,
    } as GateMatter;
  });
  const rules = matterRulesNow(now);
  const policyHashFor = (m: MatterNow) =>
    matterPolicyHash(matterSubjectOf(m), rules);
  const prefs = { ...readPreferences(), overrides: matterOverridesNow(now) };
  const applied: MatterNow[] = [];
  const failed: string[] = [];
  const inspected = new Set<string>();
  const pool = new Map(rawMatters.map((x) => [x.id, x]));

  const commitDrafts: SweepRunnerContext["commitDrafts"] = (
    drafts,
    evidence,
    expected
  ) => {
    if (drafts.length === 0 || opts.persist === false) {
      return;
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
      if (r.reason === "stale") {
        const live = readMatterByIdIndexed(r.draft.matterId, d, file);
        if (live) {
          pool.set(live.id, {
            ...resolveMatterPeople(live, refOf),
            delivered: pool.get(live.id)?.delivered,
          });
        }
      }
    }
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
        (m) => opts.only?.includes(m.id) && isActiveMatter(m)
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
  };
  for (const queued of due) {
    const m = pool.get(queued.id) ?? queued;
    if (m.revision !== queued.revision) {
      continue;
    }
    const lookedAt = opts.only ? { ...m, nextLook: now.toISOString() } : m;
    // biome-ignore lint/performance/noAwaitInLoops: sequential looks see prior writes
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
  });
  return { applied, checked: due.length, failed };
}

/** Measured-copy wait check dump (`sweep-matters <out> --only <ids> [--defer <ids>]`). */
export async function writeWaitChecks(
  out: string,
  only: readonly string[],
  defer: readonly string[] = [],
  readers?: ObserverReaders
) {
  if (!isMeasuredCopy()) {
    throw new Error("sweep-matters runs on a measured copy only");
  }
  for (const id of defer) {
    recordMatterControl(id, { kind: "defer" });
  }
  const res = await sweepMatters({ only, readers });
  const now = clock();
  const live = readGateMatters();
  const open = live.filter(isOpenMatter);
  const byId = new Map(live.map((m) => [m.id, m]));
  const selected: GateMatter[] = only.flatMap((id) => {
    const g = byId.get(id);
    if (g) {
      return [g];
    }
    const m = readMatterByIdIndexed(id);
    return m ? [{ ...m, delivered: undefined }] : [];
  });
  writeJson(out, {
    matters: selected.map((m) => ({
      closingRefs: m.closingRefs ?? [],
      deferredAt: m.deferredAt ?? null,
      id: m.id,
      interrupts: shouldInterrupt(m, now),
      nextLook: m.nextLook ?? m.watch?.until ?? null,
      state: m.lifecycle,
      wait: m.watch ?? null,
    })),
    open: open.length,
    openWithoutNextLook: open.filter((m) => !(m.nextLook ?? m.watch?.until))
      .length,
  });
  return { failed: res.failed.length };
}

/** Look now at the requested matters, or all open owner steps including quiet ones. */
export async function lookAt(
  ids: readonly string[],
  opts: { limit?: number; moves?: boolean; parallel?: number } = {},
  readers?: ObserverReaders
) {
  const picked = opts.moves
    ? readUnmergedMattersIndexed(deletionsNow())
        .filter(
          (m) =>
            isOpenMatter(m) &&
            m.steps.some((s) => isOwedByHim(s.kind ?? "to_do") && !s.ending)
        )
        .map((m) => m.id)
    : ids;
  const only = picked.slice(0, opts.limit ?? picked.length);
  const lanes = Math.min(Math.max(1, opts.parallel ?? 4), only.length);
  const results = await Promise.all(
    Array.from({ length: lanes }, (_, l) =>
      sweepMatters({ only: only.filter((_m, i) => i % lanes === l), readers })
    )
  );
  const applied = results.flatMap((r) => r.applied);
  return {
    closed: [...new Set(applied.filter((m) => m.closed).map((m) => m.id))],
    failed: results.flatMap((r) => r.failed),
    lookedAt: only.length,
  };
}
