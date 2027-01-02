import { z } from "zod";

import type { AgentRole } from "../core/agent-role";
import { InstanceId, SelectionOption } from "../core/model-selection";

// The agent service's shapes (apps/server/src/agent-service/, docs/glossary.md): a registered agent's wait and what its turns report.

/** Whether a client's `text_matches` compiles. */
const isPattern = (source: string) => {
  try {
    return Boolean(new RegExp(source));
  } catch {
    return false;
  }
};

const optionalText = z.string().optional();
const optionalFlag = z.boolean().optional();
const optionalNumber = z.number().optional();

/**
 * Which events an agent waits for: one filter for the connector's poll and a registered agent's wait, matched in one
 * place (`matcherOf` over `Matchable`, `events/event-match.ts`, whose rules say what a field an event cannot answer does).
 * Messages (`message.received`): who wrote it, in which apps or chat, the account of his it reached, group or 1:1, his own or others', and a pattern on its text;
 * the calls that ended in the same chats (`call.ended`); and, for a registered agent's wait, an event channel's
 * events, by name in `channels`, by `quantity` between `above` and `below`, by a pattern (a payment's,
 * `payment.booked`; an arrival's line, `stay.arrived`; a recorded conversation's words, `conversation.recorded`), by
 * who was on it (`person`, on a channel that says so), and by a place (`latitude`, `longitude`, `radius_m`: an
 * arrival's point within the radius); every event by a window (`after`, `before`). The connector's poll takes, per
 * event, the keys it can answer.
 */
export const EventFilter = z
  .object({
    above: optionalNumber.describe(
      "With `quantity`: only when it is more than this"
    ),
    account: z
      .string()
      .max(320)
      .optional()
      .describe(
        "Only mail that reached this account of {{owner}}'s: any of its addresses, aliases included (an unknown one is refused with {{owner}}'s accounts)"
      ),
    after: z.iso
      .datetime()
      .optional()
      .describe("Only events still going at or after this instant (ISO)"),
    before: z.iso
      .datetime()
      .optional()
      .describe("Only events begun before this instant (ISO)"),
    below: optionalNumber.describe(
      "With `quantity`: only when it is less than this"
    ),
    channels: z
      .array(z.string())
      .optional()
      .describe("Only these apps; every one by default"),
    chat: optionalText.describe(
      "Only this chat: its key, as `read_chat_history` gives it"
    ),
    from_me: optionalFlag.describe(
      "Only {{owner}}'s own messages (true) or only others' (false); omit for both"
    ),
    is_group: optionalFlag.describe(
      "Only group chats (true) or only 1:1 chats (false); mail and the apps that can't tell (LINE, Instagram, Messenger, LinkedIn, Telegram) match neither"
    ),
    latitude: z
      .number()
      .min(-90)
      .max(90)
      .optional()
      .describe("With `longitude`: only events within `radius_m` of here"),
    longitude: z
      .number()
      .min(-180)
      .max(180)
      .optional()
      .describe("With `latitude`: only events within `radius_m` of here"),
    meaning: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe(
        "What is said in any wording or language (may take a few minutes; not with `payments`, `places`, `quantity`, coordinates, `is_group` or `account`). Combined with `person`, `chat`, `channels`, `from_me` or `text_matches`, both must hold"
      ),
    person: optionalText.describe(
      "Who: a name, handle or person id. Matches who wrote it; on {{owner}}'s own messages, the other side of a 1:1 chat or a mail's recipients"
    ),
    quantity: optionalText.describe(
      "The name of a quantity the event holds, compared with `above` and `below`"
    ),
    radius_m: z
      .number()
      .positive()
      .optional()
      .describe(
        "With `latitude` and `longitude`: how near, in meters (100 by default, as `read_places_visited`'s `radiusM`), sized to the place and to how {{owner}} arrives: a building or a door ~100; a neighbourhood or a station on foot 500 to 1,000; a city by car or train its whole area (tens of km); by plane its airport, or the whole region. Check where {{owner}} is now and how {{owner}} travels first (`read_places_visited`, {{owner}}'s calendar, bookings)"
      ),
    text_matches: z
      .string()
      .max(200)
      .refine(isPattern, "not a regular expression")
      .optional()
      .describe("A regular expression its text must match, any case"),
  })
  .strict();
