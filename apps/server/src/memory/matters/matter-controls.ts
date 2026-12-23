import { clock } from "../../core/clock";
import { log } from "../../core/log";
import { notDone, Refused } from "../../core/refused";
import { InstructionId } from "../../records/fields";
import type { MatterControl, MatterNow } from "../../records/matter-event";
import { backendPrefix, canRestoreTodoItems } from "../../todo-list/backend";
import {
  isTickedOrRemoved,
  todoItemsOf,
} from "../../todo-list/todo-items-from-ledger";
import { deletionsNow, readCorrections } from "../corrections/corrections";
import { reopenedAtOf } from "../corrections/status-folds";
import { readLedger } from "../ledger/read-ledger";
import { isDerivedRefOf } from "../refs/refs";
import { MATTER_LOG } from "../store/memory-paths";
import type { InstructionMatterOps } from "./apply-instruction";
import { recordMatterDelivered } from "./matter-delivery";
import {
  isActionableStepKind,
  isClosingMatter,
  isOpenMatter,
  stepOfRef,
} from "./matter-events";
import {
  readMatterById,
  readMatterWithEvents,
  readOpenMatters,
} from "./matter-index-reads";
import { isLedgerRef } from "./matter-protection";
import type { MatterEventDraft } from "./matter-writer";
import { appendMatterEvents } from "./matter-writer";
import type { IsMoveEndBack, MoveEnded } from "./move-ended";
import { itemsToReopenOf } from "./move-ended";

// His controls on a matter (handled, dismiss, snooze, defer, take, hand back, feedback, reopen, a step's ending and his
// Undo of it), each his own events in the matter log (#2443, E2b-2), `said` his words when he gave some.

interface MatterControlResult {
  eventId?: string;
  isWritten: boolean;
  now: MatterNow;
}

/** One event as `appendMatterEvents` takes it, his unless it names code (`by`), Life stamping when and which matter. */
type Draft = Record<string, unknown>;

/**
 * Writes `drafts` on `matterId` in order, `said` on his own; whether one of his was accepted (`isWritten`), and the
 * matter as it then stands.
 */
function appendHis(
  matterId: string,
  drafts: readonly Draft[],
  o: {
    at: string;
    file: string;
    said?: string;
  }
) {
  const words = o.said?.trim();
  const said = words && words.length <= 2000 ? { said: words } : {};
  const { events, matters, refused } = appendMatterEvents(
    drafts.map(
      (draft) =>
        ({
          at: o.at,
          by: "owner",
          matterId,
          ...(draft.by ? {} : said),
          ...draft,
        }) as MatterEventDraft
    ),
    { file: o.file }
  );
  // Another process held the matter index past the wait: his tap did nothing, and he hears it.
  if (refused.some((r) => r.reason === "busy")) {
    throw notDone("the matter is busy: try again in a moment.");
  }
  return {
    eventId: events.at(-1)?.id,
    isWritten: events.some((e) => e.by === "owner"),
    matter: matters.get(matterId),
  };
}

/** His control on `current` as his events: his reopen rejects its closure. */
function eventsOfControl(
  current: MatterNow,
  control: MatterControl,
  at: string
): Draft[] {
  switch (control.kind) {
    case "handled":
      return [{ ending: "done", kind: "closed", refs: [] }];
    case "dismiss":
      return [
        {
          ending: "dropped",
          kind: "closed",
          refs: control.by ? [{ at, ref: control.by }] : [],
        },
      ];
    case "snooze":
      return [{ action: "snooze", kind: "control", until: control.until }];
    case "defer":
      return [{ action: "defer", kind: "control" }];
    case "take":
    case "hand_back":
      return [{ action: control.kind, kind: "control" }];
    case "feedback":
      return current.feedback === control.feedback
        ? []
        : [
            {
              action: "feedback",
              feedback: control.feedback,
              kind: "control",
            },
          ];
    case "reopen": {
      const existing = new Set(current.rejectedClosures);
      const added = [
        ...new Set(
          [
            ...(current.closed?.refs ?? []).filter(
              (ref) =>
                current.closed?.proof !== "owner" ||
                InstructionId.safeParse(ref.ref).success
            ),
            ...(current.closingRefs ?? []),
          ].map((r) => r.ref)
        ),
      ].filter((r) => !existing.has(r));
      return [
        { kind: "reopened", refs: [] },
        ...(added.length > 0
          ? [
              {
                action: "reject_close",
                kind: "control",
                rejectedRefs: added.slice(-50),
              },
            ]
          : []),
      ];
    }
    default: {
      const exhaustive: never = control;
      throw new Error(`unknown matter control: ${JSON.stringify(exhaustive)}`);
    }
  }
}

