import { clock } from "../../core/clock";
import { notDone } from "../../core/refused";
import type { RequestForOwnerGroup } from "../../core/request-for-owner-group";
import {
  deletionsNow,
  readCorrections,
} from "../../memory/corrections/corrections";
import { recordCorrection } from "../../memory/corrections/record-corrections";
import { readLedger } from "../../memory/ledger/read-ledger";
import {
  endMatterSteps,
  endStepsOnRecords,
  isStoreBack,
  recordMatterControl,
  restoreMatter,
} from "../../memory/matters/matter-controls";
import {
  itemsToReopenOf,
  moveEndToUndoOf,
} from "../../memory/matters/matter-direct";
import { isOpenMatter } from "../../memory/matters/matter-events";
import { readMatterById } from "../../memory/matters/matter-index-reads";
import type { MatterStepNow } from "../../memory/matters/matter-steps";
import { matterOfSteps, openStepsOf } from "../../memory/matters/matter-steps";
import type { MatterView } from "../../memory/matters/matters";
import { readMatterBook } from "../../memory/matters/matters";
import {
  answerRequestForOwner,
  LATER,
} from "../../memory/needs-owner/answer-owner-request";
import { readPeople } from "../../memory/people/read-people";
import { dayNow } from "../../memory/time/zone-store";
import {
  Correction,
  RETIRED_MATTER_CORRECTION_KINDS,
} from "../../records/correction";
import { isoDateTime } from "../../records/fields";
import type { MatterControl, MatterNow } from "../../records/matter-event";
import { backendPrefix, canRestoreTodoItems } from "../../todo-list/backend";
import { todoItemsOf } from "../../todo-list/todo-items-from-ledger";
import { changeMatterTodoItems, TICK_LIMIT_MS } from "../acts/change-todo-item";
import type { ToolCall } from "../connector/tool-call";
import { readOpenRequestForOwner } from "../open-requests/open-requests";

// His word on a whole matter, by its id (`correct_memory` with `matter`): Life reads which of its steps he means as
// the matter stands now (`matterOf`), so his app never decides what is open or what a goal is pinned to.

/** What an answer is given on top of its send, its Start and its ticks: the reads and the write. */
export const QUICK_MS = 5000;

/** The most the ticks of his word on the steps `open` may take: one per to-do item (`TICK_LIMIT_MS`). */
export const ticksLimitMsOf = (open: readonly MatterStepNow[]) =>
  open.filter((s) => s.kind === "todo_item").length * TICK_LIMIT_MS;

/** Corrections written only by Life's own doors (`delete_from_memory`, move endings, undo/reopen), never `correct_memory` or `bun life memory correct`. */
const FORBIDDEN_DIRECT_CORRECTION_KINDS: ReadonlyMap<string, string> = new Map([
  [
    "deleted",
    "`deleted` goes through `delete_from_memory` (preview, then confirm), never `correct_memory`.",
  ],
  [
    "move-ended",
    "`move-ended` is written by Life's own move-ending path, never `correct_memory`.",
  ],
  [
    "observations-restored",
    "`observations-restored` is written by Life's own undo/reopen path, never `correct_memory`.",
  ],
]);

/** The corrections only his own word writes, whatever they name: reopening a matter, his Later on a check, and dismissing a question. */
const HIS_ONLY_KINDS = new Set([
  "matter-reopened",
  "deferred",
  "owner-request-dismissed",
]);

/** Whether a memory correction is his alone (his token, or his words through Ask Life), through `correctMatter`: one on a whole matter, or one of his marks. */
export const isHisOnly = (correction: Record<string, unknown>) =>
  correction.matter !== undefined ||
  HIS_ONLY_KINDS.has(String(correction.kind));

/**
 * His Later on the open card or question `ref` by his words through Ask Life (`deferred` at the main session's door: "I
 * don't care", "never mind"): the same Later his tap writes (`answerRequestForOwner`), its matter held with it, `note` his words.
 * Returns the lines written.
 */
