import "./only-in-tests";
import { existsSync } from "node:fs";

import type { z } from "zod";

import { writeJson } from "../core/files";
import { newId } from "../core/hash";
import { appendJsonl, readAppended } from "../core/jsonl";
import { deletionsNow } from "../memory/corrections/corrections";
import type { Deletions } from "../memory/corrections/deletions";
import { NO_DELETIONS } from "../memory/corrections/deletions";
import type {
  DeliveryMark,
  GateMatter,
} from "../memory/matters/matter-delivery";
import {
  deliveriesFileOf,
  readMatterDeliveries,
} from "../memory/matters/matter-delivery";
import type { InstantOf } from "../memory/matters/matter-events";
import {
  projectMatterEvents,
  recordInstantsNow,
} from "../memory/matters/matter-events";
import { readMatterById } from "../memory/matters/matter-index-reads";
import { MATTER_LOG } from "../memory/store/memory-paths";
import type { NextStep } from "../records/matter";
import type {
  MaterialChange,
  MatterControlAxis,
  MatterDelivery,
  MatterEnding,
  MatterEvidence,
  MatterFeedback,
  MatterFollowedFor,
  MatterImpact,
  MatterNow,
  MatterOrigin,
  MatterStepKind,
  MatterWatch,
  RawRef,
} from "../records/matter-event";
import { MatterEvent } from "../records/matter-event";

export interface MatterStepSeed {
  askAgainAt?: string;
  due?: string;
  ending?: MatterEnding;
  kind?: MatterStepKind;
  owes?: "owner" | "life";
  ref: string;
  refs?: RawRef[];
  text?: string;
}

/** Tests only: declarative event-native fixture describing one matter's events in `matter-log.jsonl`. */
export interface MatterSeed {
  areas?: string[];
  askAgainAt?: string | null;
  at?: string;
  body?: string;
  closed?: {
    at?: string;
    by?: "owner" | "model" | "code";
    ending: MatterEnding;
    refs?: RawRef[];
    why?: "junked";
  };
  closingRefs?: RawRef[];
  control?: MatterControlAxis;
  deadline?: string | null;
  deferredAt?: string;
  delivered?: DeliveryMark;
  delivery?: MatterDelivery;
  dismissedAt?: string;
  evidence?: MatterEvidence;
  feedback?: MatterFeedback | null;
  followedFor?: MatterFollowedFor;
  goal?: string;
  heldSince?: string;
  id: string;
  impact?: MatterImpact;
  materialChange?: MaterialChange;
  matterKey?: string;
  mergedInto?: string;
  nextLook?: string | null;
  nextStep?: NextStep;
  origin?: z.infer<typeof MatterOrigin>;
  people?: string[];
  policyHash?: string;
  primary?: RawRef;
  projects?: string[];
  rejectedClosures?: string[];
  snoozedUntil?: string | null;
  sources?: RawRef[];
  steps?: MatterStepSeed[];
  title?: string;
  unknowns?: string[];
  watch?: MatterWatch & { since?: string };
}

const DEFAULT_AT = "2026-12-01T10:00:00.000Z";

type PushEvent = (draft: object) => void;

function appendStepEvents(
  seed: MatterSeed,
  at: string,
  goal: string,
  push: PushEvent
) {
  const toEnd: { ending: MatterEnding; step: string }[] = [];
  for (const s of seed.steps ?? []) {
    const stepId = newId("mev");
    push({
      ...(s.askAgainAt ? { askAgainAt: s.askAgainAt } : {}),
      ...(s.due ? { due: s.due } : {}),
      id: stepId,
      kind: "step",
      owes: s.owes ?? (s.kind === "waiting_on_someone" ? "life" : "owner"),
      refs: s.refs ?? [{ at, ref: s.ref }],
      stepKind: s.kind ?? "to_do",
      text: s.text ?? goal.slice(0, 200),
    });
    if (s.ending) {
      toEnd.push({ ending: s.ending, step: stepId });
    }
  }
  // Emit all `step` events before any `step_ended` so ending one step while another is open never fold-closes early.
  for (const end of toEnd) {
    push({ ending: end.ending, kind: "step_ended", refs: [], step: end.step });
  }
}

function appendControlEvents(seed: MatterSeed, at: string, push: PushEvent) {
  if (seed.control === "owner" || seed.heldSince) {
    push({ action: "take", at: seed.heldSince ?? at, kind: "control" });
  }
  if (seed.snoozedUntil) {
    push({ action: "snooze", kind: "control", until: seed.snoozedUntil });
  }
  if (seed.deferredAt) {
    push({ action: "defer", at: seed.deferredAt, kind: "control" });
  }
  if (seed.dismissedAt) {
    push({ action: "dismissed", at: seed.dismissedAt, kind: "control" });
  }
  if (seed.feedback !== undefined && seed.feedback !== null) {
    push({ action: "feedback", feedback: seed.feedback, kind: "control" });
  }
  if (seed.rejectedClosures?.length) {
    push({
      action: "reject_close",
      kind: "control",
      rejectedRefs: seed.rejectedClosures,
    });
  }
}

function appendLifecycleEvents(seed: MatterSeed, at: string, push: PushEvent) {
  if (seed.closingRefs?.length) {
    push({ by: "model", kind: "closing", refs: seed.closingRefs });
  }
  if (seed.closed) {
    push({
      at: seed.closed.at ?? at,
      by: seed.closed.by ?? "owner",
      ending: seed.closed.ending,
      kind: "closed",
      refs: seed.closed.refs ?? [],
      ...(seed.closed.why ? { why: seed.closed.why } : {}),
    });
  }
  if (seed.mergedInto) {
    push({ into: seed.mergedInto, kind: "merged_into" });
  }
}

