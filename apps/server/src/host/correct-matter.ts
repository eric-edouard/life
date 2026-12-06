import { clock } from "../core/clock";
import type { DecisionGroup } from "../core/names";
import { answerDecision, LATER } from "../memory/decisions/answer-decision";
import {
  nextStepContextProblemOf,
  readsOnce,
  type SharedReads,
} from "../memory/find-refs";
import { pinOfCorrection } from "../memory/matters/matter-carry";
import {
  endMatterSteps,
  isStoreBack,
  recordMatterControl,
  restoreMatterBefore,
} from "../memory/matters/matter-controls";
import { appendMatterEvent } from "../memory/matters/matter-events";
import { matterNowOfLegacy } from "../memory/matters/matter-legacy";
import {
  type MatterStepNow,
  matterOfSteps,
  openStepsOf,
} from "../memory/matters/matter-steps";
import { findMatter } from "../memory/matters/matter-store";
import { type MatterView, readMatterBook } from "../memory/matters/matters";
import { type MoveEnded, moveEndToUndoOf } from "../memory/matters/move-ended";
import {
  deletionsNow,
  readCorrections,
  readLedger,
  recordCorrection,
} from "../memory/memory-files";
import { type People, readPeople } from "../memory/who";
import { dayNow } from "../memory/zones";
import { isoDateTime } from "../records/fields";
import {
  type Matter,
  type MatterControl,
  MatterFeedback,
} from "../records/matter-version";
import { Correction } from "../records/observation";
import {
  isOpenTodoItem,
  todoItemsOf,
} from "../todo-list/todo-items-from-ledger";
import {
  canRestoreTodoItems,
  changeMatterTodoItems,
  TICK_LIMIT_MS,
} from "./change-todo-item";
import type { ToolCall } from "./http/mcp-tool";
import { openDecisionOf } from "./inbox";

// His word on a whole matter, by its id (`correct_memory` with `matter`): Life reads which of its steps he means as
// the matter stands now (`matterOf`), so his app never decides what is open or what a goal is pinned to.

/** What an answer is given on top of its send, its Start and its ticks: the reads and the write. */
export const QUICK_MS = 5000;

/** The most the ticks of his word on the steps `open` may take: one per to-do item (`TICK_LIMIT_MS`). */
export const ticksLimitMsOf = (open: readonly MatterStepNow[]) =>
  open.filter((s) => s.kind === "todo_item").length * TICK_LIMIT_MS;

/** The corrections only his own word writes, whatever they name: his marks on a matter, which project it is of, and his Later on a check. */
const HIS_ONLY_KINDS = new Set([
  "matter-icon",
  "matter-important",
  "matter-project",
  "matter-reopened",
  "deferred",
  "decision-dismissed",
]);

/** Whether a memory correction is his alone (his token, or his words through Ask Life), through `correctMatter`: one on a whole matter, or one of his marks. */
export const isHisOnly = (correction: Record<string, unknown>) =>
  correction.matter !== undefined ||
  HIS_ONLY_KINDS.has(String(correction.kind));

/**
 * His Later on the open card or question `ref` by his words through Ask Life (`deferred` at the main session's door: "I
 * don't care", "never mind"): the same Later his tap writes (`answerDecision`), its matter held with it, `note` his words.
 * Returns the lines written.
 */
export async function checkLaterByHisWord(
  correction: Record<string, unknown>,
  note: string
) {
  const { ref, until } = correction;
  if (typeof ref !== "string") {
    throw new Error("Not done: give the decision's `ref`.");
  }
  if (until !== undefined && !isoDateTime.safeParse(until).success) {
    throw new Error("Not done: `until` is a time to come (ISO), or left out.");
  }
  const { done } = await answerDecision(
    await openDecisionOf(ref),
    {
      note,
      options: [LATER],
      ...(until === undefined ? {} : { until: String(until) }),
    },
    "session"
  );
  return done;
}

/** Life's own questions about who someone is: the checks his word may dismiss for good. Cards with answers of their own never are. */
const DISMISSABLE_DECISIONS: ReadonlySet<DecisionGroup> = new Set([
  "at organization",
  "contacts card",
  "guessed person",
  "name",
  "same person",
  "voice",
]);

