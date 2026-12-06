import { clock } from "../core/clock";
import type { CheckGroup } from "../core/names";
import { answerCheck, LATER } from "../memory/answer-check";
import {
  endAttentionSteps,
  recordAttentionControl,
  reopenAttentionMatter,
} from "../memory/attention-controls";
import { findAttentionMatter } from "../memory/attention-store";
import {
  nextStepContextProblemOf,
  readsOnce,
  type SharedReads,
} from "../memory/find-refs";
import {
  type MatterStepNow,
  type MatterView,
  matterOfSteps,
  openStepsOf,
} from "../memory/matter-read";
import { readMatterBook } from "../memory/matters";
import { recordCorrection } from "../memory/memory-files";
import { type People, readPeople } from "../memory/who";
import { dayNow } from "../memory/zones";
import { AttentionFeedback } from "../records/attention";
import { isoDateTime } from "../records/fields";
import { Correction } from "../records/observation";
import { changeMatterTodoItems, TICK_LIMIT_MS } from "./change-todo-item";
import type { ToolCall } from "./http/mcp-tool";
import { openCheckOf } from "./inbox";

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
  "check-dismissed",
]);

/** Whether a memory correction is his alone (his token, or his words through Ask Life), through `correctMatter`: one on a whole matter, or one of his marks. */
export const isHisOnly = (correction: Record<string, unknown>) =>
  correction.matter !== undefined ||
  HIS_ONLY_KINDS.has(String(correction.kind));

/**
 * His Later on the open card or question `ref` by his words through Ask Life (`deferred` at the main session's door: "I
 * don't care", "never mind"): the same Later his tap writes (`answerCheck`), its matter held with it, `note` his words.
 * Returns the lines written.
 */
export async function checkLaterByHisWord(
  correction: Record<string, unknown>,
  note: string
) {
  const { ref, until } = correction;
  if (typeof ref !== "string") {
    throw new Error("Not done: give the card's or question's `ref`.");
  }
  if (until !== undefined && !isoDateTime.safeParse(until).success) {
    throw new Error("Not done: `until` is a time to come (ISO), or left out.");
  }
  const { done } = await answerCheck(
    await openCheckOf(ref),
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
const DISMISSABLE_CHECKS: ReadonlySet<CheckGroup> = new Set([
  "at organization",
  "contacts card",
  "guessed person",
  "name",
  "same person",
  "voice",
]);

/**
 * His word that the open question `ref` is not worth asking ("I don't care", answering it through Ask Life): one
 * `check-dismissed` line, `note` his words; it is never asked again. Refused for a card with answers of its own.
 */
export async function dismissCheckByHisWord(
  correction: Record<string, unknown>,
  note: string
) {
  const { ref } = correction;
  if (typeof ref !== "string") {
    throw new Error("Not done: give the question's `ref`.");
  }
  const check = await openCheckOf(ref);
  if (!DISMISSABLE_CHECKS.has(check.group)) {
    throw new Error(
      `Not done: a ${check.group} card is answered with its own options; his Later (\`deferred\`) puts it off.`
    );
  }
  return [await recordCorrection({ kind: "check-dismissed", note, ref })];
}

/**
 * His correction, through the connector (his token) or Ask Life's door (`words`, his own words of the ask): his Later
 * on a check (`deferred`), his dismissal of one of Life's own questions (`check-dismissed`), a mark or change on a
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
  if (correction.kind === "check-dismissed") {
    return await dismissCheckByHisWord(correction, words);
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
  // His older "I don't care" on a name is only read until its migration: his "I don't care" now is a `check-dismissed`.
  if ((said as { kind?: unknown } | null)?.kind === "not-worth-naming") {
    throw new Error(
      "Not done: `not-worth-naming` is no longer written; use `check-dismissed` on the question's ref."
    );
  }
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
  closeWhole = true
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
  let attention: unknown;
  if (matterId) {
    attention = closeWhole
      ? recordAttentionControl(matterId, {
          kind: isDropped ? "dismiss" : "handled",
        })?.matter
      : endAttentionSteps(
          matterId,
          open.map((s) => s.ref),
          isDropped
        );
  }
  return [
    ...closed,
    ...(observations.length > 0
      ? [
          await recordCorrection({
            kind: "outdated",
            note,
            observations,
            ...(isDropped ? { outcome: "dropped" } : {}),
          }),
        ]
      : []),
    ...(attention ? [attention] : []),
  ];
}

/**
 * His word on who moves next on matter `id` (`matter-holder`): `owner` is his "I'm handling it" (Life starts nothing
 * on it), `life` his hand-back, the only way control returns. The version written, none when it changed nothing (his
 * take of what he already holds), so his app knows whether its take took it. Refused on a matter outside the
 * attention store.
 */
function holdByHisWord(id: string, holder: unknown) {
  if (holder !== "owner" && holder !== "life") {
    throw new Error("Not done: `holder` is `owner` or `life`.");
  }
  const held = recordAttentionControl(id, {
    kind: holder === "owner" ? "take" : "hand_back",
  });
  if (!held) {
    throw new Error(`Not done: ${id} is not a matter Life works on.`);
  }
  return held.isWritten ? [held.matter] : [];
}

/**
 * His word on whether matter `id` was worth his attention (`matter-feedback`): `feedback` `useful`, `not_useful`, or
 * null to take his mark back; what the observer reads on it, and the gate on its cards. The version written, none
 * when it changed nothing. Refused on a matter outside the attention store.
 */
function markByHisWord(id: string, feedback: unknown) {
  const parsed = AttentionFeedback.nullable().safeParse(feedback);
  if (!parsed.success) {
    throw new Error(
      "Not done: `feedback` is `useful`, `not_useful` or null (his mark taken back)."
    );
  }
  const marked = recordAttentionControl(id, {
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
 * card is hidden meanwhile (`isAttentionMoveHidden`). The version written. Refused on a closed matter, a past `until`,
 * or a matter outside the attention store.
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
  const later = recordAttentionControl(
    v.id,
    until === undefined
      ? { kind: "defer" }
      : { kind: "snooze", until: String(until) }
  );
  if (!later) {
    throw new Error(`Not done: ${v.id} is not a matter Life works on.`);
  }
  return [later.matter];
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
  const isAttention = Boolean(findAttentionMatter(v.id));
  // ponytail: an item ticked then cleared from his list counts here but is left unticked (`changeMatterTodoItems`);
  // a matter of only such items says reopened and stays closed. Read the item's state here if that ever shows up.
  if (ticked.length === 0 && !isAttention) {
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
  const note = typeof said.note === "string" ? said.note : "Reopened.";
  const undone = await changeMatterTodoItems(
    ticked,
    note,
    "undone",
    (done, of, key) => report({ done, key, of, step: "todo_items_reopened" })
  );
  const written = await recordCorrection(line);
  const reopened = isAttention ? reopenAttentionMatter(v.id) : undefined;
  report({ step: "recorded" });
  return [...undone, written, ...(reopened ? [reopened] : [])];
}

/**
 * `outdated`: the matter is done, or with `outcome` `dropped` won't be done (his Drop), and every step still open, or
 * ended only by a link (until his word, as on a Looks done matter), closes (`endByHisWord`). `matter-direction` (his goal or next step), `matter-important` (his mark, on or off),
 * `matter-icon` (his icon, or null: Life picks again) and `matter-project` (a project of his directory): pinned to
 * every step the matter holds; the line written is the new state. Returns what was written, reporting its plan and steps
 * (`report`, `mcp-tool.ts`): one per to-do item ticked (removed when dropped), then `recorded`.
 */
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
