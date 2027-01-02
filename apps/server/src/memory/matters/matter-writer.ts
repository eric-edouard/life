import { newId } from "../../core/hash";
import { appendJsonl } from "../../core/jsonl";
import type { MatterNow } from "../../records/matter-event";
import { MatterEvent } from "../../records/matter-event";
import { deletionsNow } from "../corrections/corrections";
import type { Deletions } from "../corrections/deletions";
import { NO_DELETIONS } from "../corrections/deletions";
import { MATTER_LOG } from "../store/memory-paths";
import type { InstantOf, MatterFold } from "./matter-events";
import {
  emptyMatterFold,
  foldMatterEvents,
  recordInstantsNow,
  uncarriedOpenMattersOf,
} from "./matter-events";
import { isLockBusy, writeOnMatterRows } from "./matter-index";
import { isLettingGoProtected } from "./matter-protection";
import type { FreshRead } from "./matter-support";
import { unsupportedEventOf, withSendersOf } from "./matter-support";

/** One matter's drafts tried on a copy of `state`: what would be appended, what was refused, and the fold after. */
const tryMatterGroup = (
  matterId: string,
  group: readonly MatterEventDraft[],
  state: MatterFold,
  instants: InstantOf,
  d: Deletions,
  opts: AppendEventsOptions
) => {
  const refused: AppendedMatterEvents["refused"] = [];
  const start = state.byId.get(matterId);
  const expected = opts.expectedRevisions?.get(matterId);
  if (expected !== undefined && start?.revision !== expected) {
    return {
      pending: [] as MatterEvent[],
      refused: group.map((draft) => ({ draft, reason: "stale" as const })),
      trial: state,
    };
  }
  const trial: MatterFold = {
    accepted: new Map(state.accepted),
    byId: new Map(state.byId),
    holds: new Map(state.holds),
    refused: [],
  };
  const pending: MatterEvent[] = [];
  for (const draft of group) {
    if (
      typeof draft.opId === "string" &&
      draft.opId !== "" &&
      trial.accepted.get(matterId)?.some((a) => a.opId === draft.opId) === true
    ) {
      continue;
    }
    const before = trial.byId.get(matterId);
    const event = withSendersOf(
      MatterEvent.parse({ ...draft, id: newId("mev") }),
      before
    );
    const bad =
      !before && event.kind !== "opened"
        ? ("no_such_matter" as const)
        : (unsupportedEventOf(event, before, opts.evidence) ??
          (isLettingGoProtected(event, start, before, instants, opts.evidence)
            ? ("protected" as const)
            : undefined));
    if (bad) {
      refused.push({ draft, reason: bad });
      continue;
    }
    const n = trial.refused.length;
    foldMatterEvents(trial, [event], instants, d);
    if (trial.refused.length > n) {
      refused.push({ draft, reason: "not_accepted" });
    } else {
      pending.push(event);
    }
  }
  const after = trial.byId.get(matterId);
  if (
    pending.length > 0 &&
    after &&
    !pending.every((e) => e.by === "owner") &&
    opts.hasLiveLease &&
    uncarriedOpenMattersOf([after], opts.hasLiveLease).length > 0
  ) {
    return {
      pending: [] as MatterEvent[],
      refused: [
        ...refused,
        ...group.map((draft) => ({ draft, reason: "uncarried" as const })),
      ],
      trial: state,
    };
  }
  return { after, pending, refused, trial };
};

const HEX = 16;
const ID_DIGITS = 12;
/** The `n`th made-up event id of a projection that writes nothing: a fold needs ids, never these. */
export const draftEventIdOf = (n: number): string =>
  `mev_${n.toString(HEX).padStart(ID_DIGITS, "0")}`;

export type MatterEventDraft = MatterEvent extends infer E
  ? E extends MatterEvent
    ? Omit<E, "id">
    : never
  : never;

/** Why the writer refused an event. */
export type MatterEventRefusal =
  | "busy"
  | "derived_only"
  | "no_such_matter"
  | "not_accepted"
  | "number_not_in_source"
  /** It would let go of a protected matter without his word or proof (`isLettingGoProtected`). */
  | "protected"
  | "stale"
  | "uncarried"
  | "unverified";