/**
 * His `MatterControl` on `matterId` as his events in the log (`eventsOfControl`), `said` his words when he gave some.
 * Returns the matter as the log reads it (`now`) and whether this wrote it
 * (`isWritten`: a control the log refuses, his second take or a hand-back of what Life holds, writes nothing), or
 * undefined when the log holds no such matter.
 */
export function recordMatterControl(
  matterId: string,
  control: MatterControl,
  opts: {
    file?: string;
    now?: Date;
    said?: string;
  } = {}
): MatterControlResult | undefined {
  const file = opts.file ?? MATTER_LOG;
  const now = readMatterById(matterId, deletionsNow(), file);
  if (!now || now.mergedInto) {
    return undefined;
  }
  const at = (opts.now ?? clock()).toISOString();
  // Explicit Reopen reopens every ended step, without an Undo citation.
  const reopenedSteps =
    control.kind === "reopen" &&
    (!isOpenMatter(now) || now.steps.every((s) => s.ending))
      ? now.steps.flatMap((s) =>
          s.ending ? [{ kind: "step_reopened", step: s.id }] : []
        )
      : [];
  const done = appendHis(
    matterId,
    [...eventsOfControl(now, control, at), ...reopenedSteps],
    { at, file, said: opts.said }
  );
  const after = done.matter ?? now;
  if (control.kind === "defer" && done.isWritten) {
    // His Later marks what he was shown: a deadline moved earlier, or new evidence, brings it back.
    recordMatterDelivered([now], at, file);
  }
  return { eventId: done.eventId, isWritten: done.isWritten, now: after };
}

/** A record that ended (a to-do item's key, an observation), when, whether dropped, and optional raw proof ref. */
export interface RecordEnded {
  at: string;
  dropped: boolean;
  proofRef?: string;
  ref: string;
}

/**
 * `step_ended` drafts on `m`'s steps resting on `ended` (`stepOfRef`): code's only on a step not ended yet, citing its
 * raw proof (`proofRef`) else its record, the fold alone judging whether that rests on raw evidence (case
 * matter-step-ending-derived-proof-counts); his citing nothing (his word corrects an ending of Life's).
 */
const stepEndingsOf = (
  m: MatterNow,
  ended: readonly RecordEnded[],
  by: "code" | "owner"
): Draft[] => {
  const seen = new Set<string>();
  return ended.flatMap((r): Draft[] => {
    const step = stepOfRef(m, r.ref)?.id;
    const isEnded = m.steps.some((s) => s.id === step && s.ending);
    if (!step || seen.has(step) || (by === "code" && isEnded)) {
      return [];
    }
    seen.add(step);
    const proof =
      r.proofRef && !isDerivedRefOf(r.proofRef) ? r.proofRef : r.ref;
    return [
      {
        ending: r.dropped ? "dropped" : "done",
        kind: "step_ended",
        step,
        ...(by === "code"
          ? { by, refs: [{ at: r.at, ref: proof }] }
          : { refs: [] }),
      },
    ];
  });
};

/**
 * Code's close of `m` on his tick or removal of a to-do item (`proofRef`), once no step is left to do, where the fold
 * closes nothing by itself: an open matter that item raised with no step holding it (case typed-item-ticked-closes), or
 * a closing one the item raised or is a step of (case closing-matter-closes-on-his-tick).
 */