/**
 * His word that the open question `ref` is not worth asking ("I don't care", answering it through Ask Life): one
 * `decision-dismissed` line, `note` his words; it is never asked again. Refused for a card with answers of its own.
 */
export async function dismissDecisionByHisWord(
  correction: Record<string, unknown>,
  note: string
) {
  const { ref } = correction;
  if (typeof ref !== "string") {
    throw new Error("Not done: give the question's `ref`.");
  }
  const check = await openDecisionOf(ref);
  if (!DISMISSABLE_DECISIONS.has(check.group)) {
    throw new Error(
      `Not done: a ${check.group} decision is answered with its own options; his Later (\`deferred\`) puts it off.`
    );
  }
  return [await recordCorrection({ kind: "decision-dismissed", note, ref })];
}

/**
 * His correction, through the connector (his token) or Ask Life's door (`words`, his own words of the ask): his Later
 * on a check (`deferred`), his dismissal of one of Life's own questions (`decision-dismissed`), a mark or change on a
 * whole matter (`correctMatter`), else written as given. Returns the lines written.
 */
export async function correctByHisWord(
  correction: Record<string, unknown>,
  words = typeof correction.note === "string" ? correction.note : "",
  report?: ToolCall["report"]
) {
  // His Later on a card or question of his inbox (`ref`): the same Later his tap writes, its matter held with it.
  if (correction.kind === "deferred") {
    return await checkLaterByHisWord(correction, words);
  }
  if (correction.kind === "decision-dismissed") {
    return await dismissDecisionByHisWord(correction, words);
  }
  if (!isHisOnly(correction)) {
    return [await recordHisCorrection(correction)];
  }
  const isNoted =
    correction.kind === "outdated" || correction.kind === "matter-reopened";
  return await correctMatter(
    isNoted && words ? { ...correction, note: words } : correction,
    report
  );
}

/** His correction, written once it parses and its next step's `context` opens (`nextStepContextProblemOf`): the door of his own words. */
export async function recordHisCorrection(
  said: unknown,
  reads: SharedReads = readsOnce()
) {
  // Its kind, fields and caps first, so no link is opened for a line that would be refused; `recordCorrection` stamps it again.
  const parsed = Correction.parse({
    ...(said as object),
    at: clock().toISOString(),
    schemaVersion: 1,
  });
  const problem = await nextStepContextProblemOf(parsed, reads);
  if (problem) {
    throw new Error(`Not done: ${problem}.`);
  }
  return recordCorrection(said);
}

/** His control on a matter as the matter log takes it: its kind and fields, Life stamping who, when and which matter. */
type HisControl =
  | { action: "take" | "hand_back" | "defer"; kind: "control" }
  | { action: "snooze"; kind: "control"; until: string }
  | { ending: "done" | "dropped"; kind: "closed"; refs: [] }
  | { kind: "reopened"; refs: [] };

/** His control as the legacy store takes it (`recordMatterControl`), while its readers still read it (#2443). */
const legacyControlOf = (c: HisControl): MatterControl => {
  if (c.kind === "closed") {
    return { kind: c.ending === "done" ? "handled" : "dismiss" };
  }
  if (c.kind === "reopened") {
    return { kind: "reopen" };
  }
  return c.action === "snooze"
    ? { kind: "snooze", until: c.until }
    : { kind: c.action };
};

/**
 * His control `c` on matter `id`, by his words `said` when he gave some: one event of the matter log
 * (`appendMatterEvent`), then the same control in `matter-versions.jsonl` while that store holds the matter (its
 * readers still read it; its version carries into the log, `carryLegacyMatter`, bringing in a matter the log didn't
 * hold yet). The matter as it now stands and whether this wrote it (`isWritten`; a control the log refuses wrote
 * nothing), or undefined when Life works on no such matter.
 */