export interface AppendEventsOptions {
  d?: Deletions;
  /** What the run read: a model's event is refused without it. */
  evidence?: ReadonlyMap<string, FreshRead>;
  /** Expected revision per matterId before this batch; mismatches refuse as `stale`. */
  expectedRevisions?: ReadonlyMap<string, number>;
  file?: string;
  /** When supplied, checks that every touched open matter has a carrier (`uncarriedOpenMattersOf`). */
  hasLiveLease?: (matterId: string) => boolean;
  /** Each record's own instant, for tests alone: Life reads `recordInstantsNow`. */
  instantOf?: InstantOf;
}

/** Folds candidate `drafts` onto `existing` in memory without writing disk, returning the projected `MatterNow`. */
export const projectMatterDrafts = (
  existing: MatterNow | undefined,
  drafts: readonly MatterEventDraft[],
  instants: InstantOf = recordInstantsNow()
): MatterNow | undefined => {
  const fold = emptyMatterFold();
  if (existing) {
    fold.byId.set(existing.id, existing);
  }
  const events = drafts.map((d, i) =>
    MatterEvent.parse({ ...d, id: draftEventIdOf(i + 1) })
  );
  foldMatterEvents(fold, events, instants, NO_DELETIONS);
  const id = drafts[0]?.matterId ?? existing?.id;
  return typeof id === "string" && id !== "" ? fold.byId.get(id) : undefined;
};

/** Appends a batch of events in one atomic JSONL write, validated on the touched matters' index rows under the index lock (`writeOnMatterRows`, `batch-folds-once`): checks `expectedRevisions`, `unsupportedEventOf`, fold acceptance, and (when `hasLiveLease` is passed) carried-open (`owner-event-never-refused`). Another process holding the index past the wait refuses every draft as `busy`; ticks retry next tick. */
export function appendMatterEvents(
  drafts: readonly MatterEventDraft[],
  opts: AppendEventsOptions = {}
): AppendedMatterEvents {
  if (drafts.length === 0) {
    return { events: [], matters: new Map(), refused: [] };
  }
  const { file = MATTER_LOG } = opts;
  const d = opts.d ?? deletionsNow();
  const instants = opts.instantOf ?? recordInstantsNow();
  const groups = Map.groupBy(drafts, (x) => x.matterId);
  try {
    return writeOnMatterRows(d, file, groups.keys(), (state) => {
      const events: MatterEvent[] = [];
      const refused: AppendedMatterEvents["refused"] = [];
      const matters = new Map<string, MatterNow>();
      for (const [matterId, group] of groups) {
        const res = tryMatterGroup(matterId, group, state, instants, d, opts);
        refused.push(...res.refused);
        if (!(res.pending.length > 0 && res.after)) {
          continue;
        }
        events.push(...res.pending);
        matters.set(matterId, res.after);
        state.byId.set(matterId, res.after);
        state.accepted = res.trial.accepted;
        state.holds = res.trial.holds;
      }
      if (events.length > 0) {
        appendJsonl(file, MatterEvent, events);
      }
      return { events, matters, refused };
    });
  } catch (error) {
    if (isLockBusy(error)) {
      return {
        events: [],
        matters: new Map(),
        refused: drafts.map((draft) => ({ draft, reason: "busy" as const })),
      };
    }
    throw error;
  }
}

/** What `appendMatterEvents` wrote: its events, the matters they made, and each refused draft with why. */
export interface AppendedMatterEvents {
  events: MatterEvent[];
  matters: Map<string, MatterNow>;
  refused: { draft: MatterEventDraft; reason: MatterEventRefusal }[];
}

/** Appends one event to the matter log via `appendMatterEvents`. */
export const appendMatterEvent = (
  draft: MatterEventDraft,
  opts: AppendEventsOptions = {}
) => {
  const { events, matters, refused } = appendMatterEvents([draft], opts);
  const [event] = events;
  if (!event) {
    return { refused: refused[0]?.reason ?? ("not_accepted" as const) };
  }
  const matter = matters.get(event.matterId);
  if (!matter) {
    throw new Error(`missing matter ${event.matterId}`);
  }
  return {
    event,
    isWritten: true,
    matter,
  };
};
