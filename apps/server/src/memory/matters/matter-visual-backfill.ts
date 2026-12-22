import { join } from "node:path";

import { z } from "zod";

import { clock } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import type { VisualBody } from "../../wire/answer-blocks";
import { BLOCKS } from "../../wire/answer-blocks";
import { deletionsNow } from "../corrections/corrections";
import { hiddenSourcesNow } from "../corrections/hidden-sources";
import { readPeople } from "../people/read-people";
import { begin, readsOf } from "../runs/run";
import { dayNow } from "../time/zone-store";
import { visibleMatterBookOf } from "./matter-hidden-sources";
import { readMatterById } from "./matter-index-reads";
import {
  allowedMatterRefsOf,
  canPublishMatterVisual,
  isMatterVisualEligible,
  MATTER_VISUAL_PROMPT,
  MATTER_VISUALS_DIR,
  matterVisualInputHashOf,
  matterVisualInputOf,
  readCachedMatterVisualEntry,
  writeCachedMatterVisual,
} from "./matter-visual-cache";
import { readMatterBook } from "./matters";

// Non-blocking host background generator for Matter visual briefings (`LIFE_STATE_DIR/visuals/matters/`).
// Fallow-clean: ref reachability (`canOpenRef`) is injected from `watch.ts` so `memory/matters/` never imports `memory/reads/`.

const MAX_PER_PASS = 25;
const CONCURRENCY = 2;
const MAX_CONSECUTIVE_FAILURES = 3;

const BackfillReply = z.object({
  visual: BLOCKS.visual.body.nullable(),
});

let inFlight = false;

/** Filters `candidate.refs` to only refs in `allowedBareRefs` that pass the injected `canOpenRef` check. */
export async function sanitizeMatterVisual(
  candidate: VisualBody,
  allowedBareRefs: readonly string[],
  canOpenRef: (bareRef: string) => Promise<boolean>
): Promise<VisualBody> {
  const allowed = new Set(allowedBareRefs);
  const verified: string[] = [];
  for (const raw of candidate.refs ?? []) {
    const bare = raw.startsWith("life:") ? raw.slice(5) : raw;
    if (!allowed.has(bare)) {
      continue;
    }
    if (await canOpenRef(bare)) {
      verified.push(`life:${bare}`);
    }
  }
  return {
    ...candidate,
    ...(verified.length > 0 ? { refs: verified } : { refs: undefined }),
  };
}

/**
 * Generates host-local `visual` caches for open, non-trivial Matters whose `inputHash` has no fresh cache entry.
 * Guarded against overlapping runs, never holds memory locks across inference, and rechecks deletions/eligibility before writing.
 */
export async function backfillOpenMatterVisuals({
  canOpenRef,
  dir = MATTER_VISUALS_DIR,
}: {
  canOpenRef: (bareRef: string) => Promise<boolean>;
  dir?: string;
}): Promise<{
  failed: number;
  generated: number;
  plain: number;
  skipped: number;
}> {
  if (inFlight) {
    return { failed: 0, generated: 0, plain: 0, skipped: 0 };
  }
  inFlight = true;
  try {
    const people = await readPeople();
    const visible = visibleMatterBookOf(await readMatterBook(people, dayNow()));
    const gone = deletionsNow().refs;
    const candidates = visible
      .map((view) => ({ stored: readMatterById(view.id), view }))
      .filter(
        ({ stored, view }) =>
          isMatterVisualEligible(stored, view, gone) &&
          readCachedMatterVisualEntry(stored, view, gone, dir) === undefined
      );
    const todo = candidates.slice(0, MAX_PER_PASS);
    if (todo.length === 0) {
      return { failed: 0, generated: 0, plain: 0, skipped: visible.length };
    }

    const run = await begin("matter-visual", "fast", {});
    let generated = 0;
    let plain = 0;
    let failed = 0;
    let consecutiveFailures = 0;
    let cursor = 0;

    const freshVisibleViewOf = async (id: string, hidden: readonly string[]) =>
      visibleMatterBookOf(await readMatterBook(people, dayNow()), hidden).find(
        (m) => m.id === id
      );

    const worker = async () => {
      while (
        cursor < todo.length &&
        consecutiveFailures < MAX_CONSECUTIVE_FAILURES
      ) {
        const idx = cursor;
        cursor += 1;
        const item = todo[idx];
        if (!item) {
          return;
        }
        const matterId = item.view.id;
        // Refresh deletions, hidden sources, stored matter, and projected view immediately before each inference
        // so a deletion while earlier items ran (including a `revised` event's source) can never send stale prose.
        const goneBefore = deletionsNow().refs;
        const hiddenBefore = hiddenSourcesNow();
        const storedBefore = readMatterById(matterId);
        const viewBefore = await freshVisibleViewOf(matterId, hiddenBefore);
        if (
          !viewBefore ||
          !isMatterVisualEligible(
            storedBefore,
            viewBefore,
            goneBefore,
            hiddenBefore
          ) ||
          readCachedMatterVisualEntry(
            storedBefore,
            viewBefore,
            goneBefore,
            dir,
            hiddenBefore
          ) !== undefined
        ) {
          continue;
        }
        const inputHash = matterVisualInputHashOf(
          storedBefore,
          viewBefore,
          goneBefore,
          hiddenBefore
        );
        const allowedBare = allowedMatterRefsOf(
          storedBefore,
          viewBefore,
          goneBefore,
          hiddenBefore
        );
        const input = {
          ...matterVisualInputOf(
            storedBefore,
            viewBefore,
            goneBefore,
            hiddenBefore
          ),
          allowedRefs: allowedBare.map((r) => `life:${r}`),
        };
        try {
          const raw = await run.ask({
            dir: join(run.dir, matterId),
            input,
            prompt: MATTER_VISUAL_PROMPT,
            reads: readsOf([{ source: "memory", unit: matterId }]),
          });
          const reply = BackfillReply.parse(raw);
          consecutiveFailures = 0;
          const clean =
            reply.visual === null
              ? null
              : await sanitizeMatterVisual(
                  reply.visual,
                  allowedBare,
                  canOpenRef
                );
          // Recheck fresh state, projected view, deletions, and hidden sources immediately before writing.
          const goneAfter = deletionsNow().refs;
          const hiddenAfter = hiddenSourcesNow();
          const storedAfter = readMatterById(matterId);
          const viewAfter = await freshVisibleViewOf(matterId, hiddenAfter);
          if (
            !viewAfter ||
            !canPublishMatterVisual(
              storedAfter,
              viewAfter,
              inputHash,
              clean,
              goneAfter,
              hiddenAfter
            )
          ) {
            continue;
          }
          writeCachedMatterVisual(matterId, inputHash, clean, clock(), dir);
          if (clean === null) {
            plain += 1;
          } else {
            generated += 1;
          }
        } catch (error) {
          failed += 1;
          consecutiveFailures += 1;
          log("run.error", {
            ...errorOf(error),
            id: matterId,
            step: "memory.matter-visual",
          });
        }
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, todo.length) }, () => worker())
    );
    await run.end({ failed, generated, plain, total: todo.length });
    return {
      failed,
      generated,
      plain,
      skipped: visible.length - todo.length,
    };
  } finally {
    inFlight = false;
  }
}