function controlByHisWord(id: string, c: HisControl, said?: string) {
  const words = said?.trim();
  const at = clock().toISOString();
  const done = appendMatterEvent({
    at,
    by: "owner",
    matterId: id,
    ...c,
    ...(words && words.length <= 2000 ? { said: words } : {}),
  } as Parameters<typeof appendMatterEvent>[0]);
  if ("refused" in done && done.refused !== "no_such_matter") {
    return { isWritten: false };
  }
  const stored =
    findMatter(id) &&
    recordMatterControl(id, legacyControlOf(c), { now: new Date(at) });
  if (!("refused" in done)) {
    return { isWritten: done.isWritten, matter: done.matter };
  }
  return stored
    ? { isWritten: stored.isWritten, matter: matterNowOfLegacy(stored.matter) }
    : undefined;
}

/** The action step of one to-do item closed by his word: ticked, or removed on his Drop. */
export const closedStepOf = (isDropped: boolean) =>
  isDropped ? "todo_items_removed" : "todo_items_ticked";

/**
 * His word that the steps `open` (`openStepsOf`) are done, or with `isDropped` won't be done (his Drop), through the
 * writers that already exist: their to-do items ticked, or removed from his list when dropped (`changeMatterTodoItems`, with
 * `note`, else Life's words saying he gave none), then their observations by one `outdated` correction (`outcome`
 * `dropped` when dropped). Returns the lines written; none when nothing is open any more.
 */
export async function endByHisWord(
  open: readonly MatterStepNow[],
  note: string | undefined,
  onClosed?: (done: number, of: number, key: string) => void,
  isDropped = false,
  matterId?: string,
  closeWhole = true,
  card?: Pick<
    Extract<Correction, { kind: "move-ended" }>,
    "context" | "ref" | "said" | "title" | "wordsReadAt"
  >
) {
  const items = open.filter((s) => s.kind === "todo_item").map((s) => s.ref);
  const observations = open
    .filter((s) => s.kind !== "todo_item" && s.ref.startsWith("obs_"))
    .map((s) => s.ref);
  const closed =
    items.length > 0
      ? await changeMatterTodoItems(
          items,
          note ??
            `${isDropped ? "Dropped" : "Marked done"} (Life's words: he gave none).`,
          isDropped ? "remove" : "done",
          onClosed
        )
      : [];
  const stored = matterId
    ? storedEndOf(matterId, open, isDropped, closeWhole)
    : undefined;
  const outdated =
    observations.length > 0
      ? await recordCorrection({
          kind: "outdated",
          note,
          observations,
          ...(isDropped ? { outcome: "dropped" } : {}),
        })
      : undefined;
  // His tap on a your move card: what it closed, for his Undo (`moveEndToUndoOf`).
  // ponytail (#2479): a failure after the store or `outdated` write and before this line leaves that tap with no Undo; his
  // Reopen still opens the matter. Write this first, with the store's version reserved, if it ever shows up.
  // A Drop of items his list app can't put back (Google Tasks) has no Undo: none is offered.
  const isUndoable = !(isDropped && items.length > 0 && !canRestoreTodoItems());
  const ended =
    card && matterId && open.length > 0 && isUndoable
      ? await recordCorrection({
          items,
          kind: "move-ended",
          matter: matterId,
          note,
          steps: open.map((s) => s.ref),
          ...card,
          ...(isDropped ? { dropped: true } : {}),
          ...(stored ? { matterRev: stored.rev } : {}),
        })
      : undefined;
  return [
    ...closed,
    ...(outdated ? [outdated] : []),
    ...(stored ? [stored] : []),
    ...(ended ? [ended] : []),
  ];
}

/** His end of the steps `open` in the matter store: the whole matter closed, else those steps ended; only a version this wrote (one left as it was is no change of his to report, nor for his Undo to put back). */
function storedEndOf(
  matterId: string,
  open: readonly MatterStepNow[],
  isDropped: boolean,
  closeWhole: boolean
): Matter | undefined {
  if (!closeWhole) {
    return endMatterSteps(
      matterId,
      open.map((s) => s.ref),
      isDropped
    );
  }
  // Through the matter log; the store's version it wrote is what his Undo puts back from.
  const control = controlByHisWord(matterId, {
    ending: isDropped ? "dropped" : "done",
    kind: "closed",
    refs: [],
  });
  return control?.isWritten ? findMatter(matterId) : undefined;
}