export async function checkLaterByHisWord(
  correction: Record<string, unknown>,
  note: string
) {
  const { ref, until } = correction;
  if (typeof ref !== "string") {
    throw notDone("give the request's `ref`.");
  }
  const parsedUntil =
    until === undefined ? undefined : isoDateTime.safeParse(until);
  if (parsedUntil !== undefined && !parsedUntil.success) {
    throw notDone("`until` is a time to come (ISO), or left out.");
  }
  const { done } = await answerRequestForOwner(
    await readOpenRequestForOwner(ref),
    {
      note,
      options: [LATER],
      ...(parsedUntil === undefined ? {} : { until: parsedUntil.data }),
    },
    "session"
  );
  return done;
}

/** Life's own questions about who someone is: the checks his word may dismiss for good. Cards with answers of their own never are. */
const DISMISSIBLE_OWNER_REQUESTS: ReadonlySet<RequestForOwnerGroup> = new Set([
  "at organization",
  "contacts card",
  "guessed person",
  "name",
  "same person",
  "voice",
]);

/**
 * His word that the open question `ref` is not worth asking ("I don't care", answering it through Ask Life): one
 * `owner-request-dismissed` line, `note` his words; it is never asked again. Refused for a card with answers of its own.
 */
export async function dismissRequestByOwnerInstruction(
  correction: Record<string, unknown>,
  note: string
) {
  const { ref } = correction;
  if (typeof ref !== "string") {
    throw notDone("give the question's `ref`.");
  }
  const check = await readOpenRequestForOwner(ref);
  if (!DISMISSIBLE_OWNER_REQUESTS.has(check.group)) {
    throw notDone(
      `a ${check.group} request is answered with its own options; his Later (\`deferred\`) puts it off.`
    );
  }
  return [
    await recordCorrection({ kind: "owner-request-dismissed", note, ref }),
  ];
}

/**
 * His correction, through the connector (his token) or Ask Life's door (`words`, his own words of the ask): his Later
 * on a check (`deferred`), his dismissal of one of Life's own questions (`owner-request-dismissed`), a mark or change on a
 * whole matter (`correctMatter`), else written as given. Returns the lines written.
 */
