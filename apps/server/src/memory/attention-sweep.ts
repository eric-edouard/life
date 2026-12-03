import { clock, DAY, iso } from "../core/clock";
import { digest } from "../core/hash";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import type { Engine } from "../core/names";
import type { AttentionMatter } from "../records/attention";
import { isPolicyStale, subjectOfMatter } from "./attention-filter";
import {
  type ObserveResult,
  type ObserverAsk,
  type ObserverReaders,
  observeAttention,
} from "./attention-observer";
import {
  ATTENTION_MATTERS,
  appendAttentionMatter,
  readAttentionMatters,
} from "./attention-store";
import { attentionPolicyHash, attentionRulesNow } from "./instructions";
import { deletionsNow } from "./memory-files";
import { readPeople } from "./who";

// Nightly / periodic attention sweep: selects open/offered matters due (`dueAtOf`)
// or whose scoped `policyHash` is stale within the 14-day lookback window, ordered
// deterministically with a per-run cap and per-matter error isolation so one failing matter
// never starves newer due work.

export const MAX_SWEEP_MATTERS = 25;
/** A matter with no `nextCheck` is looked at again within this many days of its last revision, spread by id. */
const UNSCHEDULED_SPREAD_DAYS = 14;
/** How far a rejected inspection pushes the matter's next look. */
const RETRY_AFTER = DAY;

/**
 * When an open matter is next due: its `nextCheck`, else 1 to `UNSCHEDULED_SPREAD_DAYS` days after its last
 * revision, the day fixed by its id so a set of unscheduled matters spreads over the nights instead of
 * waiting forever or all coming due at once.
 */
export function dueAtOf(m: AttentionMatter): number {
  if (m.nextCheck !== null) {
    return Date.parse(m.nextCheck);
  }
  const offset =
    1 +
    (Number.parseInt(digest("sha256", m.id, 8), 16) % UNSCHEDULED_SPREAD_DAYS);
  return Date.parse(m.at) + offset * DAY;
}

/**
 * Pure selector of due open/offered matters:
 * - Includes matters with `dueAtOf(m) <= now` OR `isPolicyStale`.
 * - Orders deterministically: due `nextCheck` matters first (newest due first so a stuck old
 *   matter never starves fresh ones), then policy-stale matters (newest `at` first).
 * - Caps output at `cap` (default `MAX_SWEEP_MATTERS`).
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
  const cap = opts.cap ?? MAX_SWEEP_MATTERS;
  const due: { atMs: number; isNextCheck: boolean; m: AttentionMatter }[] = [];

  for (const m of matters) {
    if (m.state !== "open" && m.state !== "offered") {
      continue;
    }
    const dueAt = dueAtOf(m);
    const isNextCheck = dueAt <= nowMs;
    if (isNextCheck || isPolicyStale(m, opts.now, opts.policyHashFor)) {
      due.push({
        atMs: isNextCheck ? dueAt : Date.parse(m.at),
        isNextCheck,
        m,
      });
    }
  }

  return due
    .toSorted(
      (a, b) =>
        Number(b.isNextCheck) - Number(a.isNextCheck) ||
        b.atMs - a.atMs ||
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
 * so one bad matter never blocks the remaining due matters, and persists validated revisions
 * via single-line `appendAttentionMatter` (never holding `memory-lock.ts` across LLM calls).
 */
/**
 * The revision after an inspection that changed nothing: advances `policyHash` and moves a due matter on, its
 * `nextCheck` cleared on a clean no-op (#1951, its next look then comes from `dueAtOf`) or pushed `RETRY_AFTER`
 * on a rejected one, so a matter the model keeps getting wrong is never due again every night.
 */
function inspectedRevisionOf(
  m: AttentionMatter,
  policyHash: string,
  now: Date,
  isRejected: boolean
): AttentionMatter | undefined {
  const isDue = dueAtOf(m) <= now.getTime();
  if (!(isDue || m.policyHash !== policyHash)) {
    return undefined;
  }
  const nextCheck = isRejected ? iso(now.getTime() + RETRY_AFTER) : null;
  return {
    ...m,
    at: now.toISOString(),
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
  const due = dueAttentionMatters(matters, {
    cap: opts.cap,
    now,
    policyHashFor,
  });

  const applied: AttentionMatter[] = [];
  const failed: string[] = [];
  // The pool as this sweep leaves it: a look at one matter may revise another that comes later.
  const pool = new Map(matters.map((x) => [x.id, x]));
  const record = (next: AttentionMatter) => {
    if (opts.persist !== false) {
      appendAttentionMatter(next, file);
    }
    applied.push(next);
    pool.set(next.id, next);
  };

  for (const queued of due) {
    const m = pool.get(queued.id) ?? queued;
    if (m.rev !== queued.rev) {
      continue; // revised earlier in this sweep: its next look waits for its new nextCheck
    }
    try {
      // biome-ignore lint/performance/noAwaitInLoops: isolated per-matter sweep so one failure never starves the rest
      const res: ObserveResult = await observeAttention(
        { items: [], lookup: [...pool.values()], matters: [m] },
        {
          ask: opts.ask,
          engine: opts.engine,
          now,
          readers: opts.readers,
        }
      );
      for (const next of res.applied) {
        record(next);
      }
      if (res.applied.length === 0) {
        const advanced = inspectedRevisionOf(
          m,
          policyHashFor(m),
          now,
          res.rejected.length > 0
        );
        if (advanced) {
          record(advanced);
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

  return { applied, checked: due.length, failed };
}