/**
 * His Undo of his Mark as done or Drop on your move card `ref` (`answer_decision` with `undo`): exactly what that tap
 * closed (its `move-ended` line) opens again, while `moveEndToUndoOf` allows it: its to-do items unticked, or put back
 * into their list when dropped; the matter store's version before his tap written again, and his `reopened` in the
 * matter log (#2482); then one `matter-reopened` on
 * its steps, which lifts his `outdated` and seals the Undo. Undefined when there is no such tap to take back. Refused,
 * nothing written, when an item changed on his list since (deleted, or gone); an item already back as it was is
 * skipped, so a retry after a failure finishes it.
 */
export async function undoMoveEnd(ref: string) {
  const end = moveEndToUndoOf(
    readCorrections(),
    ref,
    isStoreBack,
    deletionsNow().refs
  );
  if (!end) {
    return;
  }
  const toChange = itemsToReopenOf(end);
  // The store first: a sync append, refused (nothing written) when the matter moved since; a retry finds it back.
  const restored =
    end.matterRev === undefined
      ? undefined
      : restoreMatterBefore(end.matter, end.matterRev);
  if (end.matterRev !== undefined && !restored) {
    throw new Error(
      "Not done: Life changed this matter since; nothing was undone."
    );
  }
  const note = `Undo of ${end.dropped ? "Drop" : "Mark as done"} (${ref}).`;
  const changed = await changeMatterTodoItems(
    toChange,
    note,
    end.dropped ? "restore" : "undone"
  );
  // The matter log too (#2482): his reopen, refused (nothing written) where the store's version carried it already.
  appendMatterEvent({
    at: clock().toISOString(),
    by: "owner",
    kind: "reopened",
    matterId: end.matter,
    refs: [],
  });
  const reopened = await recordCorrection({
    kind: "matter-reopened",
    matter: end.matter,
    note,
    steps: end.steps,
  });
  return [...changed, ...(restored ? [restored] : []), reopened];
}

/**
 * The to-do items of his tap `end` his Undo changes back: each still as his tap left it (ticked, or removed when he
 * dropped it, at or before his tap) and not lost. One already back is skipped (an Undo that failed partway, retried);
 * any other change on his list since (ticked or removed again later, deleted, lost) refuses the Undo, nothing written.
 */
function itemsToReopenOf(end: MoveEnded) {
  const items = [...todoItemsOf(readLedger()).values()];
  const tapAt = Date.parse(end.at);
  const isByTap = (at: string | undefined) => Date.parse(at ?? "") <= tapAt;
  return end.items.filter((key) => {
    const it = items.find((x) => x.key === key);
    const f = it?.fields;
    if (it && isOpenTodoItem(it)) {
      return false;
    }
    const isAsLeft =
      it &&
      f &&
      !f.lost &&
      (end.dropped
        ? f.deleted && f.list && isByTap(it.removedAt) && canRestoreTodoItems()
        : f.completed && !f.deleted && isByTap(it.closedAt));
    if (!isAsLeft) {
      throw new Error(
        `Not done: "${f?.title ?? key}" changed on your list since; nothing was undone.`
      );
    }
    return true;
  });
}

/**
 * His word on who moves next on matter `id` (`matter-holder`): `owner` is his "I'm handling it" (Life starts nothing
 * on it), `life` his hand-back, the only way control returns. The version written, none when it changed nothing (his
 * take of what he already holds), so his app knows whether its take took it. Refused on a matter outside the
 * matter store.
 */
function holdByHisWord(id: string, holder: unknown) {
  if (holder !== "owner" && holder !== "life") {
    throw new Error("Not done: `holder` is `owner` or `life`.");
  }
  const held = controlByHisWord(id, {
    action: holder === "owner" ? "take" : "hand_back",
    kind: "control",
  });
  if (!held) {
    throw new Error(`Not done: ${id} is not a matter Life works on.`);
  }
  return held.isWritten && held.matter ? [held.matter] : [];
}

/**
 * His word on whether matter `id` was worth his stored (`matter-feedback`): `feedback` `useful`, `not_useful`, or
 * null to take his mark back; what the observer reads on it, and the gate on its cards. The version written, none
 * when it changed nothing. Refused on a matter outside the matter store.
 */