export async function correctByHisWord(
  correction: Record<string, unknown>,
  words = typeof correction.note === "string" ? correction.note : "",
  report?: ToolCall["report"]
) {
  const forbidden = FORBIDDEN_DIRECT_CORRECTION_KINDS.get(
    String(correction.kind)
  );
  if (forbidden !== undefined) {
    throw notDone(forbidden);
  }
  // His Later on a card or question of the open requests (`ref`): the same Later his tap writes, its matter held with it.
  if (correction.kind === "deferred") {
    return await checkLaterByHisWord(correction, words);
  }
  if (correction.kind === "owner-request-dismissed") {
    return await dismissRequestByOwnerInstruction(correction, words);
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

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null;

/**
 * His correction, written once it parses and is not a retired matter-override kind: the door of his own words. An
 * `outdated` also ends the matter log's steps on its facts (`endStepsOnRecords`).
 */
export async function recordHisCorrection(said: unknown) {
  const kind = isRecord(said) && typeof said.kind === "string" ? said.kind : "";
  const forbidden = FORBIDDEN_DIRECT_CORRECTION_KINDS.get(kind);
  if (forbidden !== undefined) {
    throw notDone(forbidden);
  }
  if (RETIRED_MATTER_CORRECTION_KINDS.has(kind)) {
    throw notDone(
      `\`${kind}\` is retired (Life picks a matter's goal, importance, icon and projects itself).`
    );
  }
  // Its kind, fields and caps first; `recordCorrection` stamps it again.
  const parsed = Correction.parse({
    ...(isRecord(said) ? said : {}),
    at: clock().toISOString(),
    schemaVersion: 1,
  });
  const line = await recordCorrection(said);
  // His word that facts are done ends their matters' steps now (case step-ending-written-same-minute).
  if (parsed.kind === "outdated") {
    endStepsOnRecords(
      parsed.observations.map((ref) => ({
        at: parsed.at,
        dropped: parsed.outcome === "dropped",
        ref,
      })),
      { by: "owner" }
    );
  }
  return line;
}

/** His control on a matter as the matter log takes it: its kind and fields, Life stamping who, when and which matter. */
type HisControl =
  | { action: "take" | "hand_back" | "defer"; kind: "control" }
  | { action: "snooze"; kind: "control"; until: string }
  | { ending: "done" | "dropped"; kind: "closed"; refs: [] }
  | { kind: "reopened"; refs: [] };

/** His control as `recordMatterControl` takes it. */
const matterControlOf = (c: HisControl): MatterControl => {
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
 * His control `c` on matter `id`, by his words `said` when he gave some: his events in the matter log
 * (`recordMatterControl`). The matter as the log now reads it and whether this wrote it (`isWritten`; a control the
 * log refuses wrote nothing), or undefined when Life works on no such matter.
 */
function controlByHisWord(id: string, c: HisControl, said?: string) {
  const done = recordMatterControl(id, matterControlOf(c), { said });
  return done && { isWritten: done.isWritten, matter: done.now };
}

/** The action step of one to-do item closed by his word: ticked, or removed on his Drop. */
export const closedStepOf = (isDropped: boolean) =>
  isDropped ? ("todo_items_removed" as const) : ("todo_items_ticked" as const);

/**
 * His word that the steps `open` (`openStepsOf`) are done, or with `isDropped` won't be done (his Drop), through the
 * writers that already exist: their to-do items ticked, or removed from his list when dropped (`changeMatterTodoItems`, with
 * `note`, else Life's words saying he gave none), then their observations by one `outdated` correction (`outcome`
 * `dropped` when dropped), then the matter log's end (`storedEndOf`) and, on a card, its `move-ended`. Returns the lines
 * written; none when nothing is open any more.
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
  >,
  said?: string
) {
  const items = open.filter((s) => s.kind === "todo_item").map((s) => s.ref);
  const observations = open
    .filter((s) => s.kind !== "todo_item" && s.ref.startsWith("obs_"))
    .map((s) => s.ref);
  const closed = await changeMatterTodoItems(
    items,
    note ??
      `${isDropped ? "Dropped" : "Marked done"} (Life's words: he gave none).`,
    isDropped ? "remove" : "done",
    onClosed
  );
  const outdated =
    observations.length > 0
      ? await recordCorrection({
          kind: "outdated",
          note,
          observations,
          ...(isDropped ? { outcome: "dropped" } : {}),
        })
      : undefined;
  // The close, then at once (no other write between) what it closed, for his Undo (`moveEndToUndoOf`, #2479): a failure
  // before leaves the log open; `outdated` goes before both, since one after `move-ended` settles it.
  const stored =
    matterId !== undefined && matterId !== ""
      ? storedEndOf(matterId, open, isDropped, closeWhole, said)
      : undefined;
  // A Drop of items his list app can't put back (Google Tasks) has no Undo: none is offered.
  const isUndoable = !(isDropped && items.length > 0 && !canRestoreTodoItems());
  const ended =
    card !== undefined &&
    matterId !== undefined &&
    matterId !== "" &&
    open.length > 0 &&
    isUndoable
      ? await recordCorrection({
          items,
          kind: "move-ended",
          matter: matterId,
          note,
          steps: open.map((s) => s.ref),
          ...card,
          ...(isDropped ? { dropped: true } : {}),
          ...(stored?.eventId !== undefined && stored.eventId !== ""
            ? { matterEventId: stored.eventId }
            : {}),
        })
      : undefined;
  return [
    ...closed,
    ...(outdated ? [outdated] : []),
    ...(stored ? [stored.now] : []),
    ...(ended ? [ended] : []),
  ];
}

/** His end of the steps `open` in the matter store: the whole matter closed, else those steps ended; only a version this wrote (one left as it was is no change of his to report, nor for his Undo to put back). */
function storedEndOf(
  matterId: string,
  open: readonly MatterStepNow[],
  isDropped: boolean,
  closeWhole: boolean,
  said?: string
): { now: MatterNow; eventId?: string } | undefined {
  const done = closeWhole
    ? recordMatterControl(
        matterId,
        { kind: isDropped ? "dismiss" : "handled" },
        { said }
      )
    : endMatterSteps(
        matterId,
        open.map((s) => s.ref),
        isDropped,
        { said }
      );
  return done?.isWritten === true ? done : undefined;
}

/** Undo a tap only while its accepted end event and list items still permit restoration; retries cite that tap. */
export async function undoMoveEnd(ref: string) {
  const end = moveEndToUndoOf(
    readCorrections(),
    ref,
    isStoreBack,
    deletionsNow().refs
  );
  if (!end) {
    return undefined;
  }
  // Its items checked here, not in `moveEndToUndoOf`, so his refusal names the one that changed.
  const toChange = itemsToReopenOf(
    end,
    todoItemsOf(readLedger()),
    canRestoreTodoItems,
    backendPrefix()
  );
  if ("changed" in toChange) {
    throw notDone(
      `"${toChange.changed}" changed on your list since; nothing was undone.`
    );
  }
  // The log first: his reopens, refused (nothing written) when the matter moved since; a retry finds them written.
  const restored =
    end.matterEventId !== undefined && end.matterEventId !== ""
      ? restoreMatter(end.matter, end.matterEventId, end.steps)
      : undefined;
  if (!restored) {
    throw notDone("Life changed this matter since; nothing was undone.");
  }
  const note = `Undo of ${end.dropped ? "Drop" : "Mark step done"} (${ref}).`;
  const changed = await changeMatterTodoItems(
    toChange.keys,
    note,
    end.dropped ? "restore" : "undone"
  );
  const observations = end.steps.filter((step) => step.startsWith("obs_"));
  const lifted = observations.length
    ? await recordCorrection({
        kind: "observations-restored",
        note,
        observations,
      })
    : undefined;
  return [...changed, restored, ...(lifted ? [lifted] : [])];
}

/**
 * His word on who moves next on matter `id` (`matter-holder`): `owner` is his "I'm handling it" (Life starts nothing
 * on it), `life` his hand-back, the only way control returns. The version written, none when it changed nothing (his
 * take of what he already holds), so his app knows whether its take took it. Refused on a matter outside the
 * matter store.
 */
function holdByHisWord(id: string, holder: unknown) {
  if (holder !== "owner" && holder !== "life") {
    throw notDone("`holder` is `owner` or `life`.");
  }
  const held = controlByHisWord(id, {
    action: holder === "owner" ? "take" : "hand_back",
    kind: "control",
  });
  if (!held) {
    throw notDone(`${id} is not a matter Life works on.`);
  }
  return held.isWritten ? [held.matter] : [];
}

/**
 * His Later on open matter `v` (`matter-later`): with `until` (ISO, in the future), off his list and quiet until then
 * (`snooze`); without, until something about it changes (`defer`: new evidence re-offers it). Either way its your move
 * card is hidden meanwhile (`isMatterMoveHidden`). The version written. Refused on a closed matter, a past `until`,
 * or a matter outside the matter store.
 */
function laterByHisWord(v: MatterView, until: unknown) {
  if (!isOpenMatter(v)) {
    throw notDone(`${v.id} is closed; reopen it first.`);
  }
  const parsedUntil =
    until === undefined ? undefined : isoDateTime.safeParse(until);
  if (
    parsedUntil !== undefined &&
    !(parsedUntil.success && Date.parse(parsedUntil.data) > clock().getTime())
  ) {
    throw notDone("`until` is a time to come (ISO), or left out.");
  }
  const later = controlByHisWord(
    v.id,
    parsedUntil === undefined
      ? { action: "defer", kind: "control" }
      : { action: "snooze", kind: "control", until: parsedUntil.data }
  );
  if (!later) {
    throw notDone(`${v.id} is not a matter Life works on.`);
  }
  return [later.matter];
}

/** Reopen his matter through the log, untick its items and lift only its observations' outdated status. */
async function reopenByHisWord(
  v: MatterView,
  said: Record<string, unknown>,
  report: ToolCall["report"]
) {
  if (isOpenMatter(v)) {
    throw notDone(`${v.id} is open.`);
  }
  const current = readMatterById(v.id);
  if (
    !current ||
    (current.mergedInto !== undefined && current.mergedInto !== "")
  ) {
    throw notDone(`no matter ${v.id}.`);
  }
  const ticked = v.steps
    .filter(
      (s) =>
        s.kind === "todo_item" &&
        s.ending?.by === "todo_item" &&
        !s.ending.dropped
    )
    .map((s) => s.ref);
  report({
    limitSeconds: Math.ceil((ticked.length * TICK_LIMIT_MS + QUICK_MS) / 1000),
    plan: [
      ...(ticked.length > 0 ? (["todo_items_reopened"] as const) : []),
      "recorded",
    ],
  });
  const hisNote = typeof said.note === "string" ? said.note : undefined;
  const note = hisNote ?? "Reopened.";
  const undone = await changeMatterTodoItems(
    ticked,
    note,
    "undone",
    (done, of, key) => report({ done, key, of, step: "todo_items_reopened" })
  );
  const reopened = controlByHisWord(
    v.id,
    { kind: "reopened", refs: [] },
    hisNote
  );
  if (!(undone.length > 0 || reopened?.isWritten === true)) {
    throw notDone("the matter still reads closed.");
  }
  const observations = v.steps
    .map((s) => s.ref)
    .filter((ref) => ref.startsWith("obs_"));
  const lifted =
    reopened?.isWritten === true && observations.length > 0
      ? await recordCorrection({
          kind: "observations-restored",
          note,
          observations,
        })
      : undefined;
  report({ step: "recorded" });
  return [
    ...undone,
    ...(lifted ? [lifted] : []),
    ...(reopened?.isWritten === true ? [reopened.matter] : []),
  ];
}

/**
 * `outdated`: the matter is done, or with `outcome` `dropped` won't be done (his Drop), and every step still open, or
 * ended only by a link (until his word, as on a Looks done matter), closes (`endByHisWord`). Also `matter-reopened`,
 * `matter-holder` and `matter-later`. Returns what was written, reporting its plan and steps (`report`, `mcp-tool.ts`):
 * one per to-do item ticked (removed when dropped), then `recorded`.
 */
export async function correctMatter(
  correction: Record<string, unknown>,
  report: ToolCall["report"] = () => undefined
) {
  const { matter, ...said } = correction;
  const people = await readPeople();
  const book = await readMatterBook(people, dayNow());
  const matterId = typeof matter === "string" ? matter : "";
  const v = matterOfSteps(book, [matterId]);
  // Only the matter's own id: a step's would mark the whole matter holding it.
  if (!v || v.id !== matter) {
    const label = typeof matter === "string" ? matter : JSON.stringify(matter);
    throw notDone(`no matter ${label}; give a matter's id.`);
  }
  if (said.kind === "matter-holder") {
    if (!isOpenMatter(v)) {
      throw notDone(`${v.id} is closed; reopen it first.`);
    }
    return holdByHisWord(v.id, said.holder);
  }
  if (said.kind === "matter-later") {
    return laterByHisWord(v, said.until);
  }
  if (said.kind === "matter-reopened") {
    return await reopenByHisWord(v, said, report);
  }
  if (said.kind !== "outdated") {
    throw notDone(
      "`matter` goes with kind `outdated` (it is done), `matter-reopened`, `matter-holder` or `matter-later`."
    );
  }
  const open = openStepsOf(v);
  if (open.length === 0) {
    throw notDone(`nothing of ${v.id} is open.`);
  }
  if (said.outcome !== undefined && said.outcome !== "dropped") {
    throw notDone("`outcome` is `dropped` or left out.");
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
  const hisWords = typeof said.note === "string" ? said.note : undefined;
  const written = await endByHisWord(
    open,
    hisWords,
    (done, of, key) => report({ done, key, of, step: closedStepOf(isDropped) }),
    isDropped,
    v.id,
    true,
    undefined,
    hisWords
  );
  report({ step: "recorded" });
  return written;
}
