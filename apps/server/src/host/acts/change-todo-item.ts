import { join } from "node:path";

import { z } from "zod";

import { clock, HOUR } from "../../core/clock";
import { digest } from "../../core/hash";
import { appendJsonl } from "../../core/jsonl";
import { oneAtATime, oneAtATimeAcross } from "../../core/lock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { LIFE_STATE_DIR } from "../../core/paths";
import { TimedOut } from "../../core/proc";
import { mayHaveHappened } from "../../core/refused";
import { refuseOutwardInCopy } from "../../core/replay";
import { nameKey, normalize } from "../../memory/identity/party";
import { readLedger } from "../../memory/ledger/read-ledger";
import { endStepsOnRecords } from "../../memory/matters/matter-controls";
import { LEDGER } from "../../memory/store/memory-paths";
import { localDate } from "../../memory/time/zone-store";
import { kindOf } from "../../memory/units/sources";
import type { Instruction } from "../../records/ledger-entry";
import { LedgerEntry, stands } from "../../records/ledger-entry";
import type { Observation } from "../../records/observation";
import { TOP_AT } from "../../records/unit";
import type { Done } from "../../todo-list/backend";
import {
  backend,
  intended,
  lacks,
  write,
  reminderZone,
} from "../../todo-list/backend";
import { Change, UnconfirmedAdd } from "../../todo-list/contract";
import {
  isTickedOrRemoved,
  isTickOrRemoval,
  openTodoItemsOf,
  todoItemsOf,
} from "../../todo-list/todo-items-from-ledger";
import { ownerSpoke } from "../../voice-server/voice-server-feed";
import { withStore } from "../../voice-server/voice-store";
import { actFailedReport, sendReport } from "../outputs/report";

// What Life does outside itself on the owner's clear request: each change to his items in the actions backend (Apple
// Reminders or Google Tasks, `backend.ts`) is one `changeTodoItem`, which decides it, has `write` make it, records it as a ledger entry
// (memory/ledger.jsonl) and hands a failure back to its caller (by email to him only for his own matter taps). Nothing here reads his words: the callers (the CLI, the
// connector) decide that he asked.

export const entryId = (ref: string, kind: string, title: string) =>
  `entry_${digest("sha1", `${ref}|${kind}|${normalize(title) || nameKey(title)}`, 12)}`;

/** What a client passes (a Claude session through the CLI, a chat through the connector): a change, his words that asked for it, and why. */
export const AskedChange = Change.extend({
  said: z.string().min(3).describe("The owner's own words that asked for it"),
  why: z.string().default("asked in a Claude session"),
});
export type AskedChange = z.infer<typeof AskedChange>;

interface InstructedChange {
  change: Change;
  instruction: Instruction;
  via: LedgerEntry["via"];
  why: string;
}

/** The open item an add would repeat (the same title), so nothing is written: the one duplicate check, for every caller. Its target. */
export function duplicateOf(
  c: Change,
  open: { target: string; title: string }[]
) {
  return c.kind === "add"
    ? open.find((r) => nameKey(r.title) === nameKey(c.title))?.target
    : undefined;
}

/** How long an add that never settled (its list app timed out, or the process died) holds a new add of its title. */
export const UNSETTLED_ADD_HOLD_MS = HOUR;

/**
 * The add of this title whose outcome is unknown, from the last `UNSETTLED_ADD_HOLD_MS`: an intent line with no outcome
 * line after it. Whatever its ref, a new add of the title waits on it: it may still land, and once the list app answers
 * the sync reads it back, so `duplicateOf` finds it. Pure.
 */
export function unsettledAddOf(
  lines: readonly LedgerEntry[],
  title: string,
  now: string
) {
  const settled = new Set(
    lines.filter((l) => l.result !== "intent").map((l) => l.id)
  );
  return lines.findLast(
    (l) =>
      l.kind === "add" &&
      l.result === "intent" &&
      !settled.has(l.id) &&
      nameKey(typeof l.after.title === "string" ? l.after.title : "") ===
        nameKey(title) &&
      Date.parse(now) - Date.parse(l.at) < UNSETTLED_ADD_HOLD_MS
  );
}

