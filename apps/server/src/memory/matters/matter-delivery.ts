import { existsSync } from "node:fs";
import { join } from "node:path";

import { clock, DAY } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { digest } from "../../core/hash";
import { withSyncLock } from "../../core/lock";
import { PREFERENCE_DEFAULTS } from "../../core/preferences";
import { readPreferences } from "../../core/settings";
import { lap } from "../../core/trace";
import type { MatterNow } from "../../records/matter-event";
import { sourcesOfMatter } from "../../records/matter-event";
import { deletionsNow } from "../corrections/corrections";
import type { Deletions } from "../corrections/deletions";
import { MATTER_LOG, OUT } from "../store/memory-paths";
import { effectOf, instructionsOn, matterOverridesNow } from "./instructions";
import type { InterruptionLevel, MatterOverrides } from "./matter-attention";
import {
  askLookAtOf,
  attentionGateOf,
  changedSinceShownOf,
  interruptsOf,
  withAttentionInstructions,
  workLevelOf,
} from "./matter-attention";
import { isOwedByHim } from "./matter-due";
import { isOpenMatter } from "./matter-events";
import {
  readHiddenClosures,
  readOpenMatters,
  resolveMatterPeople,
} from "./matter-index-reads";
import { matterSubjectOf } from "./matter-subject";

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
export const deliveriesFileOf = (file: string) =>
  file === MATTER_LOG ? MATTER_DELIVERIES : `${file}.deliveries.json`;

/** Deterministic fingerprint of `m`'s sorted primary-first `(ref, at)` source versions. Pure. */
export function sourceVersionsOfMatter(
  m: Pick<MatterNow, "primary" | "sources">
): string {
  const pairs = sourcesOfMatter(m)
    .map((s) => [s.ref, s.at] as const)
    .toSorted(
      ([ak, aa], [bk, ba]) => ak.localeCompare(bk) || aa.localeCompare(ba)
    );
  return digest("sha256", JSON.stringify(pairs), 16);
}

/** Baseline mark when the marks file is missing: treats open matters as delivered now while preserving Later and future snooze. */
export function baselineMarkOf(m: MatterNow, now: Date): DeliveryMark {
  const at =
    typeof m.deferredAt === "string" &&
    m.deferredAt !== "" &&
    (typeof m.reopenedAt !== "string" ||
      m.reopenedAt === "" ||
      m.deferredAt >= m.reopenedAt)
      ? m.deferredAt
      : now.toISOString();
  return {
    at,
    deadline: m.deadline ?? null,
    versions: sourceVersionsOfMatter(m),
  };
}

/** Each matter's latest delivery mark by id; undefined when the file is missing (baseline open matters at now). */
export function readMatterDeliveries(
  file = MATTER_LOG
): Readonly<Partial<Record<string, DeliveryMark>>> | undefined {
  const path = deliveriesFileOf(file);
  if (!existsSync(path)) {
    return undefined;
  }
  return readJson<Partial<Record<string, DeliveryMark>>>(path) ?? {};
}

