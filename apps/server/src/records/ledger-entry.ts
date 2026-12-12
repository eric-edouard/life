import { z } from "zod";
import { AGENT_SERVICE_ID } from "../core/life-names";
import { isoDateTime, MadeBy } from "./fields";

// The actions ledger (memory/ledger.jsonl, docs/SCHEMA.md): what Life did on his request, his changes read back,
// and the agent's tasks.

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
 * His complaint (`isComplaint`) is one for the agent service with `complaint` instead: the agent service hands it to the caretaker.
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
    throw new Error(`${a.id} names no agent`);
  }
  return agent;
}

/** A task's own line (the agent's update, an old nudge or steer), not something done on his request: the one test. */
export const isTaskLine = (a: LedgerEntry) =>
  (TASK_LINES as readonly string[]).includes(a.kind);

/** A line that records no change of its own: a write's intent (its outcome follows), a to-do item's baseline (apps/server/src/host/watcher/inbound.ts). */
export const isBookkeeping = (a: LedgerEntry) =>
  a.result === "intent" || a.kind === "import";

/**
 * His complaint: his words through Ask Life on what Life got wrong (`complainThroughAskLife`), an ask of the agent service with
 * `after.complaint` (the card on his screen: its ref and cause, the card as Life read it then; his `report` tick), which the agent service hands to the caretaker.
 * The one rule of its visibility: never listed (`isListed`: a day, the nightly, a matter's steps), fed (the change feed)
 * or pulled (`asksFor`); his words and the card reach the caretaker alone, through its door.
 */
export const isComplaint = (a: LedgerEntry) =>
  a.kind === "ask" && a.after.complaint !== undefined;

/**
 * His spoken or told ask: a "hey Life" span the hearing recorded (`host/watcher/hear.ts`), an ask of the agent service with the `conversation` it
 * was said in, which the agent service routes to one agent (`agent-service/main-session/spoken-and-told-ask-intake.ts`); or his words through Ask Life that the
 * main session handed to one agent (`forward_owner_ask_to_agent`), with the assignment they go `to`. Never pulled (`asksFor`): the agent service
 * reads it itself, as it does his complaints.
 */
export const isSpokenOrForwardedOwnerAsk = (a: LedgerEntry) =>
  a.kind === "ask" &&
  a.after.agent === AGENT_SERVICE_ID &&
  (a.after.conversation !== undefined || a.after.to !== undefined);

/**
 * What his complaint names besides his words (`after.complaint`): the card on his screen, its `ref` (empty when none),
 * the decision as Life read it then (`decision`; null when none or it had left) and its own `cause` (none on his words alone);
 * his tick on "Send an anonymized report to the developer" (`report`). Lines from before 22 Nov 2026, his press of
 * "Wrong…" on the phone, also hold the card he saw (`shown`, a digest) and whether Life's read was it (`isAsShown`).
 */
export interface Complaint {
  cause?: string;
  decision: unknown;
  isAsShown?: boolean;
  /** The card's kind, the stage that made it and that stage's prompt, frozen when he complained (`stageOf`). */
  kind: string;
  prompt: string | null;
  ref: string;
  report: boolean;
  shown?: string;
  stage: string;
}

/** His complaint's own fields, or undefined for any other line. */
export const complaintOf = (a: LedgerEntry) =>
  isComplaint(a) ? (a.after.complaint as Complaint) : undefined;

/** What the day's and the nightly's Actions list: neither a task's own line, bookkeeping nor his complaint. */
export const isListed = (a: LedgerEntry) =>
  !(isTaskLine(a) || isBookkeeping(a) || isComplaint(a));

/** A line whose outcome stands: done, or found already done. */
export const stands = (a: LedgerEntry) =>
  a.result === "ok" || a.result === "duplicate";

/** One line saying what an action did and on which of his words: the nightly's Actions section and `read_day`. */
export function entryLine(a: LedgerEntry) {
  const was = a.before?.title ?? a.target;
  const changed = Object.entries(a.after)
    .map(([k, v]) => `${k} ${v}`)
    .join(", ");
  const kinds: Partial<Record<LedgerEntry["kind"], string>> = {
    add: `“${a.after.title}”${a.after.list ? ` in ${a.after.list}` : ""}`,
    // Until 19 Oct Life also emailed Instinct; those lines stay in ledger.jsonl.
    auto_add: `the auto-add permission ${a.after.on ? "on" : "off"}`,
    done: `done “${was}”`,
    edit: a.after.title
      ? `“${was}” → “${a.after.title}”`
      : `“${was}”: ${changed}`,
    instinct: `to Instinct: “${a.after.subject}”`,
    remove: `removed “${was}”`,
    restore: `restored ${a.target}`,
    undone: `reopened “${was}”`,
  };
  const what =
    a.kind === "ask"
      ? `to ${askedAgent(a)}${a.after.title ? `: “${a.after.title}”` : ""}${a.after.confidence === "low" ? " (low confidence)" : ""}`
      : (kinds[a.kind] ?? a.kind);
  const outcome = {
    duplicate: ` duplicate of #${a.target.split(":")[1]}`,
    failed: ` FAILED: ${a.error}`,
    // Never listed (`isBookkeeping`): its outcome is the next line.
    intent: " (not answered)",
    // A partial (done, a private step such as the section failed) is ok with its error.
    ok: a.error ? ` (${a.error})` : "",
  }[a.result];
  const by = a.instruction
    ? `← “${a.instruction.quote}”`
    : "changed on the to-do list itself";
  return `${what} ${by}${outcome}`;
}
