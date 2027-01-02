import { z } from "zod";

import { DAY, MIN } from "../../core/clock";
import { isObject } from "../../core/settings";
import { isoDate, isoDateTime, PersonRef, slug } from "../../records/fields";
import { NextStep } from "../../records/matter";
import type { MatterNow } from "../../records/matter-event";
import {
  MaterialChange,
  MatterDelivery,
  MatterEnding,
  MatterEvidence,
  MatterFollowedFor,
  MatterImpact,
  MatterStepKind,
  MatterWatch,
  RawRef,
  sourcesOfMatter,
} from "../../records/matter-event";
import { MatterId } from "../../wire/matter-id";
import type { MatterBatchItem } from "../matters/matter-candidates";
import { isOwedByHim } from "../matters/matter-due";
import {
  isEligibleForMatterReview,
  isOpenMatter,
  stepOfRef,
} from "../matters/matter-events";
import type { FreshRead } from "../matters/matter-support";
import { isQuoteFound } from "../matters/matter-support";
import type { MatterEventDraft } from "../matters/matter-writer";
import { isSameOpeningOf } from "../replies/reply-matter";
import { MOST_QUOTE } from "./matter-reread";

const MAX_CLOSING_LOOK_DAYS = 30;
export const MAX_LOOK_MS: number = MAX_CLOSING_LOOK_DAYS * DAY;
const MINIMUM_LOOK_MINUTES = 15;
export const MINIMUM_LOOK_MS: number = MINIMUM_LOOK_MINUTES * MIN;
const str = (max: number) => z.string().trim().min(1).max(max);
const goalStr = str(400).transform((s) => s.slice(0, 200));

const MOST_LINE = 200;
const cut = (v: unknown, most: number): unknown =>
  typeof v === "string" ? v.trim().slice(0, most) : v;

/**
 * Strips `waitsOn: null` on a `do` nextStep (`observer-null-waits-on`) and a `pays` that is not `true`, reads a step's
 * word for a wait as the next step's (`observer-wait-by-step-word`), and clamps long text.
 */
const ObserverNextStep = z.preprocess((val) => {
  if (!isObject(val)) {
    return val;
  }
  const obj =
    "pays" in val && val.pays !== true
      ? (({ pays: _, ...rest }) => rest)(val)
      : val;
  const cleaned =
    obj.waitsOn === null && obj.kind === "do"
      ? (({ waitsOn: _, ...rest }) => rest)(obj)
      : obj;
  return {
    ...cleaned,
    ...(cleaned.kind === "waiting_on_someone" && { kind: "wait_event" }),
    text: cut(cleaned.text, MOST_LINE),
  };
}, NextStep);

const cutField = (list: unknown, key: string, most: number): unknown =>
  Array.isArray(list)
    ? list.map((x: unknown) =>
        isObject(x) && key in x ? { ...x, [key]: cut(x[key], most) } : x
      )
    : list;

const withWatchFixed = ({
  since: _,
  ...watch
}: Record<string, unknown>): Record<string, unknown> =>
  "expects" in watch
    ? { ...watch, expects: cut(watch.expects, MOST_LINE) }
    : watch;

/**
 * An action whose only fault is its form, put right rather than refused: a refusal loses the matter. A long quote is
 * cut (its start is still verbatim), long step and watch lines too; `primary` on a `revise` (it never changes) and a
 * watch's `since` (code sets it) are dropped. Case `observer-long-quote-kept`.
 */
const withFormFixed = (raw: unknown): unknown => {
  if (!isObject(raw)) {
    return raw;
  }
  const { primary, ...rest } = raw;
  const { refs, sources, steps, watch } = raw;
  return {
    ...rest,
    ...(primary !== undefined && raw.action !== "revise" ? { primary } : {}),
    ...(refs === undefined
      ? {}
      : { refs: cutField(refs, "quote", MOST_QUOTE) }),
    ...(sources === undefined
      ? {}
      : { sources: cutField(sources, "quote", MOST_QUOTE) }),
    ...(steps === undefined
      ? {}
      : { steps: cutField(steps, "text", MOST_LINE) }),
    ...(isObject(watch) ? { watch: withWatchFixed(watch) } : {}),
  };
};

