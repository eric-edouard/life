import { clock, DAY, isMeasuredCopy, iso } from "../../core/clock";
import { writeJson } from "../../core/files";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import type { Engine } from "../../core/names";
import { PREFERENCE_DEFAULTS } from "../../core/preferences";
import { readPreferences } from "../../core/settings";
import type { Matter } from "../../records/matter-version";
import {
  matterOverridesNow,
  matterPolicyHash,
  matterRulesNow,
} from "../instructions";
import { deletionsNow, MATTER_LOG } from "../memory-files";
import { readPeople } from "../who";
import { askLookAtOf } from "./matter-attention";
import { recordMatterControl } from "./matter-controls";
import {
  type MatterOverrides,
  readGateMatters,
  readMatterDeliveries,
  shouldInterrupt,
} from "./matter-delivery";
import { isOpenMatter } from "./matter-events";
import { isPolicyStale, subjectOfMatter } from "./matter-filter";
import { readMatterByIdIndexed } from "./matter-index-reads";
import {
  type ObserveResult,
  type ObserverAsk,
  observeMatter,
} from "./matter-observer";
import {
  defaultObserverReaders,
  type ObserverReaders,
} from "./matter-observer-readers";
import { snapshotIsMatterMoveHidden } from "./matter-snapshot-attention";
import { isWatched, recheckOf, resolveMatterPeople } from "./matter-state";
import { isOwedByHim } from "./matter-steps";
import { appendMatters, findMatter, readMattersNow } from "./matter-store";

// Nightly / periodic matter sweep: selects open/offered matters, then held (`ending_unconfirmed`) ones, due (`dueAtOf`)
// or whose scoped `policyHash` is stale within the 14-day lookback window, oldest due first, with a per-night cap
// set from the due count, never under the matters that must be looked at tonight (`isOwedTonight`), and per-matter error
// isolation, so every due matter is looked at within `SWEEP_NIGHTS`.

/** The fewest matters one night looks at. */
export const MIN_SWEEP_MATTERS = 25;
/** Nights within which every matter due tonight is looked at: the cap grows with the due count to keep it. */
export const SWEEP_NIGHTS = 7;
/** How far a rejected or failed inspection pushes the matter's next look. */
const RETRY_AFTER = DAY;

/**
 * When the observer looks before a step he owes starts asking him (`askOfStep`, case look-1-asked-before-looked): the
 * earliest open step's ask day still after the matter's version, as the UTC midnight before it (ahead of his night in
 * every zone), never while its card is hidden then. A look moves `at` past it, so it pulls once. Pure.
 */
export function askLookOf(
  m: Matter,
  {
    askWithinDays,
    minInterruptImpact,
    overrides,
  }: SweepPreferences = PREFERENCE_DEFAULTS
): number | undefined {
  return askLookAtOf(
    m.steps.flatMap((s) =>
      s.due && isOwedByHim(s.kind) && !s.ending ? [s.due] : []
    ),
    m.at,
    askWithinDays,
    (when) => snapshotIsMatterMoveHidden(m, when, minInterruptImpact, overrides)
  );
}

/** His preferences the sweep's look before a step asks him reads (`askLookOf`); absent, their defaults. */
type SweepPreferences = Pick<
  typeof PREFERENCE_DEFAULTS,
  "askWithinDays" | "minInterruptImpact"
> & { overrides?: MatterOverrides };

/** When an open matter is next due: its `nextLook` (else, a version stored before every open one carried one, its private recheck), or sooner the look before a step asks him (`askLookOf`). */
export const dueAtOf = (m: Matter, prefs?: SweepPreferences) =>
  Math.min(
    Date.parse(m.nextLook ?? recheckOf(m)),
    askLookOf(m, prefs) ?? Number.POSITIVE_INFINITY
  );

/**
 * Pure selector of due watched matters (`isWatched`):
 * - Includes matters with `dueAtOf(m) <= now` OR `isPolicyStale`.
 * - Orders deterministically: the matters owed a look tonight first, a look before a step asks him (`askLookOf`) or
 *   one due `SWEEP_NIGHTS - 1` days ago; then the open ones before the held ones, then due `nextLook` matters, oldest
 *   due first (a look moves a matter's next look on, a rejected or failed one by `RETRY_AFTER`, so none starves), then
 *   policy-stale matters (oldest `at` first).
 * - Caps output at `cap`, by default the due count over `SWEEP_NIGHTS`, never under `MIN_SWEEP_MATTERS` nor the matters
 *   owed tonight: a queue recomputed each night still drains within `SWEEP_NIGHTS` (case sweep-cap-drains-queue).
 */
