import { clock, DAY, isMeasuredCopy, iso } from "../core/clock";
import { writeJson } from "../core/files";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import type { Engine } from "../core/names";
import type { AttentionMatter } from "../records/attention";
import { isAttentionMoveHidden } from "./attention-book";
import { recordAttentionControl } from "./attention-controls";
import { isPolicyStale, subjectOfMatter } from "./attention-filter";
import {
  defaultObserverReaders,
  type ObserveResult,
  type ObserverAsk,
  type ObserverReaders,
  observeAttention,
} from "./attention-observer";
import {
  recheckOf,
  resolveAttentionPeople,
  shouldInterrupt,
} from "./attention-state";
import {
  appendAllUnlessMoved,
  findAttentionMatter,
  readAttentionMatters,
  readAttentionMattersForGate,
} from "./attention-store";
import { attentionPolicyHash, attentionRulesNow } from "./instructions";
import { isOwedByHim } from "./matter-read";
import { ATTENTION_MATTERS, deletionsNow } from "./memory-files";
import { ASK_WITHIN_DAYS } from "./opening-part";
import { readPeople } from "./who";

// Nightly / periodic attention sweep: selects open/offered matters, then held (`ending_unconfirmed`) ones, due (`dueAtOf`)
// or whose scoped `policyHash` is stale within the 14-day lookback window, oldest due first, with a per-night cap
// set from the due count and per-matter error isolation, so every due matter is looked at within `SWEEP_NIGHTS`.

/** The fewest matters one night looks at. */
export const MIN_SWEEP_MATTERS = 25;
/** Nights within which every matter due tonight is looked at: the cap grows with the due count to keep it. */
export const SWEEP_NIGHTS = 7;
/** How far a rejected inspection pushes the matter's next look. */
const RETRY_AFTER = DAY;

/**
 * When the observer looks before a step he owes starts asking him (`askOfStep`, case look-1-asked-before-looked): the
 * earliest open step's ask day still after the matter's version, as the UTC midnight before it (ahead of his night in
 * every zone), never while its card is hidden then. A look moves `at` past it, so it pulls once. Pure.
 */
export function askLookOf(m: AttentionMatter): number | undefined {
  const atMs = Date.parse(m.at);
  const looks = m.steps.flatMap((s) => {
    if (!(s.due && isOwedByHim(s.kind)) || s.ending) {
      return [];
    }
    const look = Date.parse(s.due) - (ASK_WITHIN_DAYS + 1) * DAY;
    return look > atMs && !isAttentionMoveHidden(m, new Date(look))
      ? [look]
      : [];
  });
  return looks.length > 0 ? Math.min(...looks) : undefined;
}

/** When an open matter is next due: its `nextCheck` (else, a version stored before every open one carried one, its private recheck), or sooner the look before a step asks him (`askLookOf`). */
export const dueAtOf = (m: AttentionMatter) =>
  Math.min(
    Date.parse(m.nextCheck ?? recheckOf(m)),
    askLookOf(m) ?? Number.POSITIVE_INFINITY
  );

/** Whether the sweep looks at `m`: open, offered, or held `ending_unconfirmed` (the observer confirms, reopens, lets it lapse or asks him). */
const isWatched = (m: AttentionMatter) =>
  m.state === "open" ||
  m.state === "offered" ||
  m.state === "ending_unconfirmed";

/**
 * Pure selector of due watched matters (`isWatched`):
 * - Includes matters with `dueAtOf(m) <= now` OR `isPolicyStale`.
 * - Orders deterministically: a look before a step asks him first (`askLookOf`, never starved by the cap), then the
 *   open ones before the held ones, then due `nextCheck` matters, oldest due first (a look moves a matter's next check
 *   on, a rejected one by `RETRY_AFTER`, so none starves), then policy-stale matters (oldest `at` first). A look that
 *   throws moves nothing: that matter keeps its place and its one slot.
 * - Caps output at `cap`, by default the due count over `SWEEP_NIGHTS`, never under `MIN_SWEEP_MATTERS`.
 */
export function dueAttentionMatters(
  matters: readonly AttentionMatter[],
  opts: {
    cap?: number;
    now: Date;
    policyHashFor: (m: AttentionMatter) => string;
  }
): AttentionMatter[] {
  const nowMs = opts.now.getTime();
  const due: {
    atMs: number;
    isAskLook: boolean;
    isNextCheck: boolean;
    m: AttentionMatter;
  }[] = [];

  for (const m of matters) {
    if (!isWatched(m)) {
      continue;
    }
    const dueAt = dueAtOf(m);
    const isNextCheck = dueAt <= nowMs;
    if (isNextCheck || isPolicyStale(m, opts.now, opts.policyHashFor)) {
      due.push({
        atMs: isNextCheck ? dueAt : Date.parse(m.at),
        isAskLook: (askLookOf(m) ?? Number.POSITIVE_INFINITY) <= nowMs,
        isNextCheck,
        m,
      });
    }
  }

  const cap =
    opts.cap ??
    Math.max(MIN_SWEEP_MATTERS, Math.ceil(due.length / SWEEP_NIGHTS));
  return due
    .toSorted(
      (a, b) =>
        Number(b.isAskLook) - Number(a.isAskLook) ||
        Number(a.m.state === "ending_unconfirmed") -
          Number(b.m.state === "ending_unconfirmed") ||
        Number(b.isNextCheck) - Number(a.isNextCheck) ||
        a.atMs - b.atMs ||
        a.m.id.localeCompare(b.m.id)
    )
    .slice(0, cap)
    .map((x) => x.m);
}

