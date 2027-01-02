import { z } from "zod";

import { AGENT_SERVICE_ID } from "../core/life-names";
import { isoDateTime, MadeBy } from "./fields";

// The actions ledger (memory/ledger.jsonl, docs/SCHEMA.md): what Life did on his request, his changes read back,
// and the agent's tasks.

/** A derived told ask handing over a Start's words (on a held matter, or asked in his own words); the Start itself is already listed. */
const isDerivedStartHeldAsk = (a: LedgerEntry): boolean => {
  const ref = a.instruction?.ref;
  return (
    a.kind === "ask" &&
    a.after.agent === AGENT_SERVICE_ID &&
    a.after.agentChange === undefined &&
    typeof a.after.to === "string" &&
    a.after.to.length > 0 &&
    typeof ref === "string" &&
    ref.startsWith(START_HELD_REF_PREFIX) &&
    ref.length > START_HELD_REF_PREFIX.length
  );
};

export const TASK_LINES = ["update", "reply", "nudge", "steer"] as const;

/** What `changeTodoItem` does to a to-do item. undone: ticked back open; restore: a removed one back from Recently Deleted, into `list`. */
export const TODO_CHANGE_KINDS = [
  "add",
  "edit",
  "done",
  "remove",
  "undone",
  "restore",
] as const;

/**
 * One thing Life did outside itself on the owner's clear request (memory/ledger.jsonl): the only history of its
 * writes. `ref` is where his words are; `before` and `after` the to-do item's fields; `target` what was touched. An ask
 * (`kind` ask, `target` `AGENT_WORD`) has `after` {agent, confidence, conversation?, turns?, title?, parent?}; its agent is
 * the agent service (`AGENT_SERVICE_ID`; another agent's name on asks until 21 Nov 2026): his spoken ask has `conversation`
 * (`isSpokenOrForwardedOwnerAsk`); one from `change_registered_agent` has `agentChange` (`AgentChange`), which the agent service applies.
 * Historical complaint asks (`isComplaint`) stay parseable and unlisted (`isListed`).
 * `TASK_LINES` have no `instruction` and its id as `target`: the agent's updates and replies until 2 Nov 2026, Life's nudges and his steers until 20 Oct; they only parse now.
 * A reply (`after` {text}) is what the agent told him; one on no task targets `chat`.
 */
export const LedgerEntry = z
  .object({
    after: z.record(z.string(), z.unknown()),
    at: isoDateTime,
    before: z.record(z.string(), z.unknown()).optional(),
    // Also "partial: <failed step>" on an add or edit that was done but lost a private field (result ok).
    error: z.string().optional(),
    id: z.string().regex(/^entry_[0-9a-f]{12}$/),
    instruction: z
      .object({ at: isoDateTime, quote: z.string(), ref: z.string() })
      .strict()
      .optional(),
    // "instinct": an email to Instinct, until 19 Oct. "auto_add": his words in a Claude session turning the auto-add permission
    // on or off (`after.on`), the latest one standing.
    kind: z.enum([
      ...TODO_CHANGE_KINDS,
      "ask",
      "auto_add",
      // A to-do item Life links without a change: the first sync's baseline, or fields it learns (apps/server/src/host/watcher/inbound.ts).
      "import",
      "instinct",
      ...TASK_LINES,
    ]),
    // "intent": a write outside Life is about to make (`attempt`, change-todo-item.ts), recorded before it (its outcome is a later line with the same id).
    result: z.enum(["ok", "failed", "duplicate", "intent"]),
    schemaVersion: z.literal(1),
    // "<prefix>:<id>" (an item of the actions backend: "reminder:<numericId>", "gtask:<list>/<task>"), "<prefix>:new" (a failed add), `AGENT_WORD` (an ask), a task's id (its lines), "chat" (a reply on no task) or "mailto:<address>" (Instinct, until 19 Oct).
    target: z.string(),
    // An ask heard in his speech: where the time went (spoke = instruction.at, recorded = at). `ended`: his last turn of
    // it ended; `arrived`: the voice server's feed had brought all of it. Until 19 Oct, a heard request's `heard`, `modelMs`, `actMs`.
    timing: z
      .object({
        actMs: z.int().optional(),
        arrived: isoDateTime,
        ended: isoDateTime.optional(),
        heard: isoDateTime.optional(),
        modelMs: z.int().optional(),
      })
      .strict()
      .optional(),
    // A model step (until 19 Oct, the hearing), or who passed his words on; "watch": the watcher (a "hey Life" heard, a "hey <agent>" until 21 Nov 2026; a nudge or a steer until 20 Oct);
    // "todo_list": his own change read back from Reminders (apps/server/src/host/watcher/inbound.ts), state only, never his words.
    via: z.union([
      MadeBy,
      z.enum(["connector", "todo_list", "session", "watch"]),
    ]),
    why: z.string(),
  })
  .strict();

export type LedgerEntry = z.infer<typeof LedgerEntry>;

export type Instruction = NonNullable<LedgerEntry["instruction"]>;

/** The agent an ask is for (`after.agent`, every ask has one since `agents-2026-10-31`); throws on a line without. */
export function askedAgent(a: LedgerEntry) {
  const { agent } = a.after;
  if (typeof agent !== "string") {
    throw new TypeError(`${a.id} names no agent`);
  }
  return agent;
}