function appendOpened(
  seed: MatterSeed,
  primary: RawRef,
  goal: string,
  push: PushEvent
) {
  push({
    ...(seed.askAgainAt === undefined ? {} : { askAgainAt: seed.askAgainAt }),
    ...(seed.body ? { body: seed.body } : {}),
    by: seed.origin === "inferred" ? "model" : "owner",
    deadline: seed.deadline ?? null,
    delivery: seed.delivery ?? "offer",
    evidence: seed.evidence ?? "strong",
    ...(seed.followedFor ? { followedFor: seed.followedFor } : {}),
    goal,
    impact: seed.impact ?? "medium",
    kind: "opened",
    materialChange: seed.materialChange ?? "none",
    matterKey: seed.matterKey ?? `matter:${seed.id}`,
    ...(seed.nextLook === undefined ? {} : { nextLook: seed.nextLook }),
    origin: seed.origin ?? "ask",
    people: seed.people ?? [],
    policyHash: seed.policyHash ?? "0".repeat(16),
    primary,
    projects: seed.projects ?? [],
    title: seed.title ?? goal.slice(0, 160),
  });
}

function appendRevised(seed: MatterSeed, primary: RawRef, push: PushEvent) {
  const extraSources = seed.sources ?? [primary];
  const hasOtherSource =
    extraSources.length > 1 ||
    (extraSources.length === 1 && extraSources[0]?.ref !== primary.ref);
  const needsRevised =
    hasOtherSource ||
    Boolean(seed.nextStep || seed.areas?.length || seed.unknowns?.length);
  if (needsRevised && extraSources.length > 0) {
    push({
      ...(seed.areas?.length ? { areas: seed.areas } : {}),
      by: "model",
      kind: "revised",
      ...(seed.nextStep ? { nextStep: seed.nextStep } : {}),
      refs: extraSources.slice(0, 6),
      ...(seed.unknowns?.length ? { unknowns: seed.unknowns } : {}),
    });
  }
}

/** Tests only: builds valid `MatterEvent` lines for `seed`. */
export function eventsOfSeed(seed: MatterSeed): MatterEvent[] {
  const at = seed.at ?? DEFAULT_AT;
  const primary: RawRef = seed.primary ??
    seed.sources?.[0] ?? { at, ref: `msg:whatsapp|${seed.id}` };
  const goal = seed.goal ?? seed.title ?? "Handle the matter";
  const events: MatterEvent[] = [];
  const push: PushEvent = (draft) => {
    events.push(
      MatterEvent.parse({
        at,
        by: "owner",
        id: newId("mev"),
        matterId: seed.id,
        ...draft,
      })
    );
  };
  appendOpened(seed, primary, goal, push);
  appendRevised(seed, primary, push);
  appendStepEvents(seed, at, goal, push);
  if (seed.watch) {
    const { since, ...watch } = seed.watch;
    push({ at: since ?? at, kind: "watch", watch });
  }
  appendControlEvents(seed, at, push);
  appendLifecycleEvents(seed, at, push);
  return events;
}

const foldEventsForTest = (
  events: readonly MatterEvent[],
  instants: InstantOf,
  d: Deletions
): ReturnType<typeof projectMatterEvents> =>
  projectMatterEvents(events, instants, d);

/** Tests only: folds `seed`'s events in memory into a `MatterNow`, with no disk writes. */
export function matterNowFixture(seed: MatterSeed): MatterNow {
  const { matters } = foldEventsForTest(
    eventsOfSeed(seed),
    recordInstantsNow(),
    NO_DELETIONS
  );
  const now = matters.find((m) => m.id === seed.id);
  if (!now) {
    throw new Error(`matterNowFixture: ${seed.id} failed to project`);
  }
  return now;
}

/** Tests only: builds an in-memory `GateMatter` with its optional delivery mark. */
export const gateMatterFixture = (seed: MatterSeed): GateMatter => ({
  ...matterNowFixture(seed),
  delivered: seed.delivered,
});

/**
 * Tests only: appends `seeds` into `file` as clean `MatterEvent`s, initializes an empty delivery-marks file when none
 * exists (writing any `seed.delivered` marks into it), and reads each back through the matter index.
 */
export function seedMatterEvents(
  seeds: readonly MatterSeed[],
  file = MATTER_LOG
): MatterNow[] {
  const deliveriesPath = deliveriesFileOf(file);
  if (!existsSync(deliveriesPath)) {
    writeJson(deliveriesPath, {});
  }
  const allEvents = seeds.flatMap(eventsOfSeed);
  if (allEvents.length > 0) {
    appendJsonl(file, MatterEvent, allEvents);
  }
  const withMarks = seeds.filter((s) => s.delivered !== undefined);
  if (withMarks.length > 0) {
    const existing = readMatterDeliveries(file) ?? {};
    writeJson(deliveriesPath, {
      ...existing,
      ...Object.fromEntries(withMarks.map((s) => [s.id, s.delivered])),
    });
  }
  const d = deletionsNow();
  return seeds.map((s) => {
    const now = readMatterById(s.id, d, file);
    if (!now) {
      throw new Error(`seedMatterEvents: ${s.id} not in index`);
    }
    return now;
  });
}

/** Tests only: projects a matter log file or event array in log order without the SQLite matter index. */
export const projectMatterLog = (
  d: Deletions = deletionsNow(),
  instants: InstantOf = recordInstantsNow(),
  source: string | readonly MatterEvent[] = MATTER_LOG
) => {
  const events =
    typeof source === "string"
      ? readAppended(
          source,
          MatterEvent,
          (): MatterEvent[] => [],
          (all, e) => {
            all.push(e);
          }
        )
      : source;
  return foldEventsForTest(events, instants, d);
};