export interface SweepResult {
  applied: AttentionMatter[];
  checked: number;
  failed: string[];
}

/**
 * Runs a bounded periodic sweep over due attention matters, isolating per-matter failures
 * so one bad matter never blocks the remaining due matters, and persists validated versions
 * via single-line `appendAllUnlessMoved` (never holding `memory-lock.ts` across LLM calls).
 */
/**
 * The version after an inspection that changed nothing: advances `policyHash` and moves a due matter on, its
 * `nextCheck` its next private recheck on a clean no-op (#1951; never itself a reason to interrupt) or pushed
 * `RETRY_AFTER` on a rejected one, so a matter the model keeps getting wrong is never due again every night.
 */
function inspectedVersionOf(
  m: AttentionMatter,
  policyHash: string,
  now: Date,
  isRejected: boolean
): AttentionMatter | undefined {
  const isDue = dueAtOf(m) <= now.getTime();
  if (!(isDue || m.policyHash !== policyHash)) {
    return undefined;
  }
  const at = now.toISOString();
  // His snooze still holds: a look never brings it back before he asked.
  const isSnoozed =
    m.snoozedUntil !== null && Date.parse(m.snoozedUntil) > now.getTime();
  const afterLook = isRejected
    ? iso(now.getTime() + RETRY_AFTER)
    : recheckOf({ at, id: m.id });
  const nextCheck = isSnoozed ? m.snoozedUntil : afterLook;
  return {
    ...m,
    at,
    nextCheck: isDue ? nextCheck : m.nextCheck,
    policyHash,
    rev: m.rev + 1,
  };
}

export async function sweepAttentionMatters(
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
  const file = opts.file ?? ATTENTION_MATTERS;
  const refOf = opts.refOf ?? (await readPeople()).refOf;
  const matters = readAttentionMatters(deletionsNow(), refOf, file);
  const rules = attentionRulesNow(now);
  const policyHashFor = (m: AttentionMatter) =>
    attentionPolicyHash(subjectOfMatter(m), rules);
  const { only } = opts;
  const due = only
    ? matters.filter((m) => only.includes(m.id) && isWatched(m))
    : dueAttentionMatters(matters, {
        cap: opts.cap,
        now,
        policyHashFor,
      });

  const applied: AttentionMatter[] = [];
  const failed: string[] = [];
  const inspected = new Set<string>();
  // The pool as this sweep leaves it: a look at one matter may revise another that comes later.
  const pool = new Map(matters.map((x) => [x.id, x]));
  // A stale write (he acted during the look) is dropped with every later version of its matter, the pool holding the
  // matter as he left it: it is looked at again at its next check.
  const record = (revs: readonly AttentionMatter[]) => {
    const written =
      opts.persist === false ? revs : appendAllUnlessMoved(revs, file);
    for (const next of written) {
      applied.push(next);
      pool.set(next.id, next);
    }
    // The written ones are stored copies (renumbered past any hidden version): on a drop, each matter as it now stands.
    if (written.length < revs.length) {
      for (const id of new Set(revs.map((r) => r.id))) {
        const live = findAttentionMatter(id, file);
        if (live) {
          pool.set(live.id, resolveAttentionPeople(live, refOf));
        }
      }
    }
  };

  // One set of readers for the sweep: the matter book is read once, not once per matter.
  const readers = opts.readers ?? defaultObserverReaders(now);
  for (const queued of due) {
    const m = pool.get(queued.id) ?? queued;
    const lookedAt = only ? { ...m, nextCheck: now.toISOString() } : m;
    if (m.rev !== queued.rev) {
      continue; // revised earlier in this sweep: its next look waits for its new nextCheck
    }
    try {
      // biome-ignore lint/performance/noAwaitInLoops: isolated per-matter sweep so one failure never starves the rest
      const res: ObserveResult = await observeAttention(
        { items: [], lookup: [...pool.values()], matters: [lookedAt] },
        {
          ask: opts.ask,
          engine: opts.engine,
          now,
          readers,
        }
      );
      inspected.add(m.id);
      record(res.applied);
      if (res.applied.length === 0) {
        const advanced = inspectedVersionOf(
          lookedAt,
          policyHashFor(m),
          now,
          res.rejected.length > 0
        );
        if (advanced) {
          record([advanced]);
        }
      }
    } catch (e) {
      failed.push(m.id);
      log("run.error", {
        ...errorOf(e),
        matter: m.id,
        step: "attention.sweep",
      });
    }
  }

  // One line on success too, so a quiet night and a missing sweep differ.
  log("attention.sweep", {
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
 * wait, next check, deferral and whether it would interrupt now), with the open matters still lacking a next check.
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
    recordAttentionControl(id, { kind: "defer" });
  }
  const res = await sweepAttentionMatters({ only });
  const now = clock();
  const live = readAttentionMattersForGate();
  const open = live.filter((m) => m.state === "open" || m.state === "offered");
  writeJson(out, {
    matters: live
      .filter((m) => only.includes(m.id))
      .map((m) => ({
        closingRefs: m.closingRefs ?? [],
        deferredAt: m.deferredAt ?? null,
        id: m.id,
        interrupts: shouldInterrupt(m, now),
        nextCheck: m.nextCheck,
        state: m.state,
        wait: m.wait ?? null,
      })),
    open: open.length,
    openWithoutNextCheck: open.filter((m) => m.nextCheck === null).length,
  });
  return { failed: res.failed.length };
}