/** Line `a` as a history shows it, without Life's note for the worker (`context`, on a forward or a start): it may restate what he deleted since. */
export function withoutHandedContext(a: LedgerEntry): LedgerEntry {
  const { agentChange, context: _, ...after } = a.after;
  if (typeof agentChange !== "object" || agentChange === null) {
    return { ...a, after };
  }
  return {
    ...a,
    after: { ...after, agentChange: { ...agentChange, context: undefined } },
  };
}

/** A task's own line (the agent's update, an old nudge or steer), not something done on his request: the one test. */
export const isTaskLine = (a: LedgerEntry) =>
  (TASK_LINES as readonly string[]).includes(a.kind);

/** A line that records no change of its own: a write's intent (its outcome follows), a to-do item's baseline (apps/server/src/host/watcher/inbound.ts). */
export const isBookkeeping = (a: LedgerEntry) =>
  a.result === "intent" || a.kind === "import";

/**
 * A historical complaint ask (`after.complaint`): stays unlisted (`isListed`: a day, the nightly, a matter's steps),
 * excluded from the change feed, and never pulled (`asksFor`).
 */
export const isComplaint = (a: LedgerEntry) =>
  a.kind === "ask" && a.after.complaint !== undefined;

/**
 * His spoken or told ask: a "hey Life" span the hearing recorded (`host/watcher/hear.ts`), an ask of the agent service with the `conversation` it
 * was said in, which the agent service routes to one agent (`agent-service/main-session/spoken-and-told-ask-intake.ts`); or his words through Ask Life that the
 * main session handed to one agent (`forward_owner_ask_to_agent`), with the assignment they go `to`. Never pulled (`asksFor`): the agent service
 * reads it itself.
 */
export const isSpokenOrForwardedOwnerAsk = (a: LedgerEntry) =>
  a.kind === "ask" &&
  a.after.agent === AGENT_SERVICE_ID &&
  (a.after.conversation !== undefined ||
    a.after.to !== undefined ||
    a.after.trigger === "press" ||
    a.after.markedWakeEnd !== undefined);

/** Why a wake his phone marked ended with no ask of his words (`host/watcher/spoken-ask/wake/marked-wake-ends.ts`): someone else's voice, a voice not identified as his, no request after the wake, or its words never written down. */
export type MarkedWakeEnd =
  | "notYou"
  | "voiceUnknown"
  | "noRequest"
  | "wordsFailed";

/** Instruction ref prefix for a told ask derived from a Start (`startOnHisWords`): on an already-held matter, or asked in his own words through Ask Life. */
export const START_HELD_REF_PREFIX = "start-held:";

/** What the day's, the nightly's, the action log's and a matter's Actions list: neither a task's own line, bookkeeping, his complaint nor a derived start-held forward. */
export const isListed = (a: LedgerEntry) =>
  !(
    isTaskLine(a) ||
    isBookkeeping(a) ||
    isComplaint(a) ||
    isDerivedStartHeldAsk(a)
  );

/** A line whose outcome stands: done, or found already done. */
export const stands = (a: LedgerEntry) =>
  a.result === "ok" || a.result === "duplicate";

/** One line saying what an action did and on which of his words: the nightly's Actions section and `read_day`. */
export function entryLine(a: LedgerEntry) {
  const textOf = (v: unknown): string =>
    typeof v === "string" ||
    typeof v === "number" ||
    typeof v === "boolean" ||
    v === null ||
    v === undefined
      ? String(v)
      : JSON.stringify(v);
  const isPresent = (v: unknown): boolean =>
    v !== undefined && v !== null && v !== false && v !== "" && v !== 0;
  const was = a.before?.title ?? a.target;
  const changed = Object.entries(a.after)
    .map(([k, v]) => `${k} ${textOf(v)}`)
    .join(", ");
  const kinds: Partial<Record<LedgerEntry["kind"], string>> = {
    add: `“${textOf(a.after.title)}”${isPresent(a.after.list) ? ` in ${textOf(a.after.list)}` : ""}${isPresent(a.after.due) ? ` due ${textOf(a.after.due)}` : ""}`,
    // Until 19 Oct Life also emailed Instinct; those lines stay in ledger.jsonl.
    auto_add: `the auto-add permission ${isPresent(a.after.on) ? "on" : "off"}`,
    done: `done “${textOf(was)}”`,
    edit: isPresent(a.after.title)
      ? `“${textOf(was)}” → “${textOf(a.after.title)}”`
      : `“${textOf(was)}”: ${changed}`,
    instinct: `to Instinct: “${textOf(a.after.subject)}”`,
    remove: `removed “${textOf(was)}”`,
    restore: `restored ${a.target}`,
    undone: `reopened “${textOf(was)}”`,
  };
  const what =
    a.kind === "ask"
      ? `to ${askedAgent(a)}${isPresent(a.after.title) ? `: “${textOf(a.after.title)}”` : ""}${a.after.confidence === "low" ? " (low confidence)" : ""}`
      : (kinds[a.kind] ?? a.kind);
  const outcome = {
    duplicate: ` duplicate of #${a.target.split(":")[1]}`,
    failed: ` FAILED: ${a.error}`,
    // Never listed (`isBookkeeping`): its outcome is the next line.
    intent: " (not answered)",
    // A partial (done, a private step such as the section failed) is ok with its error.
    ok: a.error !== undefined && a.error !== "" ? ` (${a.error})` : "",
  }[a.result];
  const by = a.instruction
    ? `← “${a.instruction.quote}”`
    : a.kind === "auto_add"
      ? `(${a.why})`
      : "changed on the to-do list itself";
  return `${what} ${by}${outcome}`;
}