/** One to-do write at a time across every process (CLI, gateway, watcher): dedupe and write never race. */
const todoChanging = oneAtATimeAcross(
  join(LIFE_STATE_DIR, "todo-change.lock"),
  50
);

/**
 * Does one change and records it in memory/ledger.jsonl; a failure is recorded too, and comes back to the caller, who
 * owns it. The same words asking for the same thing change it once (the old record comes back), unless that try failed:
 * then they try again. A write the list app never answered (`TimedOut`) may still land: it stays an intent and throws
 * `may have happened`, and holds a new add of its title (`unsettledAddOf`).
 */
export async function changeTodoItem(
  a: InstructedChange
): Promise<LedgerEntry> {
  const { change: c, instruction } = a;
  refuseOutwardInCopy("a change to his to-do list");
  // Refused before anything is recorded; a target it cannot read fails as usual, below.
  const b = backend();
  const no = lacks(c, b);
  if (no.length > 0) {
    throw new Error(`${b.label} cannot do this (no ${no.join(", ")})`);
  }
  if (c.kind === "add" || c.kind === "edit") {
    const zone = reminderZone();
    for (const due of [c.due, ...(c.subtasks ?? []).map((s) => s.due)]) {
      if (typeof due !== "string") continue;
      try {
        if (due.includes(":"))
          Temporal.PlainDateTime.from(due).toZonedDateTime(zone, {
            disambiguation: "reject",
          });
        else Temporal.PlainDate.from(due);
      } catch {
        throw new Error(
          `Invalid or ambiguous due date or time in ${zone}. Choose another time.`
        );
      }
    }
  }
  if (c.kind !== "add" && (c.target === undefined || c.target === "")) {
    throw new Error(
      `a ${c.kind} needs the to-do item's id (\`target\`, from read_open_todo_items)`
    );
  }
  if (c.kind === "restore" && (c.list === undefined || c.list === "")) {
    throw new Error(
      "a restore needs the to-do item id and the list to put it in"
    );
  }
  const id = entryId(instruction.ref, c.kind, c.title);
  const action = await todoChanging(async () => {
    const actions = readLedger();
    const old = actions.find((x) => x.id === id && stands(x));
    if (old) {
      return old;
    }
    // Read from the ledger (apps/server/src/todo-list/todo-items-from-ledger.ts), never from Reminders: his hand-made ones are there once sync read them.
    const ledger = c.kind === "add" ? actions : [];
    const open = openTodoItemsOf(ledger, b.prefix).map((it) => ({
      target: it.target,
      title: typeof it.fields.title === "string" ? it.fields.title : "",
    }));
    const same = duplicateOf(c, open);
    const ref = (item: string | number) => `${b.prefix}:${item}`;
    const line = (done: Done, result: LedgerEntry["result"]): LedgerEntry => ({
      ...done,
      at: clock().toISOString(),
      id,
      instruction,
      kind: c.kind,
      result,
      schemaVersion: 1,
      via: a.via,
      why: a.why,
    });
    const tried = { after: intended(c), target: ref(c.target ?? "new") };
    const unsure =
      same !== undefined && same !== ""
        ? undefined
        : unsettledAddOf(ledger, c.title, clock().toISOString());
    if (unsure) {
      const until = new Date(
        Date.parse(unsure.at) + UNSETTLED_ADD_HOLD_MS
      ).toISOString();
      throw mayHaveHappened(
        `“${c.title}” may already be on the list: its add at ${unsure.at} never got an answer. Check read_open_todo_items; add it again only if it is still missing after ${until}.`
      );
    }
    if (same !== undefined && same !== "") {
      const dup = line(
        { after: { title: c.title }, target: same },
        "duplicate"
      );
      appendJsonl(LEDGER, LedgerEntry, [dup]);
      return dup;
    }
    if (backend() !== b)
      throw new Error(
        "The selected list changed. Check settings before trying again."
      );
    // Recorded before the write: whatever happens next, Reminders showing this value is Life's doing, never his (#69).
    return await attempt(line(tried, "intent"), () => write(c, b));
  });
  if (action.result === "intent") {
    throw mayHaveHappened(
      `${c.kind} “${c.title}”: ${action.error}. Check read_open_todo_items before trying again.`
    );
  }
  return action;
}

