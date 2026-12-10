import { join } from "node:path";
import { clock, DAY } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { withSyncLock } from "../../core/lock";
import { readPreferences } from "../../core/settings";
import { type MatterNow, sourcesOfMatter } from "../../records/matter-event";
import type { Deletions } from "../deletions";
import { matterOverridesNow } from "../instructions";
import { deletionsNow, MATTER_LOG, OUT } from "../memory-files";
import {
  attentionGateOf,
  changedSinceShownOf,
  interruptsOf,
  type MatterOverrides,
  type MinImpact,
  withAttentionInstructions,
} from "./matter-attention";
import { isOpenMatter } from "./matter-events";
import { matterSubjectOf } from "./matter-filter";
import {
  readHiddenClosuresIndexed,
  readOpenMattersIndexed,
} from "./matter-index-reads";
import { sourceVersionsOfMatter } from "./matter-state";

export type { MatterOverrides } from "./matter-attention";

/** Life's mark that it showed him a matter (offered, pushed, or his Later): when, and the deadline and sources shown. */
export interface DeliveryMark {
  at: string;
  deadline: string | null;
  versions: string;
}

/** A matter as the gate reads it: its latest delivery mark beside it (`readGateMatters`). */
export type GateMatter = MatterNow & { delivered: DeliveryMark | undefined };

// Delivery marks are Life's own record of telling him, never memory (#2443): derived state, not rebuildable.
export const MATTER_DELIVERIES = join(OUT, "matter-deliveries.json");
const deliveriesFileOf = (file: string) =>
  file === MATTER_LOG ? MATTER_DELIVERIES : `${file}.deliveries.json`;

/** Each matter's latest delivery mark by id; none when the file is missing or unreadable. */
export const readMatterDeliveries = (
  file = MATTER_LOG
): Readonly<Partial<Record<string, DeliveryMark>>> =>
  readJson<Partial<Record<string, DeliveryMark>>>(deliveriesFileOf(file)) ?? {};

/**
 * Marks `matters` shown to him at `at`, each with its deadline and sources now: the marks file's one writer. Only open
 * matters keep a mark (a reopen makes an older one count as none), so one he closed since it was read gets none. How
 * many it marked.
 */
export function recordMatterDelivered(
  matters: readonly MatterNow[],
  at: string,
  file = MATTER_LOG
): number {
  if (matters.length === 0) {
    return 0;
  }
  const path = deliveriesFileOf(file);
  return withSyncLock(`${path}.lock`, () => {
    const open = new Set(
      readOpenMattersIndexed(deletionsNow(), file).map((m) => m.id)
    );
    const marked = matters.filter((m) => open.has(m.id));
    writeJson(path, {
      ...Object.fromEntries(
        Object.entries(readMatterDeliveries(file)).filter(([id]) =>
          open.has(id)
        )
      ),
      ...Object.fromEntries(
        marked.map((m) => [
          m.id,
          {
            at,
            deadline: m.deadline ?? null,
            versions: sourceVersionsOfMatter(m),
          },
        ])
      ),
    });
    return marked.length;
  });
}

/**
 * `m`'s holds against its delivery mark. Pure. `shown`: the mark, unless older than his last reopen. His Later
 * (`deferredAt`) holds until a mark newer than it; an ended snooze (`snoozedUntil`) brings it back until a mark not
 * older than its end.
 */
export function deliveredHoldsOf(
  m: Pick<MatterNow, "deferredAt" | "reopenedAt" | "snoozedUntil">,
  mark: DeliveryMark | undefined
) {
  const at = mark ? Date.parse(mark.at) : Number.NEGATIVE_INFINITY;
  return {
    deferredAt:
      m.deferredAt && at <= Date.parse(m.deferredAt) ? m.deferredAt : undefined,
    shown:
      mark && !(m.reopenedAt && at < Date.parse(m.reopenedAt))
        ? mark
        : undefined,
    snoozedUntil:
      m.snoozedUntil && at < Date.parse(m.snoozedUntil)
        ? m.snoozedUntil
        : undefined,
  };
}

/** His instructions applied at read, never written back as a reading. */
export const withOverridesOf = (m: MatterNow, overrides: MatterOverrides) =>
  withAttentionInstructions(m, matterSubjectOf(m), overrides);

export const hasChangedSinceShown = (m: GateMatter) =>
  changedSinceShownOf(
    sourceVersionsOfMatter(m),
    deliveredHoldsOf(m, m.delivered).shown,
    m.materialChange,
    m.deadline
  );

/** One matter's hidden/quiet attention gate, its holds read against its delivery mark. */
export const matterGateOf = (
  m: GateMatter,
  now: Date,
  minImpact?: MinImpact,
  overrides: MatterOverrides = []
) =>
  attentionGateOf(
    {
      ...withOverridesOf(m, overrides),
      ...deliveredHoldsOf(m, m.delivered),
      evidence:
        m.evidence ?? (m.origin === "inferred" ? "uncertain" : "strong"),
    },
    hasChangedSinceShown(m),
    now,
    minImpact
  );

/** Whether an indexed open matter may interrupt or wake its leased worker. */
export const shouldInterrupt = (
  m: GateMatter,
  now: Date,
  minImpact?: MinImpact,
  overrides: MatterOverrides = []
) => {
  const holds = deliveredHoldsOf(m, m.delivered);
  return interruptsOf(
    isOpenMatter(m),
    m.control === "owner",
    matterGateOf(m, now, minImpact, overrides),
    holds.deferredAt !== undefined,
    holds.shown !== undefined,
    holds.snoozedUntil !== undefined,
    hasChangedSinceShown(m)
  );
};

/** Open/closing attention facts with their delivery marks, only echoes of truly hidden closures made private. */
export function readGateMatters(
  d: Deletions = deletionsNow(),
  refOf?: (ref: string) => string,
  file = MATTER_LOG
): GateMatter[] {
  const resolve = (people: readonly string[]) => [
    ...new Set(people.map((p) => (refOf ? refOf(p) : p))),
  ];
  const closures = readHiddenClosuresIndexed(d, file).map((c) => ({
    ...c,
    people: resolve(c.people),
  }));
  const marks = readMatterDeliveries(file);
  return readOpenMattersIndexed(d, file).map((stored) => {
    const m = {
      ...stored,
      delivered: marks[stored.id],
      people: resolve(stored.people),
    };
    const made = Date.parse(m.openedAt ?? m.lastEventAt);
    const urgent =
      (m.evidence ?? (m.origin === "inferred" ? "uncertain" : "strong")) ===
        "strong" &&
      m.impact === "high" &&
      !!m.deadline;
    const echo =
      !urgent &&
      closures.some(
        (c) =>
          made > c.closedAt &&
          made <= c.closedAt + 30 * DAY &&
          c.people.length > 0 &&
          m.people.length === c.people.length &&
          m.people.every((p) => c.people.includes(p)) &&
          sourcesOfMatter(m).some(
            (s) => s.channel && c.channels.includes(s.channel)
          )
      );
    return echo ? { ...m, delivery: "private" as const } : m;
  });
}

/** Marks the matters that would interrupt him shown when Desk is off, so the inbox never re-offers them; how many. */
export function recordInboxDelivered(
  now: Date = clock(),
  file = MATTER_LOG,
  matters = readGateMatters(deletionsNow(), undefined, file)
): number {
  const { minInterruptImpact } = readPreferences();
  const overrides = matterOverridesNow(now);
  return recordMatterDelivered(
    matters.filter((m) =>
      shouldInterrupt(m, now, minInterruptImpact, overrides)
    ),
    now.toISOString(),
    file
  );
}
