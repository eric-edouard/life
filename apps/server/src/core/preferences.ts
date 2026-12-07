import { z } from "zod";

// His preferences: how soon Life asks, pushes, wakes and adds, each set by his word through `change_setting`
// (`SettingChange.preferences`; `null` puts one back to its default). Only Life's pacing: a safety rule (the send guard,
// a send only as the exact draft he tapped, what leaves the Mac, Face ID before a send) is never one.

const FIELDS = {
  /** A step he owes asks him (blocks his inbox) from this many days before its due day (`askOfStep`). */
  askWithinDays: z.number().int().min(0).max(30),
  /** The most to-do items the auto-add permission adds in one of his days (`autoAddRefusal`); 0 pauses it. */
  autoAddDaily: z.number().int().min(0).max(20),
  /** The popup reminder on Life's appointments, minutes before (`appointmentDraft`); 0 is none. */
  calendarReminderMinutes: z.number().int().min(0).max(1440),
  /** The least impact a matter needs to interrupt him; below it, quiet (`matterGateOf`). Uncertain stays quiet. */
  minInterruptImpact: z.enum(["low", "medium", "high"]),
  /** How long a wake on his own promise waits for him to do it himself (`isOwnPromiseWaitingOf`); 0 wakes at once. */
  ownPromiseWaitHours: z.number().int().min(0).max(72),
  /** A card's push is time-sensitive this many hours before its deadline (`pushLevelOf`); 0 never by deadline alone. */
  urgentWithinHours: z.number().int().min(0).max(48),
  /** How long new events must be quiet before they wake an agent (`nextWakeOf`); a wait's filter may ask longer (`settle_seconds`). */
  wakeSettleSeconds: z.number().int().min(0).max(600),
};

/** As `settings.json` holds them: a key left out is its default, never written (`PREFERENCE_DEFAULTS`). */
export const Preferences = z.object(FIELDS).partial().strict();
export type Preferences = z.infer<typeof Preferences>;

export const PREFERENCE_DEFAULTS: Required<Preferences> = {
  askWithinDays: 3,
  autoAddDaily: 3,
  calendarReminderMinutes: 30,
  minInterruptImpact: "medium",
  ownPromiseWaitHours: 3,
  urgentWithinHours: 3,
  wakeSettleSeconds: 300,
};

const resettable = <T extends z.ZodType>(t: T) => t.nullable().optional();
/** His change to them: a value sets it, `null` puts it back to its default. */
export const PreferenceChange = z
  .object({
    askWithinDays: resettable(FIELDS.askWithinDays),
    autoAddDaily: resettable(FIELDS.autoAddDaily),
    calendarReminderMinutes: resettable(FIELDS.calendarReminderMinutes),
    minInterruptImpact: resettable(FIELDS.minInterruptImpact),
    ownPromiseWaitHours: resettable(FIELDS.ownPromiseWaitHours),
    urgentWithinHours: resettable(FIELDS.urgentWithinHours),
    wakeSettleSeconds: resettable(FIELDS.wakeSettleSeconds),
  })
  .strict();

/** `before` with `change` applied, nulls dropped; none left is `null`, so the key leaves `settings.json`. Pure. */
export function preferencesAfter(
  before: Preferences | undefined,
  change: z.infer<typeof PreferenceChange>
): Preferences | null {
  const after = Object.fromEntries(
    Object.entries({ ...before, ...change }).filter(
      ([, v]) => v !== null && v !== undefined
    )
  );
  return Object.keys(after).length > 0 ? after : null;
}

/** How one key's change reads in the owner changes: its new value, and what it was. Pure. */
export function preferenceChangeLineOf(
  key: keyof Preferences,
  value: unknown,
  before: Preferences | undefined
) {
  const old = before?.[key];
  const was =
    old === undefined
      ? `default ${JSON.stringify(PREFERENCE_DEFAULTS[key])}`
      : JSON.stringify(old);
  return value === null
    ? `preferences.${key} reset to default ${JSON.stringify(PREFERENCE_DEFAULTS[key])} (was ${was})`
    : `preferences.${key} set to ${JSON.stringify(value)} (was ${was})`;
}
