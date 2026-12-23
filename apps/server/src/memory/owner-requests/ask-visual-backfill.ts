import { join } from "node:path";

import { z } from "zod";

import { clock, MIN } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import type { VisualBody } from "../../wire/answer-blocks";
import { BLOCKS } from "../../wire/answer-blocks";
import type { Ref } from "../refs/refs";
import { lifeRefsOf, parseRef } from "../refs/refs";
import { begin, readsOf } from "../runs/run";
import {
  ASK_VISUAL_PROMPT,
  ASK_VISUALS_DIR,
  askVisualInputHashOf,
  askVisualInputOf,
  isAskVisualBackfillEligible,
  readCachedAskVisualEntry,
  writeCachedAskVisual,
} from "./ask-visual-cache";
import type { SubmittedRequestForOwner } from "./submitted-request-events";
import {
  readOpenSubmittedRequests,
  readSubmittedRequestById,
} from "./submitted-requests";

// Draws open agent requests that carry no visual of their own, as each is written and at host startup (`watch`).
// Writes only to `LIFE_STATE_DIR/visuals/asks/<id>.json` (never holds request locks across inference).

const MAX_PER_PASS = 25;
const CONCURRENCY = 2;
const MAX_CONSECUTIVE_FAILURES = 3;
/** A card that failed this often is left as text until the host restarts or the card changes, never asked every pass. */
const MAX_TRIES = 2;
/** The second try waits this long, so a short provider problem doesn't use up both. */
const RETRY_AFTER = 5 * MIN;
/** A drawing takes about 17 s; one hung call must not hold every later card. */
const TIMEOUT_MS = 3 * MIN;
/** Failures by input hash, since the host started. */
const failures = new Map<string, { at: number; count: number }>();

const mayTry = (inputHash: string, now: Date) => {
  const failed = failures.get(inputHash);
  return (
    !failed ||
    (failed.count < MAX_TRIES && now.getTime() - failed.at >= RETRY_AFTER)
  );
};

const BackfillReply = z.object({
  visual: BLOCKS.visual.body.nullable(),
});

/** Resolves whether a parsed `life:` ref still exists (injected by host callers so `memory-owner-requests` stays below `memory-reads`). */
export type BackfillRefCheck = (ref: Ref) => Promise<{ found: boolean }>;

/** Bare refs already present on the card that are allowed to appear in a backfilled visual's `refs`. */
export function allowedCardRefsOf(
  d: Pick<SubmittedRequestForOwner, "matter" | "subject"> & {
    context?: string;
  }
): string[] {
  const refs = new Set<string>(
    typeof d.context === "string" ? lifeRefsOf(d.context) : []
  );
  if (d.subject !== undefined && d.subject.length > 0) {
    refs.add(d.subject);
  }
  if (d.matter !== undefined && d.matter.length > 0) {
    refs.add(d.matter);
  }
  return [...refs];
}

/** Filters `candidate.refs` to only refs in `allowedBareRefs` that currently resolve via `checkRef`. */
export async function sanitizeBackfilledVisual(
  candidate: VisualBody,
  allowedBareRefs: readonly string[],
  checkRef: BackfillRefCheck
): Promise<VisualBody> {
  const allowed = new Set(allowedBareRefs);
  const verified: string[] = [];
  for (const raw of candidate.refs ?? []) {
    const bare = raw.startsWith("life:") ? raw.slice(5) : raw;
    if (!allowed.has(bare)) {
      continue;
    }
    const parsed = parseRef(bare);
    if ("error" in parsed) {
      continue;
    }
    const found = await checkRef(parsed);
    if (found.found) {
      verified.push(`life:${bare}`);
    }
  }
  return {
    ...candidate,
    ...(verified.length > 0 ? { refs: verified } : { refs: undefined }),
  };
}

/**
 * Generates host-local `visual` caches for open agent requests that lack one (`LIFE_STATE_DIR/visuals/asks/`).
 * Bounded by `MAX_PER_PASS`, `CONCURRENCY`, and `MAX_CONSECUTIVE_FAILURES`; never holds locks across inference.
 */
export async function backfillOpenAskVisuals(
  makeRefCheck: () => BackfillRefCheck,
  dir = ASK_VISUALS_DIR
): Promise<{
  generated: number;
  skipped: number;
  plain: number;
  failed: number;
}> {
  const now = clock();
  const open = readOpenSubmittedRequests(now);
  const todo = open
    .filter(
      (d) =>
        isAskVisualBackfillEligible(d) &&
        readCachedAskVisualEntry(d, dir) === undefined &&
        mayTry(askVisualInputHashOf(d), now)
    )
    .slice(0, MAX_PER_PASS);
  if (todo.length === 0) {
    return { failed: 0, generated: 0, plain: 0, skipped: open.length };
  }

  const run = await begin("ask-visual-backfill", "fast", {});
  const checkRef = makeRefCheck();
  let generated = 0;
  let plain = 0;
  let failed = 0;
  let consecutiveFailures = 0;
  let cursor = 0;

  const worker = async () => {
    while (
      cursor < todo.length &&
      consecutiveFailures < MAX_CONSECUTIVE_FAILURES
    ) {
      const idx = cursor;
      cursor += 1;
      const card = todo[idx];
      if (!card) {
        return;
      }
      const inputHash = askVisualInputHashOf(card);
      const allowedBare = allowedCardRefsOf(card);
      const input = {
        ...askVisualInputOf(card),
        allowedRefs: allowedBare.map((r) => `life:${r}`),
      };
      try {
        const raw = await run.ask({
          dir: join(run.dir, card.id),
          input,
          prompt: ASK_VISUAL_PROMPT,
          reads: readsOf([{ source: "memory", unit: card.id }]),
          timeoutMs: TIMEOUT_MS,
        });
        const reply = BackfillReply.parse(raw);
        consecutiveFailures = 0;
        // Recheck eligibility against current state before publishing (a hand edit or answer may have landed during inference).
        const latest = readSubmittedRequestById(card.id, clock());
        if (
          !latest ||
          latest.state !== "open" ||
          !isAskVisualBackfillEligible(latest) ||
          askVisualInputHashOf(latest) !== inputHash
        ) {
          continue;
        }
        if (reply.visual === null) {
          writeCachedAskVisual(card.id, inputHash, null, clock(), dir);
          plain += 1;
        } else {
          const clean = await sanitizeBackfilledVisual(
            reply.visual,
            allowedBare,
            checkRef
          );
          writeCachedAskVisual(card.id, inputHash, clean, clock(), dir);
          generated += 1;
        }
      } catch (error) {
        failed += 1;
        consecutiveFailures += 1;
        failures.set(inputHash, {
          at: clock().getTime(),
          count: (failures.get(inputHash)?.count ?? 0) + 1,
        });
        log("run.error", {
          ...errorOf(error),
          id: card.id,
          step: "memory.ask-visual-backfill",
        });
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, todo.length) }, () => worker())
  );
  run.end({ failed, generated, plain, total: todo.length });
  return {
    failed,
    generated,
    plain,
    skipped: open.length - todo.length,
  };
}