/**
 * One write outside Life as its ledger lines: the intent first, so a try that never ended is never taken for one that
 * didn't happen, then its outcome (`run`'s own fields over the intent's, or its error). Every such write goes here.
 */
export async function attempt(
  intent: LedgerEntry,
  run: () => Promise<Partial<LedgerEntry> | undefined>
): Promise<LedgerEntry> {
  appendJsonl(LEDGER, LedgerEntry, [intent]);
  let done: LedgerEntry;
  try {
    done = { ...intent, ...(await run()), result: "ok" };
  } catch (error) {
    // Unknown, not failed: the intent stays the last line, so the fold keeps its fields unsettled until sync reads them.
    if (error instanceof TimedOut || error instanceof UnconfirmedAdd) {
      return { ...intent, error: error.message };
    }
    done = { ...intent, error: errorOf(error).error, result: "failed" };
  }
  done.at = clock().toISOString();
  appendJsonl(LEDGER, LedgerEntry, [done]);
  if (done.result === "ok") {
    endStepsOfTodoLines([done]);
  }
  return done;
}

/**
 * The items ledger lines `lines` (just written) left closed, their matters' steps ended in the log by code the same
 * minute (`endStepsOnRecords`): dropped when removed without being ticked. An item only `lost` (purged, or moved to a
 * shared list) ends nothing: that is no act of his. A failure is logged, never thrown: the
 * ledger line stands; fold-close closes the matter once its last actionable step ends.
 */
export function endStepsOfTodoLines(lines: readonly LedgerEntry[]) {
  try {
    const items = todoItemsOf(readLedger());
    endStepsOnRecords(
      lines.flatMap((l) => {
        const it = items.get(l.target);
        return it && isTickedOrRemoved(it)
          ? [
              {
                at: it.closedAt ?? l.at,
                dropped:
                  it.fields.deleted === true && it.fields.completed !== true,
                // The tick or removal itself: it proves a matter over that the item's own line raised.
                ...(isTickOrRemoval(l) &&
                  l.id !== it.key && { proofRef: l.id }),
                ref: it.key,
              },
            ]
          : [];
      }),
      { by: "code" }
    );
  } catch (error) {
    log("run.error", { ...errorOf(error), step: "todo.matter-steps" });
  }
}

/** The instruction of a request a client makes, not his recorded speech: his words, the time now, and a ref of its own, so each request acts. */
export const requested = (
  via: string,
  quote: string,
  at = clock().toISOString()
) => ({ at, quote, ref: `${via}:${at}` });

/** `changeTodoItem` for a request that comes from a client (`requested`). */
export function changeAskedTodoItem(
  { said, why, ...change }: AskedChange,
  via: "connector" | "session"
) {
  return changeTodoItem({
    change,
    instruction: requested(via, said),
    via,
    why,
  });
}

/** The most one tick takes: both backends' commands are killed after a minute (`exec`'s default). */
export { MIN as TICK_LIMIT_MS } from "../../core/clock";

/** What his word does to a matter's to-do items: the change it makes, and why (the ledger's line). */
const MATTER_CHANGE = {
  deleted: { change: "remove", why: "he deleted them from memory" },
  done: { change: "done", why: "his matter marked done" },
  remove: { change: "remove", why: "his step dropped" },
  restore: { change: "restore", why: "his Drop undone" },
  undone: { change: "undone", why: "his matter reopened" },
} as const;

/**
 * Changes the to-do items `keys` (their ledger keys, as a matter's steps name them) on his word `said` about their
 * matter: ticks them (`done`), removes them from his list (`remove`: his Drop, won't be done), or unticks the ticked
 * ones still on it (`undone`: his Reopen), puts removed ones back into their list (`restore`: his Undo of a Drop), one `changeTodoItem` each, in turn, `onChanged` after each. One his lists no longer
 * have (`lost`) is left out: nothing there to change, and his word stands without it. Refused,
 * changing none, when one is an item of another list app than this install's; a change the list app refused throws its
 * error, the ones before it standing. None to change: nothing asked of the list app, even one turned off.
 */