export type EventFilter = z.infer<typeof EventFilter>;

/**
 * Whether `f` holds a key only a message answers (its chat, his own, his account, group or 1:1): an event channel's event
 * never matches it. `from_me: false` is none: no event is his, so every one matches it (`matcherOf`). The one rule for
 * both a wait's refusal (`wait-filters.ts`) and its lines (`wakesOnOf`).
 */
export const hasMessageKeys = (f: EventFilter) =>
  (f.chat !== undefined && f.chat !== "") ||
  f.from_me === true ||
  f.account !== undefined ||
  f.is_group !== undefined;

/**
 * A filter of a registered agent's wait (never the connector's poll or a matter's watch): an `EventFilter` with how long
 * its events must be quiet before they wake (`settle_seconds`, else a minute) and whether it stands
 * (`standing`: kept by every later `set_assignment_wake_conditions` until `end_standing` or the work's end).
 */
export const WaitFilter = EventFilter.extend({
  settle_seconds: z
    .number()
    .int()
    .min(0)
    .max(1200)
    .optional()
    .describe(
      "How long events must be quiet before they wake you, in seconds (at most 20 minutes): longer for a chatty person or matter; the longest your wait names holds for all of it, else {{owner}}'s default"
    ),
  standing: z
    .literal(true)
    .optional()
    .describe(
      'Keep this filter in every later wait until {{owner}} lifts it (`end_standing`): {{owner}}\'s "watch this whole chat"'
    ),
}).strict();
export type WaitFilter = z.infer<typeof WaitFilter>;

/** A wait filter as the one matcher and a matter's watch take it: its `EventFilter` keys alone. Pure. */
export const eventFilterOf = ({
  settle_seconds: _s,
  standing: _t,
  ...f
}: WaitFilter): EventFilter => f;

/** What an active registered agent waits for: messages, and one deadline (`until`), with its reason. */
export const AgentWait = z
  .object({
    events: z.array(WaitFilter).max(20),
    reason: z.string().min(1).max(200),
    until: z.iso.datetime(),
  })
  .strict();
export type AgentWait = z.infer<typeof AgentWait>;