export const ObserverStep = z.strictObject({
  due: isoDate.optional(),
  ending: MatterEnding.optional(),
  kind: MatterStepKind,
  ref: str(200),
  text: str(200).optional(),
});

const sharedFields = {
  areas: z.array(slug).max(8).optional(),
  benefit: str(240).nullable().optional(),
  body: str(20_000).optional(),
  deadline: isoDateTime.nullable().optional(),
  delayCost: str(240).nullable().optional(),
  delivery: MatterDelivery.optional(),
  evidence: MatterEvidence.optional(),
  followedFor: MatterFollowedFor.optional(),
  goal: goalStr.optional(),
  impact: MatterImpact.optional(),
  /** The standing instruction `followedFor: "instruction"` rests on: checked, never stored. */
  instruction: str(40).optional(),
  materialChange: MaterialChange.optional(),
  matterKey: str(120).optional(),
  nextLook: isoDateTime.nullable().optional(),
  nextStep: ObserverNextStep.optional(),
  people: z.array(PersonRef).max(20).optional(),
  projects: z.array(slug).max(8).optional(),
  steps: z.array(ObserverStep).max(20).optional(),
  title: str(160).optional(),
  unknowns: z.array(str(500)).max(8).optional(),
  watch: MatterWatch.nullable().optional(),
};

export const MOST_REFS = 6;
const refsField = z.array(RawRef).min(1).max(MOST_REFS);
export const ObserverAction = z.preprocess(
  withFormFixed,
  z.discriminatedUnion("action", [
    z.strictObject({
      ...sharedFields,
      action: z.literal("open"),
      evidence: MatterEvidence,
      // `none` opens nothing; left out, the matter opens unjudged, so protected, rather than being lost.
      followedFor: MatterFollowedFor.exclude(["none"]).optional(),
      goal: goalStr,
      impact: MatterImpact,
      matterKey: str(120),
      primary: str(200).optional(),
      sources: refsField,
      title: str(160),
    }),
    z.strictObject({
      ...sharedFields,
      action: z.literal("revise"),
      id: MatterId,
      sources: refsField,
    }),
    z.strictObject({
      action: z.literal("closing"),
      ask: z.literal(true).optional(),
      id: MatterId,
      nextLook: isoDateTime.nullable().optional(),
      refs: refsField,
    }),
    z.strictObject({
      action: z.literal("close"),
      ending: MatterEnding,
      id: MatterId,
      refs: refsField,
    }),
    z.strictObject({
      ...sharedFields,
      action: z.literal("reopen"),
      id: MatterId,
      materialChange: z.enum(["condition_changed", "new_option"]),
      refs: refsField,
    }),
  ])
);
export type ObserverAction = z.infer<typeof ObserverAction>;
export type MutateAction = Extract<
  ObserverAction,
  { action: "open" | "revise" | "reopen" }
>;

/** Why part of an answer was not taken; `parse`: an answer that failed or could not be read, so worth asking again. */
export interface ObserveRejection {
  /** What is wrong with its form, field by field (`invalid_schema`). */
  form?: string;
  id?: string;
  kind: "action" | "parse";
  missing?: string[];
  numbers?: string[];
  reason: string;
}
/** Refused: `instruction` as a reason, with no standing instruction shown in the run behind it. */
export const NO_SUCH_INSTRUCTION = "no_such_instruction";
export type RoundNotes = Map<string, { benefit?: string; delayCost?: string }>;

export interface BuildContext {
  at: string;
  byId: Map<string, MatterNow>;
  /** The standing instructions this run was shown; absent, none. */
  instructionIds?: ReadonlySet<string>;
  items: readonly MatterBatchItem[];
  /** The one matter the night's look is at; absent, no such look. */
  lookedId?: string;
  lookup: readonly MatterNow[];
  nowMs: number;
  policyHashOf: (
    m: Pick<
      MatterNow,
      "id" | "people" | "primary" | "projects" | "sources" | "watch"
    >
  ) => string;
  readInRun: ReadonlyMap<string, FreshRead>;
  roundNotes: RoundNotes;
}

