import { clock } from "../../core/clock";
import type { MatterNow } from "../../records/matter-event";
import type { Matter, MatterControl } from "../../records/matter-version";
import { backendPrefix, canRestoreTodoItems } from "../../todo-list/backend";
import { todoItemsOf } from "../../todo-list/todo-items-from-ledger";
import { deletionsNow, MATTER_LOG, readLedger } from "../memory-files";
import {
  appendMatterEvent,
  emptyMatterFold,
  foldMatterEvents,
  isEventDeleted,
  isOpenMatter,
  projectMatterLog,
  readMatterLog,
  recordInstantsNow,
} from "./matter-events";
import { readOpenMattersIndexed } from "./matter-index";
import { matterOfNow } from "./matter-legacy";
import { sourceVersionsOf } from "./matter-state";
import { isActionable } from "./matter-steps";
import {
  type IsMoveEndBack,
  itemsToReopenOf,
  type MoveEnded,
} from "./move-ended";

// His controls on a matter (handled, dismiss, snooze, defer, take, hand back, feedback, reopen, a step's ending and his
// Undo of it), each his own events in the matter log (#2443, E2b-2), `said` his words when he gave some.

/** One event as `appendMatterEvent` takes it, his unless it names code (`by`), Life stamping when and which matter. */
type Draft = Record<string, unknown>;

/**
 * Writes `drafts` on `matterId` in order, `said` on his own; whether one of his was accepted (`isWritten`), and the
 * matter as it then stands.
 */
function appendHis(
  matterId: string,
  drafts: readonly Draft[],
  o: { at: string; file: string; said?: string }
) {
  const words = o.said?.trim();
  const said = words && words.length <= 2000 ? { said: words } : {};
  let isWritten = false;
  let matter: MatterNow | undefined;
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
    if ("matter" in done) {
      ({ matter } = done);
      isWritten ||= !draft.by;
    }
  }
  return { isWritten, matter };
}