function markByHisWord(id: string, feedback: unknown) {
  const parsed = MatterFeedback.nullable().safeParse(feedback);
  if (!parsed.success) {
    throw new Error(
      "Not done: `feedback` is `useful`, `not_useful` or null (his mark taken back)."
    );
  }
  const marked = recordMatterControl(id, {
    feedback: parsed.data,
    kind: "feedback",
  });
  if (!marked) {
    throw new Error(`Not done: ${id} is not a matter Life works on.`);
  }
  return marked.isWritten ? [marked.matter] : [];
}

/**
 * His Later on open matter `v` (`matter-later`): with `until` (ISO, in the future), off his list and quiet until then
 * (`snooze`); without, until something about it changes (`defer`: new evidence re-offers it). Either way its your move
 * card is hidden meanwhile (`isMatterMoveHidden`). The version written. Refused on a closed matter, a past `until`,
 * or a matter outside the matter store.
 */
function laterByHisWord(v: MatterView, until: unknown) {
  if (!v.open) {
    throw new Error(`Not done: ${v.id} is closed; reopen it first.`);
  }
  if (
    until !== undefined &&
    !(
      isoDateTime.safeParse(until).success &&
      Date.parse(String(until)) > clock().getTime()
    )
  ) {
    throw new Error("Not done: `until` is a time to come (ISO), or left out.");
  }
  const later = controlByHisWord(
    v.id,
    until === undefined
      ? { action: "defer", kind: "control" }
      : { action: "snooze", kind: "control", until: String(until) }
  );
  if (!later) {
    throw new Error(`Not done: ${v.id} is not a matter Life works on.`);
  }
  return later.matter ? [later.matter] : [];
}

/**
 * His Reopen of the closed matter `v`: its ticked to-do items unticked (`changeMatterTodoItems`), then one
 * `matter-reopened` line pinned to all its steps, which lifts the words and links that closed them. Refused while it
 * is open, and when it would still read closed (`matterBookOf` with the line, its steps ended only by newer records or
 * removed items), so Life does not say reopened for a matter that is not (but see the `ponytail:` corner below).
 */
async function reopenMatter(
  v: MatterView,
  said: Record<string, unknown>,
  people: People,
  report: ToolCall["report"]
) {
  if (v.open) {
    throw new Error(`Not done: ${v.id} is open.`);
  }
  const line = Correction.parse({
    ...said,
    at: clock().toISOString(),
    matter: v.id,
    schemaVersion: 1,
    steps: v.steps.map((s) => s.ref),
  });
  const ticked = v.steps
    .filter(
      (s) =>
        s.kind === "todo_item" &&
        s.ending?.by === "todo_item" &&
        !s.ending.dropped
    )
    .map((s) => s.ref);
  const isStoredMatter = Boolean(findMatter(v.id));
  // ponytail: an item ticked then cleared from his list counts here but is left unticked (`changeMatterTodoItems`);
  // a matter of only such items says reopened and stays closed. Read the item's state here if that ever shows up.
  if (ticked.length === 0 && !isStoredMatter) {
    const after = await readMatterBook(
      { ...people, corrections: [...people.corrections, line] },
      dayNow()
    );
    if (!matterOfSteps(after, [v.id], v.id)?.open) {
      throw new Error(
        `Not done: nothing of ${v.id} can reopen (its steps ended by newer records or removed from his list).`
      );
    }
  }
  report({
    limitSeconds: Math.ceil((ticked.length * TICK_LIMIT_MS + QUICK_MS) / 1000),
    plan: [...(ticked.length > 0 ? ["todo_items_reopened"] : []), "recorded"],
  });
  const hisNote = typeof said.note === "string" ? said.note : undefined;
  const note = hisNote ?? "Reopened.";
  const undone = await changeMatterTodoItems(
    ticked,
    note,
    "undone",
    (done, of, key) => report({ done, key, of, step: "todo_items_reopened" })
  );
  const written = await recordCorrection(line);
  const reopened = isStoredMatter
    ? controlByHisWord(v.id, { kind: "reopened", refs: [] }, hisNote)
    : undefined;
  report({ step: "recorded" });
  return [
    ...undone,
    written,
    ...(reopened?.isWritten && reopened.matter ? [reopened.matter] : []),
  ];
}