const closeOnTickOf = (
  m: MatterNow,
  ended: readonly RecordEnded[]
): Draft[] => {
  const his = ended.flatMap(({ at, dropped, proofRef, ref }) =>
    proofRef !== undefined && isLedgerRef(ref)
      ? [{ at, dropped, proofRef, ref, step: stepOfRef(m, ref)?.id }]
      : []
  );
  const ticked = new Map(
    his.map((r) => [r.step, r.dropped ? "dropped" : "done"] as const)
  );
  const act = his.find(
    (r) =>
      r.ref === m.primary.ref || (isClosingMatter(m) && r.step !== undefined)
  );
  const endings = m.steps
    .filter((s) => isActionableStepKind(s.kind))
    .map((s) => s.ending ?? ticked.get(s.id));
  const isClosedByFold =
    isOpenMatter(m) &&
    m.steps.some((s) => s.ending === undefined && ticked.has(s.id));
  if (
    act === undefined ||
    isClosedByFold ||
    !(isOpenMatter(m) || isClosingMatter(m)) ||
    endings.includes(undefined)
  ) {
    return [];
  }
  const isDropped =
    endings.length > 0 ? endings.every((e) => e === "dropped") : act.dropped;
  return [
    {
      by: "code",
      ending: isDropped ? "dropped" : "done",
      kind: "closed",
      refs: [{ at: act.at, ref: act.proofRef }],
    },
  ];
};

/**
 * The minute records end (his to-do items ticked or removed, his `outdated`, or extraction supersessions), their steps
 * end in the log: `step_ended` on each open matter (`readOpenMatters`) holding one of them, by code or by his
 * word (`by`), case step-ending-written-same-minute. Fold-close in `matter-events.ts` closes the matter once its last
 * actionable step ends (respecting his reopen). The ids written.
 */
export function endStepsOnRecords(
  ended: readonly RecordEnded[],
  o: { by: "code" | "owner"; file?: string; index?: string; now?: Date }
) {
  if (ended.length === 0) {
    return [];
  }
  const file = o.file ?? MATTER_LOG;
  const at = (o.now ?? clock()).toISOString();
  return readOpenMatters(undefined, file, o.index).flatMap((m) => {
    const drafts = [
      ...stepEndingsOf(m, ended, o.by),
      ...(o.by === "code" ? closeOnTickOf(m, ended) : []),
    ];
    try {
      return drafts.length > 0 && appendHis(m.id, drafts, { at, file }).matter
        ? [m.id]
        : [];
    } catch (error) {
      // Code's endings (extraction, the to-do ledger) never fail their own pass on a busy index: logged, not thrown.
      if (o.by === "code" && error instanceof Refused) {
        log("matter.stale_write", { matter: m.id, why: error.message });
        return [];
      }
      throw error;
    }
  });
}

/**
 * Marks specific `stepRefs` on `matterId` as ended (`done`, or `dropped`) by his word; fold-close in `matter-events.ts`
 * closes the matter automatically once no actionable step remains owed. The matter as it now stands, or undefined when
 * none of them was written.
 */
export function endMatterSteps(
  matterId: string,
  stepRefs: readonly string[],
  isDropped: boolean,
  opts: { file?: string; now?: Date } = {}
): MatterControlResult | undefined {
  const file = opts.file ?? MATTER_LOG;
  const now = readMatterById(matterId, deletionsNow(), file);
  if (!now || now.mergedInto || stepRefs.length === 0) {
    return undefined;
  }
  const at = (opts.now ?? clock()).toISOString();
  const ended = appendHis(
    matterId,
    stepEndingsOf(
      now,
      stepRefs.map((ref) => ({ at, dropped: isDropped, ref })),
      "owner"
    ),
    { at, file }
  );
  if (!ended.matter) {
    return undefined;
  }
  return {
    eventId: ended.eventId,
    isWritten: ended.isWritten,
    now: ended.matter,
  };
}

/** Reopen through the same indexed control writer. */
export function reopenMatter(
  matterId: string,
  opts: { file?: string; now?: Date } = {}
) {
  const done = recordMatterControl(matterId, { kind: "reopen" }, opts);
  return done?.isWritten ? done.now : undefined;
}