export async function changeMatterTodoItems(
  keys: readonly string[],
  said: string,
  kind: keyof typeof MATTER_CHANGE,
  onChanged?: (done: number, of: number, key: string) => void
) {
  const items = [...todoItemsOf(readLedger()).values()].filter(
    (it) =>
      keys.includes(it.key) &&
      it.fields.lost !== true &&
      (kind !== "undone" ||
        (it.fields.completed === true && it.fields.deleted !== true)) &&
      (kind !== "restore" || it.fields.deleted === true)
  );
  if (items.length === 0) {
    return [];
  }
  const b = backend();
  const foreign = items.find((it) => !it.target.startsWith(`${b.prefix}:`));
  if (foreign) {
    throw new Error(`Not done: ${foreign.key} isn't an item of ${b.label}.`);
  }
  const changed: LedgerEntry[] = [];
  for (const it of items) {
    const title = typeof it.fields.title === "string" ? it.fields.title : "";
    const change = await changeAskedTodoItem(
      {
        kind: MATTER_CHANGE[kind].change,
        ...(kind === "restore"
          ? { list: typeof it.fields.list === "string" ? it.fields.list : "" }
          : {}),
        said,
        target: it.target.slice(b.prefix.length + 1),
        title,
        why: MATTER_CHANGE[kind].why,
      },
      "connector"
    );
    if (change.result === "failed") {
      // His own tap or word on a matter, with no agent to own the failure: he hears of it. A deletion reports all it left at once (`deletion-door.ts`).
      if (kind !== "deleted") {
        await sendReport(`action/${change.id}`, actFailedReport(change));
      }
      throw new Error(`Not done: ${title}: ${change.error}`);
    }
    changed.push(change);
    onChanged?.(changed.length, items.length, it.key);
  }
  return changed;
}

// An outcome belongs to its intent's day. A failed attempt can be tried again.
function automaticAdds(actions: readonly LedgerEntry[]) {
  const adds = new Map<string, LedgerEntry>();
  const unanswered: LedgerEntry[] = [];
  for (const a of actions) {
    if (a.kind !== "add" || a.instruction?.ref.startsWith("obs_") !== true) {
      continue;
    }
    const intent = adds.get(a.id);
    if (
      intent?.result === "intent" &&
      (a.result === "intent" || a.result === "duplicate")
    ) {
      unanswered.push(intent);
    }
    if (a.result === "failed") {
      adds.delete(a.id);
    } else {
      adds.set(a.id, intent && a.result === "ok" ? { ...a, at: intent.at } : a);
    }
  }
  return [...unanswered, ...adds.values()];
}

export const autoAddedFrom = (actions: readonly LedgerEntry[], obs: string) =>
  automaticAdds(actions).find((a) => a.instruction?.ref === obs);

export const UNKNOWN_ADD =
  "Life couldn’t confirm whether a to-do was added. Turn this back on to allow new automatic adds.";

export function autoAddOffOf(
  actions: readonly LedgerEntry[],
  adds = automaticAdds(actions)
) {
  const grant = actions.findLastIndex((a) => a.kind === "auto_add");
  const on = actions[grant];
  if (on?.after.on !== true) {
    return "only his own words turn it on";
  }
  const keys = new Set<string>();
  for (const a of adds) {
    if (a.result === "intent" && actions.lastIndexOf(a) > grant) {
      return UNKNOWN_ADD;
    }
    if (a.result === "ok") {
      keys.add(a.id);
    }
  }
  const undone = [...todoItemsOf(actions).values()].some(
    (it) =>
      keys.has(it.key) && Date.parse(it.removedAt ?? "") >= Date.parse(on.at)
  );
  return undone ? "he undid one of its to-do items" : undefined;
}

/** The flood guard on automatic to-dos; below it, his words and the agent's judgment decide. */
export const AUTO_ADDS_A_DAY = 20;