/** Mark open matters delivered, baselining missing state first to avoid mass re-offers. Reopens invalidate older marks; closed matters receive none. Returns the count marked. */
export function recordMatterDelivered(
  matters: readonly MatterNow[],
  at: string,
  file = MATTER_LOG
): number {
  const path = deliveriesFileOf(file);
  if (matters.length === 0 && existsSync(path)) {
    return 0;
  }
  return withSyncLock(`${path}.lock`, () => {
    const openList = readOpenMatters(deletionsNow(), file);
    const open = new Set(openList.map((m) => m.id));
    const existing = readMatterDeliveries(file);
    const base =
      existing === undefined
        ? Object.fromEntries(
            openList.map((m) => [m.id, baselineMarkOf(m, new Date(at))])
          )
        : Object.fromEntries(
            Object.entries(existing).filter(([id]) => open.has(id))
          );
    const marked = matters.filter((m) => open.has(m.id));
    writeJson(path, {
      ...base,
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

/** Delivery holds: a reopen invalidates older marks; Later and snooze last until a mark reaches their end. */
export function deliveredHoldsOf(
  m: Pick<MatterNow, "deferredAt" | "reopenedAt" | "snoozedUntil">,
  mark: DeliveryMark | undefined
) {
  const at = mark ? Date.parse(mark.at) : Number.NEGATIVE_INFINITY;
  return {
    deferredAt:
      typeof m.deferredAt === "string" &&
      m.deferredAt !== "" &&
      at <= Date.parse(m.deferredAt)
        ? m.deferredAt
        : undefined,
    shown:
      mark &&
      !(
        typeof m.reopenedAt === "string" &&
        m.reopenedAt !== "" &&
        at < Date.parse(m.reopenedAt)
      )
        ? mark
        : undefined,
    snoozedUntil:
      typeof m.snoozedUntil === "string" &&
      m.snoozedUntil !== "" &&
      at < Date.parse(m.snoozedUntil)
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
  level?: InterruptionLevel,
  overrides: MatterOverrides = []
) =>
  attentionGateOf(
    {
      ...withOverridesOf(m, overrides),
      ...deliveredHoldsOf(m, m.delivered),
      evidence:
        m.evidence ?? (m.origin === "inferred" ? "uncertain" : "strong"),
      isAsked:
        m.origin !== "inferred" ||
        effectOf(
          instructionsOn(overrides, matterSubjectOf(m)),
          "interrupt",
          "quiet"
        ) === true,
    },
    hasChangedSinceShown(m),
    now,
    level
  );

export type AskPreferences = Pick<
  typeof PREFERENCE_DEFAULTS,
  "minInterruptImpact"
> & { overrides?: MatterOverrides };

/** When Life looks before an owed step asks him, under `prefs` (`look-1-asked-before-looked`): the sweep's and the waiting list's one rule. Pure. */
export const askLookOf = (
  m: GateMatter,
  { minInterruptImpact, overrides }: AskPreferences = PREFERENCE_DEFAULTS
): number | undefined =>
  askLookAtOf(
    m.steps.flatMap((s) =>
      typeof s.due === "string" &&
      s.due !== "" &&
      isOwedByHim(s.kind ?? "to_do") &&
      !s.ending
        ? [s.due]
        : []
    ),
    // The look before this one counts, though its mark is no activity.
    m.lookedAt !== undefined &&
      Date.parse(m.lookedAt) > Date.parse(m.lastEventAt)
      ? m.lookedAt
      : m.lastEventAt,
    (when) =>
      matterGateOf(m, when, workLevelOf(minInterruptImpact), overrides) !==
      undefined
  );

/** Whether an indexed open matter may interrupt or wake its leased worker. */
export const shouldInterrupt = (
  m: GateMatter,
  now: Date,
  level?: InterruptionLevel,
  overrides: MatterOverrides = []
) => {
  const holds = deliveredHoldsOf(m, m.delivered);
  return interruptsOf(
    isOpenMatter(m),
    m.control === "owner",
    matterGateOf(m, now, level, overrides),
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
  file = MATTER_LOG,
  {
    now = clock(),
    storedMatters = readOpenMatters(d, file),
  }: { now?: Date; storedMatters?: readonly MatterNow[] } = {}
): GateMatter[] {
  lap("open_matters", storedMatters.length);
  const resolve = (people: readonly string[]) => [
    ...new Set(people.map((p) => (refOf ? refOf(p) : p))),
  ];
  const closures = readHiddenClosures(d, file).map((c) => ({
    ...c,
    people: resolve(c.people),
  }));
  lap("hidden_closures", closures.length);
  const marks = readMatterDeliveries(file);
  return storedMatters.map((stored) => {
    const resolved = refOf ? resolveMatterPeople(stored, refOf) : stored;
    const m: GateMatter = {
      ...resolved,
      delivered:
        marks === undefined ? baselineMarkOf(stored, now) : marks[stored.id],
    };
    const made = Date.parse(m.openedAt ?? m.lastEventAt);
    const urgent =
      (m.evidence ?? (m.origin === "inferred" ? "uncertain" : "strong")) ===
        "strong" &&
      m.impact === "high" &&
      typeof m.deadline === "string" &&
      m.deadline !== "";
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
            (s) =>
              typeof s.channel === "string" &&
              s.channel !== "" &&
              c.channels.includes(s.channel)
          )
      );
    return echo ? { ...m, delivery: "private" as const } : m;
  });
}

/** Marks the matters that would interrupt him shown when Agent service is off, so the open requests never re-offers them; how many. */
export function recordShownWithoutAgents(
  now: Date = clock(),
  file = MATTER_LOG,
  matters?: readonly GateMatter[]
): number {
  if (matters === undefined && !existsSync(deliveriesFileOf(file))) {
    return recordMatterDelivered([], now.toISOString(), file);
  }
  const live =
    matters ?? readGateMatters(deletionsNow(), undefined, file, { now });
  const { minInterruptImpact } = readPreferences();
  const overrides = matterOverridesNow(now);
  return recordMatterDelivered(
    live.filter((m) => shouldInterrupt(m, now, minInterruptImpact, overrides)),
    now.toISOString(),
    file
  );
}