export function dueMatters(
  matters: readonly Matter[],
  opts: {
    cap?: number;
    now: Date;
    policyHashFor: (m: Matter) => string;
    prefs?: SweepPreferences;
  }
): Matter[] {
  const nowMs = opts.now.getTime();
  const owedBefore = nowMs - (SWEEP_NIGHTS - 1) * DAY;
  const due: {
    atMs: number;
    isNextLook: boolean;
    isOwedTonight: boolean;
    m: Matter;
  }[] = [];

  for (const m of matters) {
    if (!isWatched(m)) {
      continue;
    }
    const dueAt = dueAtOf(m, opts.prefs);
    const isNextLook = dueAt <= nowMs;
    if (isNextLook || isPolicyStale(m, opts.now, opts.policyHashFor)) {
      due.push({
        atMs: isNextLook ? dueAt : Date.parse(m.at),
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
        Number(a.m.state === "ending_unconfirmed") -
          Number(b.m.state === "ending_unconfirmed") ||
        Number(b.isNextLook) - Number(a.isNextLook) ||
        a.atMs - b.atMs ||
        a.m.id.localeCompare(b.m.id)
    )
    .slice(0, cap)
    .map((x) => x.m);
}

export interface SweepResult {
  applied: Matter[];
  checked: number;
  failed: string[];
}

/**
 * The version after an inspection that changed nothing: advances `policyHash` and moves a due matter on, its
 * `nextLook` its next private recheck on a clean no-op (#1951; never itself a reason to interrupt) or pushed
 * `RETRY_AFTER` on a rejected one, so a matter the model keeps getting wrong is never due again every night.
 */
function inspectedVersionOf(
  m: Matter,
  policyHash: string,
  now: Date,
  isRejected: boolean,
  prefs: SweepPreferences
): Matter | undefined {
  const isDue = dueAtOf(m, prefs) <= now.getTime();
  if (!(isDue || m.policyHash !== policyHash)) {
    return undefined;
  }
  const at = now.toISOString();
  // His snooze still holds: a look never brings it back before he asked.
  const isSnoozed =
    m.snoozedUntil !== null && Date.parse(m.snoozedUntil) > now.getTime();
  const afterLook = isRejected
    ? iso(now.getTime() + RETRY_AFTER)
    : recheckOf({ ...m, at });
  const nextLook = isSnoozed ? m.snoozedUntil : afterLook;
  return {
    ...m,
    at,
    nextLook: isDue ? nextLook : m.nextLook,
    policyHash,
    rev: m.rev + 1,
  };
}

/**
 * Runs a bounded periodic sweep over due matters, isolating per-matter failures
 * so one bad matter never blocks the remaining due matters, and persists validated versions
 * via the matter log's writer (`appendMatters`) (never holding `memory-lock.ts` across LLM calls).
 */
export async function sweepMatters(
  opts: {
    ask?: ObserverAsk;
    cap?: number;
    engine?: Engine;
    file?: string;
    now?: Date;
    /** These open matters only, each looked at now whether due or not (a measured copy's checks). */
    only?: readonly string[];
    persist?: boolean;
    readers?: ObserverReaders;
    refOf?: (ref: string) => string;
  } = {}
): Promise<SweepResult> {
  const now = opts.now ?? clock();
  const file = opts.file ?? MATTER_LOG;
  const refOf = opts.refOf ?? (await readPeople()).refOf;
  const matters = readMattersNow(deletionsNow(), refOf, file);
  const rules = matterRulesNow(now);
  const policyHashFor = (m: Matter) =>
    matterPolicyHash(subjectOfMatter(m), rules);
  const { only } = opts;
  const prefs = { ...readPreferences(), overrides: matterOverridesNow(now) };
  const due = only
    ? matters.filter((m) => only.includes(m.id) && isWatched(m))
    : dueMatters(matters, {
        cap: opts.cap,
        now,
        policyHashFor,
        prefs,
      });

  const applied: Matter[] = [];
  const failed: string[] = [];
  const inspected = new Set<string>();
  // The pool as this sweep leaves it: a look at one matter may revise another that comes later.
  const pool = new Map(matters.map((x) => [x.id, x]));
  // A stale write (he acted during the look) is dropped with every later version of its matter, the pool holding the
  // matter as he left it: it is looked at again at its next look.
  const record = (revs: readonly Matter[]) => {
    const { stale, written } =
      opts.persist === false
        ? { stale: new Set<string>(), written: revs }
        : appendMatters(revs, file);
    for (const next of written) {
      applied.push(next);
      pool.set(next.id, next);
    }
    // On a stale write, each matter as it now stands.
    if (stale.size > 0) {
      for (const id of stale) {
        const live = findMatter(id, file);
        if (live) {
          pool.set(live.id, resolveMatterPeople(live, refOf));
        }
      }
    }
  };

  // One set of readers for the sweep: the matter book is read once, not once per matter.
  const readers = opts.readers ?? defaultObserverReaders(now);
  // One look, isolated so one failure never starves the rest; what came of it, for its log line.
  const lookOnce = async (m: Matter, lookedAt: Matter) => {
    try {
      const res: ObserveResult = await observeMatter(
        { items: [], lookup: [...pool.values()], matters: [lookedAt] },
        { ask: opts.ask, engine: opts.engine, now, readers }
      );
      inspected.add(m.id);
      record(res.applied);
      if (res.applied.length > 0) {
        return;
      }
      const isRejected = res.rejected.length > 0;
      const advanced = inspectedVersionOf(
        lookedAt,
        policyHashFor(m),
        now,
        isRejected,
        prefs
      );
      if (advanced) {
        record([advanced]);
      }
    } catch (e) {
      failed.push(m.id);
      log("run.error", { ...errorOf(e), matter: m.id, step: "matter.sweep" });
      // A look that keeps throwing waits `RETRY_AFTER`, never taking the first slot every night.
      const backedOff = inspectedVersionOf(
        lookedAt,
        m.policyHash,
        now,
        true,
        prefs
      );
      if (backedOff) {
        record([backedOff]);
      }
    }
  };
  for (const queued of due) {
    const m = pool.get(queued.id) ?? queued;
    if (m.rev !== queued.rev) {
      continue; // revised earlier in this sweep: its next look waits for its new nextLook
    }
    const lookedAt = only ? { ...m, nextLook: now.toISOString() } : m;
    // biome-ignore lint/performance/noAwaitInLoops: one look at a time, each seeing what the ones before it wrote
    await lookOnce(m, lookedAt);
  }

  // One line on success too, so a quiet night and a missing sweep differ.
  log("matter.sweep", {
    closed: new Set(
      applied
        .filter(
          (m) => m.closedAt && !matters.find((x) => x.id === m.id)?.closedAt
        )
        .map((m) => m.id)
    ).size,
    due: due.length,
    failed: failed.length,
    lookedAt: inspected.size,
  });
  return { applied, checked: due.length, failed };
}

/**
 * `sweep-matters <out> --only <ids> [--defer <ids>]`, a measured copy's only (the replay's `--checks`): his Not now with
 * no date on `defer`, then `only` looked at now by the observer, then each as it stands written to `out` (its state,
 * wait, next look, deferral and whether it would interrupt now), with the open matters still lacking a next look.
 */
export async function writeWaitChecks(
  out: string,
  only: readonly string[],
  defer: readonly string[] = []
) {
  if (!isMeasuredCopy()) {
    throw new Error("sweep-matters runs on a measured copy only");
  }
  for (const id of defer) {
    recordMatterControl(id, { kind: "defer" });
  }
  const res = await sweepMatters({ only });
  const now = clock();
  const live = readGateMatters();
  const open = live.filter(isOpenMatter);
  const byId = new Map(live.map((m) => [m.id, m]));
  const marks = readMatterDeliveries();
  const selected = only.flatMap((id) => {
    const m = byId.get(id) ?? readMatterByIdIndexed(id);
    return m ? [{ ...m, delivered: marks[id] }] : [];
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
  opts: { limit?: number; moves?: boolean; parallel?: number } = {}
) {
  const picked = opts.moves
    ? readMattersNow(deletionsNow(), (await readPeople()).refOf)
        .filter(
          (m) =>
            (m.state === "open" || m.state === "offered") &&
            m.steps.some((s) => isOwedByHim(s.kind) && !s.ending)
        )
        .map((m) => m.id)
    : ids;
  const only = picked.slice(0, opts.limit ?? picked.length);
  const lanes = Math.min(Math.max(1, opts.parallel ?? 4), only.length);
  const results = await Promise.all(
    Array.from({ length: lanes }, (_, lane) =>
      sweepMatters({
        only: only.filter((_id, i) => i % lanes === lane),
      })
    )
  );
  const applied = results.flatMap((r) => r.applied);
  return {
    closed: [...new Set(applied.filter((m) => m.closedAt).map((m) => m.id))],
    failed: results.flatMap((r) => r.failed),
    lookedAt: only.length,
  };
}