/**
 * `outdated`: the matter is done, or with `outcome` `dropped` won't be done (his Drop), and every step still open, or
 * ended only by a link (until his word, as on a Looks done matter), closes (`endByHisWord`). `matter-direction` (his goal or next step), `matter-important` (his mark, on or off),
 * `matter-icon` (his icon, or null: Life picks again) and `matter-project` (a project of his directory): pinned to
 * every step the matter holds; the line written is the new state. Returns what was written, reporting its plan and steps
 * (`report`, `mcp-tool.ts`): one per to-do item ticked (removed when dropped), then `recorded`.
 */
/** His pin in the matter log too, where it holds the matter (refused, nothing written, where it doesn't). */
function pinInLog(matterId: string, said: Record<string, unknown>) {
  const pin = pinOfCorrection(said);
  if (pin) {
    appendMatterEvent({
      at: clock().toISOString(),
      by: "owner",
      kind: "pin",
      matterId,
      pin,
    });
  }
}

export async function correctMatter(
  correction: Record<string, unknown>,
  report: ToolCall["report"] = () => undefined
) {
  const { matter, ...said } = correction;
  const people = await readPeople();
  const book = await readMatterBook(people, dayNow());
  const v = matterOfSteps(book, [String(matter)]);
  // Only the matter's own id: a step's would mark the whole matter holding it.
  if (!v || v.id !== matter) {
    throw new Error(`Not done: no matter ${matter}; give a matter's id.`);
  }
  if (
    said.kind === "matter-project" &&
    !people.truth.projects.some((p) => p.id === said.project)
  ) {
    throw new Error(`Not done: no project ${said.project} in his directory.`);
  }
  if (
    said.kind === "matter-direction" ||
    said.kind === "matter-important" ||
    said.kind === "matter-icon" ||
    said.kind === "matter-project"
  ) {
    report({ limitSeconds: QUICK_MS / 1000, plan: ["recorded"] });
    const written = await recordHisCorrection(
      { ...said, matter: v.id, steps: v.steps.map((s) => s.ref) },
      { book: async () => book, people: async () => people }
    );
    pinInLog(v.id, said);
    report({ step: "recorded" });
    return [written];
  }
  if (said.kind === "matter-holder") {
    if (!v.open) {
      throw new Error(`Not done: ${v.id} is closed; reopen it first.`);
    }
    return holdByHisWord(v.id, said.holder);
  }
  if (said.kind === "matter-feedback") {
    return markByHisWord(v.id, said.feedback);
  }
  if (said.kind === "matter-later") {
    return laterByHisWord(v, said.until);
  }
  if (said.kind === "matter-reopened") {
    return await reopenMatter(v, said, people, report);
  }
  if (said.kind !== "outdated") {
    throw new Error(
      "Not done: `matter` goes with kind `outdated` (it is done), `matter-reopened`, `matter-holder`, `matter-later`, `matter-feedback`, `matter-direction`, `matter-important`, `matter-icon` or `matter-project`."
    );
  }
  const open = openStepsOf(v);
  if (open.length === 0) {
    throw new Error(`Not done: nothing of ${v.id} is open.`);
  }
  if (said.outcome !== undefined && said.outcome !== "dropped") {
    throw new Error("Not done: `outcome` is `dropped` or left out.");
  }
  const isDropped = said.outcome === "dropped";
  report({
    limitSeconds: Math.ceil((ticksLimitMsOf(open) + QUICK_MS) / 1000),
    plan: [
      ...(open.some((s) => s.kind === "todo_item")
        ? [closedStepOf(isDropped)]
        : []),
      "recorded",
    ],
  });
  const written = await endByHisWord(
    open,
    typeof said.note === "string" ? said.note : undefined,
    (done, of, key) => report({ done, key, of, step: closedStepOf(isDropped) }),
    isDropped,
    v.id
  );
  report({ step: "recorded" });
  return written;
}
