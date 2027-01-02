import { clock, isMeasuredCopy } from "../../core/clock";
import { writeJson } from "../../core/files";
import { deletionsNow } from "../../memory/corrections/corrections";
import { recordMatterControl } from "../../memory/matters/matter-controls";
import type { GateMatter } from "../../memory/matters/matter-delivery";
import {
  readGateMatters,
  shouldInterrupt,
} from "../../memory/matters/matter-delivery";
import { isOwedByHim } from "../../memory/matters/matter-direct";
import { isOpenMatter } from "../../memory/matters/matter-events";
import {
  readMatterById,
  readOpenMatters,
} from "../../memory/matters/matter-index-reads";
import type { ObserverReaders } from "../../memory/observer/matter-sweep";
import { sweepMatters } from "../../memory/observer/matter-sweep";

// The memory CLI's matter looks (`bun life memory look-at`, `sweep-matters`): the sweep run by hand, on his Mac or a
// measured copy.

/** Looks he or a bench asked for never wait on the subscription's reserve. */
export const asked = () => Promise.resolve(true);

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
  const res = await sweepMatters({ mayStart: asked, only, readers });
  const now = clock();
  const live = readGateMatters();
  const open = live.filter(isOpenMatter);
  const byId = new Map(live.map((m) => [m.id, m]));
  const selected: GateMatter[] = only.flatMap((id) => {
    const g = byId.get(id);
    if (g) {
      return [g];
    }
    const m = readMatterById(id);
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
    openWithoutNextLook: open.filter((m) => {
      const next = m.nextLook ?? m.watch?.until;
      return next === undefined || next === "";
    }).length,
  });
  return { failed: res.failed.length };
}

/** Look now at the requested matters, or all open owner steps including quiet ones. */
export async function lookAt(
  ids: readonly string[],
  opts: { limit?: number; moves?: boolean; parallel?: number } = {},
  readers?: ObserverReaders
) {
  const picked =
    opts.moves === true
      ? readOpenMatters(deletionsNow())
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
      sweepMatters({
        mayStart: asked,
        only: only.filter((_m, i) => i % lanes === l),
        readers,
      })
    )
  );
  const applied = results.flatMap((r) => r.applied);
  return {
    closed: [...new Set(applied.filter((m) => m.closed).map((m) => m.id))],
    failed: results.flatMap((r) => r.failed),
    lookedAt: only.length,
  };
}
