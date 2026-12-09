import { clock } from "../../core/clock";
import { InstructionId } from "../../records/fields";
import type { MatterControl, MatterNow } from "../../records/matter-event";
import { backendPrefix, canRestoreTodoItems } from "../../todo-list/backend";
import {
  isOpenTodoItem,
  todoItemsOf,
} from "../../todo-list/todo-items-from-ledger";
import {
  deletionsNow,
  MATTER_LOG,
  readCorrections,
  readLedger,
} from "../memory-files";
import {
  appendMatterEvent,
  isClosingMatter,
  isOpenMatter,
  stepOfRef,
} from "./matter-events";
import {
  readMatterByIdIndexed,
  readMatterEventsIndexed,
  readOpenMattersIndexed,
} from "./matter-index";
import { sourceVersionsOfMatter } from "./matter-state";
import { isActionable } from "./matter-steps";
import {
  type IsMoveEndBack,
  itemsToReopenOf,
  type MoveEnded,
} from "./move-ended";

// His controls on a matter (handled, dismiss, snooze, defer, take, hand back, feedback, reopen, a step's ending and his
// Undo of it), each his own events in the matter log (#2443, E2b-2), `said` his words when he gave some.

interface MatterControlResult {
  isWritten: boolean;
  now: MatterNow;
}

/** One event as `appendMatterEvent` takes it, his unless it names code (`by`), Life stamping when and which matter. */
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
    onAccepted?: (id: string) => void;
  }
) {
  const words = o.said?.trim();
  const said = words && words.length <= 2000 ? { said: words } : {};
  let isWritten = false;
  let matter: MatterNow | undefined;
  let eventId: string | undefined;
  for (const draft of drafts) {
    const done = appendMatterEvent(
      {
        at: o.at,
        by: "owner",
        matterId,
        ...(draft.by ? {} : said),
        ...draft,
      } as Parameters<typeof appendMatterEvent>[0],
      { file: o.file }
    );
    if (done.event && "matter" in done) {
      ({ matter } = done);
      eventId = done.event.id;
      o.onAccepted?.(eventId);
      isWritten ||= !draft.by;
    }
  }
  return { eventId, isWritten, matter };
}

/** His control on `current` as his events: his Later also marks what he was shown, his reopen rejects its closure. */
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
      // The deadline and sources as he deferred it: one moved earlier, or new evidence, brings it back.
      return [
        {
          by: "code",
          deadline: current.deadline ?? null,
          kind: "notified",
          versions: sourceVersionsOfMatter(current),
        },
        { action: "defer", kind: "control" },
      ];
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
      const existing = new Set(current.rejectedClosures ?? []);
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
    onAccepted?: (id: string) => void;
  } = {}
): MatterControlResult | undefined {
  const file = opts.file ?? MATTER_LOG;
  const now = readMatterByIdIndexed(matterId, deletionsNow(), file);
  if (!now || now.mergedInto) {
    return undefined;
  }
  const at = (opts.now ?? clock()).toISOString();
  // Explicit Reopen reopens every ended step, without an Undo citation.
  const reopenedSteps =
    control.kind === "reopen"
      ? now.steps.flatMap((s) =>
          s.ending ? [{ kind: "step_reopened", step: s.id }] : []
        )
      : [];
  const done = appendHis(
    matterId,
    [...eventsOfControl(now, control, at), ...reopenedSteps],
    { at, file, onAccepted: opts.onAccepted, said: opts.said }
  );
  const after = done.matter ?? now;
  return { isWritten: done.isWritten, now: after };
}

/** A record that ended (a to-do item's key, an observation), when, and whether it was dropped (won't be done). */
interface RecordEnded {
  at: string;
  dropped: boolean;
  ref: string;
}

/**
 * `step_ended` drafts on `m`'s steps resting on `ended` (`stepOfRef`): code's only on a step not ended yet and citing
 * its record, his citing nothing (his word corrects an ending of Life's).
 */
const stepEndingsOf = (
  m: MatterNow,
  ended: readonly RecordEnded[],
  by: "code" | "owner"
): Draft[] => {
  const seen = new Set<string>();
  return ended.flatMap((r) => {
    const step = stepOfRef(m, r.ref)?.id;
    const isEnded = m.steps.some((s) => s.id === step && s.ending);
    if (!step || seen.has(step) || (by === "code" && isEnded)) {
      return [];
    }
    seen.add(step);
    return [
      {
        ending: r.dropped ? "dropped" : "done",
        kind: "step_ended",
        step,
        ...(by === "code"
          ? { by, refs: [{ at: r.at, ref: r.ref }] }
          : { refs: [] }),
      },
    ];
  });
};