/**
 * Why the auto-add permission (his yes, decision 2 of the 21 Oct review) may not add a to-do item from this observation, or
 * nothing when it may. All of it derived from the ledger: it is off until his words in a Claude session turn it on
 * (`setAutoAdd`, the latest such line standing), and off again once a to-do item it added was removed after that (his undo),
 * it adds at most `AUTO_ADDS_A_DAY` (his local day), only from his current importance-3 to-do or promise in a voice server
 * turn the store credits to him now (`mine`); a shared list is the backend's `shared`, checked last (it reads his lists).
 */
export function autoAddRefusal(g: {
  actions: readonly LedgerEntry[];
  mine: boolean;
  now: string;
  o: Pick<Observation, "importance" | "source" | "type">;
  state: string;
}): string | undefined {
  const made = automaticAdds(g.actions);
  const off = autoAddOffOf(g.actions, made);
  if (off) {
    return `the auto-add permission is off: ${off}`;
  }
  if (g.state !== "active") {
    return `the observation is ${g.state}, not current`;
  }
  if (g.o.importance !== TOP_AT || !["to_do", "promise"].includes(g.o.type)) {
    return "only his importance-3 to-dos and promises";
  }
  if (kindOf(g.o.source.channel) !== "voice" || !g.mine) {
    return "only from a turn the voice server credits to his voice";
  }
  const today = localDate(g.now);
  return made.filter(
    (a) => a.result !== "duplicate" && localDate(a.at) === today
  ).length >= AUTO_ADDS_A_DAY
    ? `already ${AUTO_ADDS_A_DAY} today`
    : undefined;
}

/** Turns the auto-add permission on (his words in a Claude session) or off (his "stop", also through the agent: off only takes authority away), his `autoAdd` setting through the gate (`changeSetting`, never the registered agent: `OWNER_WRITES`): one ledger line, the latest standing. */
export function setAutoAdd(on: boolean, said: string): Promise<LedgerEntry> {
  const instruction = requested("session", said);
  const line: LedgerEntry = {
    after: { on },
    at: instruction.at,
    id: entryId(instruction.ref, "auto_add", `${on}`),
    instruction,
    kind: "auto_add",
    result: "ok",
    schemaVersion: 1,
    target: "auto_add",
    via: "session",
    why: "the owner's words",
  };
  appendJsonl(LEDGER, LedgerEntry, [line]);
  return Promise.resolve(line);
}

/** What the auto-add permission may set: an add's title, list (always named: its sharing is checked), due and section, nothing else. */
export const AutoAdded = Change.pick({
  due: true,
  list: true,
  section: true,
  title: true,
})
  .extend({ kind: z.literal("add"), list: z.string() })
  .strict();
export type AutoAdded = z.infer<typeof AutoAdded>;

/** One auto-add at a time: the cap and the dedupe read the ledger, and only `changeTodoItem` appends to it. */
const autoAdding = oneAtATime();

/**
 * The auto-add permission's add (the connector's `change_todo_item` with `obs`), from the observation as `read_observation` reads it: the
 * instruction is the observation itself (its id, his quote, when he said it), never words a client passes, and the
 * turn's credit and the list's sharing are re-read now. It binds the connector only, not what the agent does in its terminal.
 */
export function autoAddTodoItem(
  {
    observation: o,
    status,
  }: { observation: Observation; status: { state: string } },
  change: AutoAdded
) {
  return autoAdding(async () => {
    const actions = readLedger();
    const old = autoAddedFrom(actions, o.id);
    if (old?.result === "intent") {
      throw mayHaveHappened(
        "This automatic add was never confirmed. It won’t be repeated."
      );
    }
    if (old) {
      return old;
    }
    const no = autoAddRefusal({
      actions,
      // A chat or mail ref is no turn: never his voice.
      mine: await withStore((s) => ownerSpoke(s, o.source.ref)),
      now: clock().toISOString(),
      o,
      state: status.state,
    });
    if (no !== undefined) {
      throw new Error(`Not done: ${no}.`);
    }
    // His Reminders are read only once everything else allows it.
    if (await backend().shared(change.list)) {
      throw new Error("Not done: the list is shared: that needs his words.");
    }
    return await changeTodoItem({
      change,
      instruction: { at: o.at, quote: o.quote, ref: o.id },
      via: "connector",
      why: "the standing grant: the owner's own spoken to-do",
    });
  });
}