/** The accepted suffix and current state from one indexed snapshot; absent if another change settled the tap. */
function logBackOf(
  matter: string,
  anchor: string | undefined,
  steps: readonly string[],
  file: string
) {
  if (!anchor) {
    return;
  }
  const current = readMatterWithEvents(matter, deletionsNow(), file);
  if (!current || current.now.mergedInto) {
    return;
  }
  const at = current.events.findIndex((e) => e.id === anchor);
  if (at === -1) {
    return;
  }
  const ids = new Set(
    steps.flatMap((ref) => {
      const step = stepOfRef(current.now, ref);
      return step ? [step.id] : [];
    })
  );
  const suffix = current.events.slice(at + 1);
  if (
    !suffix.every(
      (e) =>
        e.by === "owner" &&
        e.undoes === anchor &&
        (e.kind === "reopened" ||
          (e.kind === "step_reopened" &&
            e.step !== undefined &&
            ids.has(e.step)))
    )
  ) {
    return;
  }
  return { hasRestoration: suffix.length > 0, now: current.now };
}

/** Compute eligibility and completion together, without reading the index again. */
function readMoveEndUndo(end: MoveEnded) {
  const current = logBackOf(
    end.matter,
    end.matterEventId,
    end.steps,
    MATTER_LOG
  );
  if (!current) {
    return;
  }
  const items = todoItemsOf(readLedger());
  const observations = end.steps.filter((ref) => ref.startsWith("obs_"));
  const reopened = reopenedAtOf(observations.length ? readCorrections() : []);
  const isUndone =
    current.hasRestoration &&
    isOpenMatter(current.now) &&
    !end.steps.some((ref) => Boolean(stepOfRef(current.now, ref)?.ending)) &&
    end.items.every((key) =>
      [...items.values()].some((it) => it.key === key && !isTickedOrRemoved(it))
    ) &&
    observations.every(
      (ref) => Date.parse(reopened.get(ref) ?? "") >= Date.parse(end.at)
    );
  return { isUndone, items };
}

export const isStoreBack = (end: MoveEnded) => {
  const state = readMoveEndUndo(end);
  return !!state && !state.isUndone;
};

/** Shared by the thread and matter read; the writer reports a changed item through its existing check. */
export const isMoveEndBack: IsMoveEndBack = (end) => {
  const state = readMoveEndUndo(end);
  return (
    !!state &&
    !state.isUndone &&
    (end.items.length === 0 ||
      "keys" in
        itemsToReopenOf(end, state.items, canRestoreTodoItems, backendPrefix()))
  );
};

/** Reopen exactly the tap's steps; every written event cites the accepted end it takes back. */
export function restoreMatter(
  matterId: string,
  anchor: string,
  stepRefs: readonly string[],
  opts: { file?: string; now?: Date } = {}
): MatterNow | undefined {
  const file = opts.file ?? MATTER_LOG;
  const current = logBackOf(matterId, anchor, stepRefs, file);
  if (!current) {
    return;
  }
  const { now } = current;
  const steps = [
    ...new Set(
      stepRefs.flatMap((ref) => {
        const step = stepOfRef(now, ref);
        return step?.ending ? [step.id] : [];
      })
    ),
  ];
  const done = appendHis(
    matterId,
    [
      ...(isOpenMatter(now)
        ? []
        : [{ kind: "reopened", refs: [], undoes: anchor }]),
      ...steps.map((step) => ({ kind: "step_reopened", step, undoes: anchor })),
    ],
    { at: (opts.now ?? clock()).toISOString(), file }
  );
  return done.matter ?? now;
}

/** What an instruction change does to the open matters of `file`: applies dismissals. */
export const matterOpsOf = (
  _readers?: unknown,
  file = MATTER_LOG
): InstructionMatterOps => ({
  dismiss: (id, by) =>
    recordMatterControl(id, { by, kind: "dismiss" }, { file })?.now,
  readOpen: () => readOpenMatters(deletionsNow(), file).filter(isOpenMatter),
});