/**
 * The minute records end (his to-do items ticked or removed, his `outdated`), their steps end in the log: `step_ended`
 * on each open matter (`readOpenMattersIndexed`) holding one of them, by code or by his word (`by`), case
 * step-ending-written-same-minute. Only open matters are read, so a matter he closed stays as his close left it (his
 * Undo checks its accepted end event). Never a close: the night's `closeRetiredMatters` alone decides that. The ids written.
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
  return readOpenMattersIndexed(undefined, file, o.index).flatMap((m) => {
    const drafts = stepEndingsOf(m, ended, o.by);
    return drafts.length > 0 && appendHis(m.id, drafts, { at, file }).matter
      ? [m.id]
      : [];
  });
}

/**
 * Marks specific `stepRefs` on `matterId` as ended (`done`, or `dropped`) by his word, closing the whole matter only
 * when no actionable step remains owed. The matter as it now stands, or undefined when none of them was written.
 */
export function endMatterSteps(
  matterId: string,
  stepRefs: readonly string[],
  isDropped: boolean,
  opts: { file?: string; now?: Date; onAccepted?: (id: string) => void } = {}
): MatterControlResult | undefined {
  const file = opts.file ?? MATTER_LOG;
  const now = readMatterByIdIndexed(matterId, deletionsNow(), file);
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
    { at, file, onAccepted: opts.onAccepted }
  );
  const after = ended.matter;
  if (!after) {
    return undefined;
  }
  const isOwed = after.steps.some(
    (s) => isActionable(s.kind ?? "to_do") && !s.ending
  );
  if (isOwed) {
    return { isWritten: ended.isWritten, now: after };
  }
  const ending = isDropped ? "dropped" : "done";
  const closed = appendHis(matterId, [{ ending, kind: "closed", refs: [] }], {
    at,
    file,
    onAccepted: opts.onAccepted,
  });
  return {
    isWritten: ended.isWritten || closed.isWritten,
    now: closed.matter ?? after,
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

/** Nothing accepted after his tap except this Undo's own restoration. */
function isLogBack(
  matter: string,
  anchor: string | undefined,
  steps: readonly string[],
  file: string
) {
  if (!anchor) {
    return false;
  }
  const now = readMatterByIdIndexed(matter, deletionsNow(), file);
  if (!now || now.mergedInto) {
    return false;
  }
  const accepted = readMatterEventsIndexed(matter, deletionsNow(), file);
  const at = accepted?.findIndex((e) => e.id === anchor) ?? -1;
  if (at < 0 || !accepted) {
    return false;
  }
  if (steps.some((ref) => !stepOfRef(now, ref))) {
    return false;
  }
  const ids = new Set(steps.map((ref) => stepOfRef(now, ref)?.id));
  return accepted
    .slice(at + 1)
    .every(
      (e) =>
        e.by === "owner" &&
        e.undoes === anchor &&
        (e.kind === "reopened" ||
          (e.kind === "step_reopened" && ids.has(e.step)))
    );
}

export const isStoreBack = (end: MoveEnded) =>
  isLogBack(end.matter, end.matterEventId, end.steps, MATTER_LOG) &&
  !isMoveEndUndone(end);

/** A restoration is complete only when its log, items and observation lift all agree. */
export function isMoveEndUndone(end: MoveEnded) {
  if (!isLogBack(end.matter, end.matterEventId, end.steps, MATTER_LOG)) {
    return false;
  }
  const accepted = readMatterEventsIndexed(end.matter);
  const at = accepted?.findIndex((e) => e.id === end.matterEventId) ?? -1;
  const now = readMatterByIdIndexed(end.matter);
  if (
    !accepted ||
    at < 0 ||
    accepted.length <= at + 1 ||
    !now ||
    !(isOpenMatter(now) || isClosingMatter(now)) ||
    end.steps.some((ref) => !stepOfRef(now, ref) || stepOfRef(now, ref)?.ending)
  ) {
    return false;
  }
  const items = todoItemsOf(readLedger());
  if (
    end.items.some(
      (key) =>
        ![...items.values()].some((it) => it.key === key && isOpenTodoItem(it))
    )
  ) {
    return false;
  }
  const observations = end.steps.filter((ref) => ref.startsWith("obs_"));
  return observations.every((ref) =>
    readCorrections().some(
      (c) =>
        c.kind === "observations-restored" &&
        Date.parse(c.at) >= Date.parse(end.at) &&
        c.observations.includes(ref)
    )
  );
}

/** Shared by the thread, matter read and Undo writer; complete restorations offer no second Undo. */
export const isMoveEndBack: IsMoveEndBack = (end) =>
  isStoreBack(end) &&
  !isMoveEndUndone(end) &&
  (end.items.length === 0 ||
    "keys" in
      itemsToReopenOf(
        end,
        todoItemsOf(readLedger()),
        canRestoreTodoItems,
        backendPrefix()
      ));

/** Reopen exactly the tap's steps; every written event cites the accepted end it takes back. */
export function restoreMatter(
  matterId: string,
  anchor: string,
  stepRefs: readonly string[],
  opts: { file?: string; now?: Date } = {}
): MatterNow | undefined {
  const file = opts.file ?? MATTER_LOG;
  const now = readMatterByIdIndexed(matterId, deletionsNow(), file);
  if (!(now && isLogBack(matterId, anchor, stepRefs, file))) {
    return;
  }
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
