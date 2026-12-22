import { z } from "zod";

// His preferences: which cards interrupt him, his calendar's reminder, and where agents' spending stops, each a setting (`wire/settings/setting-definitions.ts`) changed
// through `changeSetting` (`null` puts one back to its default). Only Life's pacing: a safety rule (the send guard,
// a send only as the exact draft he tapped, what leaves the Mac) is never one.

const FIELDS = {
  /** The popup reminder on Life's appointments, minutes before (`appointmentDraft`); 0 is none. */
  calendarReminderMinutes: z.number().int().min(0).max(1440),
  /** How near its deadline an agent's card pushes whatever holds it but his `quiet` (`gateVerdictOf`). */
  cardDeadlineMarginHours: z.number().int().min(0).max(48),
  /** His interruption level: which of an agent's cards push (`gateVerdictOf`: `high` Urgent only, `medium` Important, `low` Everything), and the least impact a matter needs to lead his inbox (`matterGateOf`; uncertain stays quiet). */
  minInterruptImpact: z.enum(["low", "medium", "high"]),
  /** How long a wake that is not his answer waits once the month's amount is passed (`wakeDue`); 0 never slows. */
  pastMonthWakeDelayMinutes: z.number().int().min(0).max(1440),
  /** How many tool calls a turn may start past its spending stop's line before it is stopped (`t3-runtime.ts`). */
  callsPastSpendingStop: z.number().int().min(0).max(50),
  /** How many times the usual spending stop an important piece of work gets (`spendingStopOf`). */
  importantWorkStopTimes: z.number().int().min(1).max(10),
  /** A piece of work's spending stop, in percent of the month's amount, unless his budget says otherwise (`spendingStopOf`). */
  workSpendingStopPercent: z.number().min(0.1).max(100),
};

/** As `settings.json` holds them: a key left out is its default, never written (`PREFERENCE_DEFAULTS`). */
export const Preferences = z.object(FIELDS).partial().strict();
export type Preferences = z.infer<typeof Preferences>;

export const PREFERENCE_DEFAULTS: Required<Preferences> = {
  calendarReminderMinutes: 30,
  callsPastSpendingStop: 5,
  cardDeadlineMarginHours: 3,
  importantWorkStopTimes: 3,
  minInterruptImpact: "medium",
  pastMonthWakeDelayMinutes: 60,
  workSpendingStopPercent: 2,
};
