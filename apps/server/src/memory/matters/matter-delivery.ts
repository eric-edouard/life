import { DAY } from "../../core/clock";
import { log } from "../../core/log";
import { type MatterNow, sourcesOfMatter } from "../../records/matter-event";
import type { Deletions } from "../deletions";
import { deletionsNow, MATTER_LOG } from "../memory-files";
import {
  attentionGateOf,
  changedSinceShownOf,
  interruptsOf,
  type MatterOverrides,
  type MinImpact,
  withAttentionInstructions,
} from "./matter-attention";
import { appendMatterEvent, isOpenMatter } from "./matter-events";
import { matterSubjectOf } from "./matter-filter";
import {
  readHiddenClosuresIndexed,
  readMatterByIdIndexed,
  readOpenMattersIndexed,
} from "./matter-index-reads";
import { sourceVersionsOfMatter } from "./matter-state";

export type { MatterOverrides } from "./matter-attention";

/** His instructions applied at read, never written back as a reading. */
export const withOverridesOf = (m: MatterNow, overrides: MatterOverrides) =>
  withAttentionInstructions(m, matterSubjectOf(m), overrides);

export const hasChangedSinceShown = (m: MatterNow) =>
  changedSinceShownOf(
    sourceVersionsOfMatter(m),
    m.notified,
    m.materialChange,
    m.deadline
  );

/** One matter's hidden/quiet attention gate, independent of its record-based book. */
export const matterGateOf = (
  m: MatterNow,
  now: Date,
  minImpact?: MinImpact,
  overrides: MatterOverrides = []
) =>
  attentionGateOf(
    {
      ...withOverridesOf(m, overrides),
      evidence:
        m.evidence ?? (m.origin === "inferred" ? "uncertain" : "strong"),
    },
    hasChangedSinceShown(m),
    now,
    minImpact
  );

/** Whether an indexed open matter may interrupt or wake its leased worker. */
export const shouldInterrupt = (
  m: MatterNow,
  now: Date,
  minImpact?: MinImpact,
  overrides: MatterOverrides = []
) =>
  interruptsOf(
    isOpenMatter(m),
    m.control === "owner",
    matterGateOf(m, now, minImpact, overrides),
    m.deferredAt !== undefined,
    m.notified !== undefined,
    m.snoozedUntil !== undefined,
    hasChangedSinceShown(m)
  );

/** Open/closing attention facts, with only echoes of truly hidden closures made private. */
export function readGateMatters(
  d: Deletions = deletionsNow(),
  refOf?: (ref: string) => string,
  file = MATTER_LOG
) {
  const resolve = (people: readonly string[]) => [
    ...new Set(people.map((p) => (refOf ? refOf(p) : p))),
  ];
  const closures = readHiddenClosuresIndexed(d, file).map((c) => ({
    ...c,
    people: resolve(c.people),
  }));
  return readOpenMattersIndexed(d, file).map((stored) => {
    const m = { ...stored, people: resolve(stored.people) };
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

/** Narrow delivery mark; a newer control/reading wins over a stale poll, as for the old writer. */
export function appendMatterNotified(
  m: MatterNow,
  at: string,
  file = MATTER_LOG
): boolean {
  const live = readMatterByIdIndexed(m.id, deletionsNow(), file)?.revision ?? 0;
  if (live !== m.revision) {
    log("matter.stale_write", { live, matter: m.id, rev: m.revision + 1 });
    return false;
  }
  return (
    "isWritten" in
    appendMatterEvent(
      {
        at,
        by: "code",
        deadline: m.deadline ?? null,
        kind: "notified",
        matterId: m.id,
        versions: sourceVersionsOfMatter(m),
      },
      { file }
    )
  );
}