/** A link in a line he reads: a web address or a Life ref, bare or as Markdown. */
const LINK = /https?:\/\/|www\.|life:|\]\(/i;
/** A tool's name in a line he reads: a `snake_case` word (`set_assignment_wake_conditions`, `mcp__life__fetch`). */
const TOOL_NAME = /\b[a-z][a-z0-9]*_[a-z0-9_]+\b/i;

/** An assignment's quiet line (docs/glossary.md): what its agent does now and when it expects the work done, given on `set_assignment_wake_conditions` or `replace_matter_work_notes`; `doing` given replaces both. */
export const QuietLine = z.object({
  doing: z
    .string()
    .min(1)
    .max(80)
    .refine(
      (t) => !LINK.test(t),
      "`doing` holds no link: say what you do in plain words"
    )
    .refine(
      (t) => !TOOL_NAME.test(t),
      "`doing` names no tool: say what you do in plain words"
    )
    .optional()
    .describe(
      "What you are doing now, in a few plain words {{owner}} reads on {{owner}}'s phone (`Sorting 2023`); replaces your last line with `eta`"
    ),
  eta: z.iso
    .datetime()
    .optional()
    .describe("When you expect the whole work done (ISO), with `doing`"),
});
export type QuietLine = z.infer<typeof QuietLine>;

/** A registered agent's status: `active` (a turn running or waiting), `stopped` (restarts on his word only), or done with. */

/** Whether an agent in `role` takes no subject but its own (no move to it, no re-point): any standing one. */
export const hasFixedSubject = (role: AgentRole | null) => role !== null;

/** Whether an agent in `role` is never woken by the clock (the main session or the one-shot post-update turn), so it holds no wait. */
export const isWokenOnlyByHisWords = (role: AgentRole | null) =>
  role === "main" || role === "plugin_chat" || role === "host_update";

/** Who opened an assignment: he did (`owner`: his word, his Start), or the agent service did itself (`agent_service`, automatic assignment). */
export type OpenedBy = "owner" | "agent_service";

/** How an agent turn ended: it set a wait or finished, the agent service set the default wait, it failed (its process failed, or ended unheard), the main session replied to his words (`replied`), or the agent service helper was stopped under it (`cut`: not a failure, its wake is owed again). */
export type TurnOutcome =
  | "replied"
  | "waited"
  | "finished"
  | "default_wait"
  | "failed"
  | "cut";

/**
 * His word about a registered agent (`change_registered_agent`), as stored in his ask for the agent service (`after.agentChange`):
 * start one (on a matter's `steps`, its anchors, which go to the worker that takes the matter, `selectWorkerOf`; with
 * none, a new worker), stop, resume, re-point (onto a matter's `steps`), rename (`name`), change its
 * model, move (`hand_over`: a matter's `steps` to a new agent on a `runtime` or to the `agent` he names; or an `agent`
 * to a `runtime`). The agent service applies it once (`agent-service/moves/agent-changes.ts`, a move in `agent-service/moves/agent-moves.ts`).
 */
export const AgentChange = z
  .object({
    action: z.enum([
      "start",
      "stop",
      "resume",
      "re_point",
      "rename",
      "change_model",
      "hand_over",
    ]),
    agent: z
      .string()
      .regex(/^agt_[0-9a-f]+$/)
      .optional(),
    /** What Life adds to a start's words for the worker (what "that" was, files, findings): Life's own note, never his words. */
    context: z.string().min(1).max(8000).optional(),
    folder: z.string().min(1).optional(),
    /** The matter he named, by its id, beside its `steps`: kept on the assignment (`matter_id`), it settles a tie between matters sharing steps. */
    matter: z.string().min(1).optional(),
    model: z.string().min(1).optional(),
    name: z.string().min(1).max(60).optional(),
    /** Its model's options, by T3's ids (an effort, a mode), as the agent choices list them. */
    options: z.array(SelectionOption).min(1).optional(),
    /** A project id from `truth/` (start): makes this worker the lasting owner of that project. */
    project: z.string().min(1).optional(),
    /** A T3 instance id, as the agent choices list it (`ModelSelection.instanceId`). */
    runtime: InstanceId.optional(),
    steps: z.array(z.string().min(1)).min(1).optional(),
  })
  .strict();
export type AgentChange = z.infer<typeof AgentChange>;

const WALL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/u;
const RING_TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/u;
export const DAY_NAMES = [
  "mon",
  "tue",
  "wed",
  "thu",
  "fri",
  "sat",
  "sun",
] as const;

export const isWall = (s: string) => {
  try {
    Temporal.PlainDateTime.from(s);
    return WALL.test(s);
  } catch {
    return false;
  }
};

/** A wall time, `YYYY-MM-DDTHH:MM`, read in the reminder's zone. */
export const WallTime = z
  .string()
  .refine(isWall, "a wall time, YYYY-MM-DDTHH:MM, with no offset");
const HourMinute = z.string().regex(RING_TIME, "HH:MM");

/** A schedule's fields, before they are checked together (`TimedSchedule` / `ReminderSchedule`). */
export const ScheduleFields = z.strictObject({
  at: z.union([WallTime, z.iso.datetime()]),
  between: z.strictObject({ from: HourMinute, to: HourMinute }).optional(),
  days: z.array(z.enum(DAY_NAMES)).min(1).optional(),
  every: z
    .strictObject({
      n: z.int().min(1).max(100_000),
      unit: z.enum(["minute", "hour", "day", "week", "month", "year"]),
    })
    .optional(),
  look: z.enum(["good_moment", "already_done"]).optional(),
  monthDays: z
    .array(
      z
        .int()
        .min(-31)
        .max(31)
        .refine((d) => d !== 0)
    )
    .min(1)
    .optional(),
  times: z.array(HourMinute).min(1).optional(),
  until: WallTime.optional(),
});
type ScheduleFieldsValue = z.infer<typeof ScheduleFields>;

export const isByTheClock = (s: Pick<ScheduleFieldsValue, "every">) =>
  s.every?.unit === "minute" || s.every?.unit === "hour";

const scheduleProblemOf = (s: ScheduleFieldsValue) => {
  const hasDays = s.days !== undefined || s.monthDays !== undefined;
  if (
    s.every === undefined &&
    (hasDays || s.times !== undefined || s.between !== undefined)
  ) {
    return "days, monthDays, times and between need `every`";
  }
  if (s.between !== undefined && !isByTheClock(s)) {
    return "`between` goes with every minute or hour";
  }
  if (s.between !== undefined && s.between.from >= s.between.to) {
    return "`between` starts before it ends, the same day";
  }
  if (s.times !== undefined && isByTheClock(s)) {
    return "`times` goes with every day, week, month or year";
  }
  if (s.every !== undefined && !isByTheClock(s) && !isWall(s.at)) {
    return "a day's schedule starts at a wall time";
  }
  if (s.look !== undefined && (isByTheClock(s) || !isWall(s.at))) {
    return "`look` goes with one wall time, or every day, week, month or year";
  }
  return undefined;
};

/**
 * A reminder's schedule as stored. `at`: its first time, a wall time where he is (or in the reminder's own zone), or an
 * instant (ending in Z) for a duration he said ("in 20 minutes"), which no trip or clock change moves. With `every`, it
 * repeats from there: `days` and `monthDays` keep only those days (both: "the first Monday" is mon and 1 to 7), `times`
 * several times a day, `between` the hours a minute or hour repetition runs each day, `until` its end. With `look` `good_moment` its times
 * don't ring: from each on, a turn looks for a good moment (docs/glossary.md, "judged reminder"). With `already_done`
 * they ring, and a turn looks shortly before each whether it is already done (`isLookedBefore`).
 */
export const TimedSchedule = ScheduleFields.superRefine((s, ctx) => {
  const problem = scheduleProblemOf(s);
  if (problem !== undefined) {
    ctx.addIssue({ code: "custom", message: problem });
  }
});
export type TimedSchedule = z.infer<typeof TimedSchedule>;

/** Recurring wall-time schedule for a worker's wait (`set_assignment_wake_conditions` / `MatterWatch`): `TimedSchedule` without reminder-only `look`. */
export const WaitSchedule = TimedSchedule.refine(
  (s) => s.look === undefined,
  "`look` is for reminders only"
);
export type WaitSchedule = z.infer<typeof WaitSchedule>;

const isZone = (zone: string) => {
  try {
    Temporal.Instant.fromEpochMilliseconds(0).toZonedDateTimeISO(zone);
    return true;
  } catch {
    return false;
  }
};

/** An IANA time zone (e.g. `Asia/Bangkok`, `Europe/Paris`); omit to follow the owner's current zone. */
export const WaitScheduleZone = z
  .string()
  .min(1)
  .max(80)
  .refine(isZone, "not a valid IANA time zone");

/** Stored cursor value for an assignment's standing recurring wait schedule. */
export const StoredWaitSchedule = z.strictObject({
  schedule: WaitSchedule,
  zone: WaitScheduleZone.optional(),
});
export type StoredWaitSchedule = z.infer<typeof StoredWaitSchedule>;
