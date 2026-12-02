import { clock } from "../core/clock";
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

// Nightly / periodic attention sweep: selects open/offered matters whose `nextCheck <= now`
// or whose scoped `policyHash` is stale within the 14-day lookback window, ordered
// deterministically with a per-run cap and per-matter error isolation so one failing matter
// never starves newer due work.

export const MAX_SWEEP_MATTERS = 25;

/**
 * Pure selector of due open/offered matters:
 * - Includes matters with `nextCheck !== null && Date.parse(nextCheck) <= now` OR `isPolicyStale`.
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
    const isNextCheck =
      m.nextCheck !== null && Date.parse(m.nextCheck) <= nowMs;
    if (isNextCheck || isPolicyStale(m, opts.now, opts.policyHashFor)) {
      due.push({
        atMs:
          isNextCheck && m.nextCheck
            ? Date.parse(m.nextCheck)
            : Date.parse(m.at),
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
/** Advances `policyHash` and clears due `nextCheck` on a clean no-op inspection (#1951). */
function cleanNoOpRevision(
  m: AttentionMatter,
  policyHash: string,
  now: Date
): AttentionMatter | undefined {
  const clearCheck =
    m.nextCheck !== null && Date.parse(m.nextCheck) <= now.getTime();
  if (!(clearCheck || m.policyHash !== policyHash)) {
    return undefined;
  }
  return {
    ...m,
    at: now.toISOString(),
    nextCheck: clearCheck ? null : m.nextCheck,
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
  const record = (next: AttentionMatter) => {
    if (opts.persist !== false) {
      appendAttentionMatter(next, file);
    }
    applied.push(next);
  };

  for (const m of due) {
    try {
      // biome-ignore lint/performance/noAwaitInLoops: isolated per-matter sweep so one failure never starves the rest
      const res: ObserveResult = await observeAttention(
        { items: [], matters: [m] },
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
      if (res.applied.length === 0 && res.rejected.length === 0) {
        const advanced = cleanNoOpRevision(m, policyHashFor(m), now);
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