export type BuildOutcome =
  | { drafts: MatterEventDraft[]; matterId: string }
  | { rejection: ObserveRejection };

export const refsOfAction = (a: ObserverAction): RawRef[] =>
  "sources" in a ? a.sources : a.refs;
export const defined = <T extends Record<string, unknown>>(obj: T) =>
  Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));
export const reject = (
  reason: string,
  id?: string,
  extra?: Partial<ObserveRejection>
): { rejection: ObserveRejection } => ({
  rejection: {
    ...(typeof id === "string" && id !== "" ? { id } : {}),
    ...extra,
    kind: "action",
    reason,
  },
});

export function checkSources(
  existing: MatterNow | undefined,
  given: readonly RawRef[],
  readInRun: ReadonlyMap<string, FreshRead>,
  requireFresh: boolean
) {
  const stored = new Map(
    (existing ? sourcesOfMatter(existing) : []).map((s) => [s.ref, s])
  );
  const sources: RawRef[] = [];
  const unread: string[] = [];
  for (const s of given) {
    const read = readInRun.get(s.ref);
    const kept = stored.get(s.ref);
    if (!requireFresh && kept && !read) {
      sources.push(kept);
    } else if (
      !read ||
      (read.record !== "raw" &&
        read.record !== "derived" &&
        !(
          typeof s.quote === "string" &&
          s.quote !== "" &&
          isQuoteFound(s.quote, read)
        ))
    ) {
      unread.push(s.ref);
    } else {
      sources.push(s);
    }
  }
  return { sources, unread };
}

export const sameMatterOf = (
  key: string,
  primaryRef: string,
  matters: Iterable<MatterNow>
) =>
  [...matters]
    .filter((m) => isSameOpeningOf(m, key, primaryRef, isOpenMatter(m)))
    .toSorted(
      (a, b) =>
        Number(isOpenMatter(b)) - Number(isOpenMatter(a)) ||
        b.lastEventAt.localeCompare(a.lastEventAt)
    )[0];

export function stepDraftsOf(
  matterId: string,
  existing: MatterNow | undefined,
  steps: readonly z.infer<typeof ObserverStep>[] | undefined,
  sources: readonly RawRef[],
  at: string,
  goal: string
): MatterEventDraft[] {
  const out: MatterEventDraft[] = [];
  for (const s of steps ?? []) {
    const found = existing ? stepOfRef(existing, s.ref) : undefined;
    if (s.ending) {
      if (found && !found.ending) {
        out.push({
          at,
          by: "model",
          ending: s.ending,
          kind: "step_ended",
          matterId,
          refs: sources.slice(0, 6),
          step: found.id,
        });
      }
      continue;
    }
    if (found) {
      continue;
    }
    const matched = sources.find((r) => r.ref === s.ref);
    out.push({
      at,
      by: "model",
      ...(typeof s.due === "string" && s.due !== "" ? { due: s.due } : {}),
      kind: "step",
      matterId,
      owes: isOwedByHim(s.kind) ? "owner" : "life",
      refs: [
        matched ?? { at, ref: s.ref },
        ...sources.filter((r) => r.ref !== s.ref),
      ].slice(0, 6),
      stepKind: s.kind,
      text: s.text ?? goal.slice(0, 200),
    });
  }
  return out;
}

export function checkReopen(
  a: MutateAction,
  existing: MatterNow | undefined,
  sources: readonly RawRef[]
) {
  if (a.action === "open") {
    return existing && !isEligibleForMatterReview(existing)
      ? reject("reopen_guard", existing.id)
      : undefined;
  }
  if (a.action !== "reopen" || !existing) {
    return undefined;
  }
  if (isEligibleForMatterReview(existing)) {
    return reject("already_open", existing.id);
  }
  const closedAt = Date.parse(existing.closed?.at ?? existing.lastEventAt);
  if (!sources.some((s) => Date.parse(s.at) > closedAt)) {
    return reject("no_newer_source", existing.id);
  }
  return existing.closed?.ending === "done" &&
    a.materialChange !== "condition_changed"
    ? reject("reopen_guard", existing.id)
    : undefined;
}