/** His control on `current` as his events: his Later also marks what he was shown, his reopen rejects its closure. */
function eventsOfControl(
  current: Matter,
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
          deadline: current.deadline,
          kind: "notified",
          versions: sourceVersionsOf(current.sources),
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
      const added = [...new Set(current.closingRefs ?? [])].filter(
        (r) => !existing.has(r)
      );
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
 * Returns the matter as it now stands (`matter`, and as the log reads it, `now`) and whether this wrote it
 * (`isWritten`: a control the log refuses, his second take or a hand-back of what Life holds, writes nothing), or
 * undefined when the log holds no such matter.
 */
export function recordMatterControl(
  matterId: string,
  control: MatterControl,
  opts: { file?: string; now?: Date; said?: string } = {}
): { isWritten: boolean; matter: Matter; now: MatterNow } | undefined {
  const file = opts.file ?? MATTER_LOG;
  const now = projectedOf(matterId, file);
  if (!now) {
    return undefined;
  }
  const current = matterOfNow(now);
  const at = (opts.now ?? clock()).toISOString();
  // His reopen opens its steps again too: open with every step ended would read closed.
  const reopenedSteps =
    control.kind === "reopen" &&
    (!isOpenMatter(now) || now.steps.every((s) => s.ending))
      ? now.steps.flatMap((s) =>
          s.ending ? [{ kind: "step_reopened", step: s.id }] : []
        )
      : [];
  const done = appendHis(
    matterId,
    [...eventsOfControl(current, control, at), ...reopenedSteps],
    { at, file, said: opts.said }
  );
  const after = done.matter ?? now;
  return { isWritten: done.isWritten, matter: matterOfNow(after), now: after };
}

/** Matter `id`'s events the log accepted, in order, less what a deletion takes: the `n`th took it to revision `n`. */
function acceptedEventsOf(id: string, file: string) {
  const d = deletionsNow();
  const fold = emptyMatterFold();
  const instants = recordInstantsNow();
  return readMatterLog(file).filter((e) => {
    if (e.matterId !== id || isEventDeleted(e, d)) {
      return false;
    }
    foldMatterEvents(fold, [e], instants, d);
    return !fold.refused.includes(e.id);
  });
}

/** The log step a legacy step ref names (`matterOfNow`'s `stepOf`: its first record, else its id). */
const stepIdOf = (m: MatterNow, ref: string) =>
  m.steps.find((s) => (s.refs[0]?.ref ?? s.id) === ref)?.id;

/** A record that ended (a to-do item's key, an observation), when, and whether it was dropped (won't be done). */
interface RecordEnded {
  at: string;
  dropped: boolean;
  ref: string;
}

/**
 * `step_ended` drafts on `m`'s steps resting on `ended` (`stepIdOf`): code's only on a step not ended yet and citing
 * its record, his citing nothing (his word corrects an ending of Life's).
 */
const stepEndingsOf = (
  m: MatterNow,
  ended: readonly RecordEnded[],
  by: "code" | "owner"
): Draft[] =>
  ended.flatMap((r) => {
    const step = stepIdOf(m, r.ref);
    const isEnded = m.steps.some((s) => s.id === step && s.ending);
    if (!step || (by === "code" && isEnded)) {
      return [];
    }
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

/**
 * The minute records end (his to-do items ticked or removed, his `outdated`), their steps end in the log: `step_ended`
 * on each open matter (`readOpenMattersIndexed`) holding one of them, by code or by his word (`by`), case
 * step-ending-written-same-minute. Only open matters are read, so a matter he closed stays as his close left it (his
 * Undo checks its revision). Never a close: the night's `closeRetiredMatters` alone decides that. The ids written.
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
  opts: { file?: string; now?: Date } = {}
): Matter | undefined {
  const file = opts.file ?? MATTER_LOG;
  const now = projectedOf(matterId, file);
  if (!now || stepRefs.length === 0) {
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
  const after = ended.matter && matterOfNow(ended.matter);
  if (!after) {
    return undefined;
  }
  const isOwed = after.steps.some((s) => isActionable(s.kind) && !s.ending);
  if (isOwed) {
    return after;
  }
  const ending = isDropped ? "dropped" : "done";
  const closed = appendHis(matterId, [{ ending, kind: "closed", refs: [] }], {
    at,
    file,
  });
  return closed.matter ? matterOfNow(closed.matter) : after;
}

/** The log's matter `id` as it now stands, or undefined. */
const projectedOf = (id: string, file: string) =>
  projectMatterLog(deletionsNow(), undefined, file).matters.find(
    (m) => m.id === id && !m.mergedInto
  );

/**
 * Reopens a closed or closing matter by his word (`reopen`): every ref its close rests on is rejected for good, so
 * none of them closes it again. The matter as it now stands, none when it is open.
 */
export function reopenMatterVersion(
  matterId: string,
  opts: { file?: string; now?: Date } = {}
): Matter | undefined {
  const done = recordMatterControl(matterId, { kind: "reopen" }, opts);
  return done?.isWritten ? done.matter : undefined;
}

/**
 * Whether the log can still take back his tap that left `matter` at revision `rev`: nothing accepted since, or only
 * his own reopens since (an Undo that failed after writing them, retried).
 */
function isLogBack(matter: string, rev: number, file: string) {
  const accepted = acceptedEventsOf(matter, file);
  return (
    accepted.length >= rev &&
    accepted
      .slice(rev)
      .every(
        (e) =>
          e.by === "owner" &&
          (e.kind === "reopened" || e.kind === "step_reopened")
      )
  );
}

/** `isLogBack` on the matter log: whether his Undo may still take back his tap `end` (one that wrote no revision may). */
export const isStoreBack = (end: MoveEnded) =>
  end.matterRev === undefined ||
  isLogBack(end.matter, end.matterRev, MATTER_LOG);

/** `isStoreBack`, and each of its to-do items still as his tap left it on his list (`itemsToReopenOf`): what his reads offer Undo on. */
export const isMoveEndBack: IsMoveEndBack = (end) =>
  isStoreBack(end) &&
  (end.items.length === 0 ||
    "keys" in
      itemsToReopenOf(
        end,
        todoItemsOf(readLedger()),
        canRestoreTodoItems,
        backendPrefix()
      ));

/**
 * His Undo of his Mark as done or Drop on steps `stepRefs` of `matterId`, his tap having left it at revision `rev`:
 * what that tap ended owed again (his `reopened` on a closed matter, `step_reopened` on each of its steps ended), while
 * `isStoreBack` allows it. The matter as it now stands, undefined when it can't be.
 */
export function restoreMatterBefore(
  matterId: string,
  rev: number,
  stepRefs: readonly string[],
  opts: { file?: string; now?: Date } = {}
): Matter | undefined {
  const file = opts.file ?? MATTER_LOG;
  const now = projectedOf(matterId, file);
  if (!(now && isLogBack(matterId, rev, file))) {
    return undefined;
  }
  const steps = stepRefs.flatMap((ref) => {
    const id = stepIdOf(now, ref);
    return id && now.steps.some((s) => s.id === id && s.ending) ? [id] : [];
  });
  const done = appendHis(
    matterId,
    [
      ...(isOpenMatter(now) ? [] : [{ kind: "reopened", refs: [] }]),
      ...steps.map((step) => ({ kind: "step_reopened", step })),
    ],
    { at: (opts.now ?? clock()).toISOString(), file }
  );
  return matterOfNow(done.matter ?? now);
}
