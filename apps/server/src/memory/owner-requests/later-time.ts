import { clock, daysBefore } from "../../core/clock";
import type { StoredDraft } from "../asks/draft";
import { HOME_LATER_FOR, isHomeLaterOf } from "../intake/arrival-home";
import { decidingOf } from "../ledger/instructions";
import { dayStart, wall, zoneNow } from "../time/zone-store";
import { decisionInstructionsOf } from "./owner-request-problems";
import type { RequestForOwner } from "./requests-for-owner";
import { readSubmittedRequestById } from "./submitted-requests";

// When his Later on a check ends (`laterOf`): the time his `later` instruction names, read on the same instructions the
// gate reads (`decisionInstructionsOf`), else Life's own time.

/** The times of day a `later` instruction may name in words, as HH:MM. */
const TIMES_OF_DAY: readonly [RegExp, string][] = [
  [/\bmorning\b/i, "09:00"],
  [/\b(?:noon|lunch)\b/i, "12:00"],
  [/\bafternoon\b/i, "14:00"],
  [/\bevening\b/i, "18:00"],
  [/\b(?:tonight|night)\b/i, "20:00"],
];
const CLOCK_TIME = /\b(\d{1,2})(?::(\d\d))?\s*(am|pm)\b|\b(\d{1,2}):(\d\d)\b/i;

/** The time of day a `later` instruction's words name ("this evening", "at 7pm", "19:30"), as HH:MM; none when they name none. Pure. */
export function laterTimeOf(text: string) {
  const m = CLOCK_TIME.exec(text);
  if (m) {
    const h = Number(m[1] ?? m[4]) % 12;
    const hour = m[3]
      ? h + (m[3].toLowerCase() === "pm" ? 12 : 0)
      : Number(m[4]);
    const minute = m[2] ?? m[5] ?? "00";
    return hour < 24 ? `${String(hour).padStart(2, "0")}:${minute}` : undefined;
  }
  return TIMES_OF_DAY.find(([re]) => re.test(text))?.[1];
}

/** What his Later's timing reads of a check: its deadline, matter, draft and asking agent's project. */
export type LaterOn = Pick<RequestForOwner, "deadline"> & {
  draft?: StoredDraft | null;
  matter: { id: string } | null;
  project?: string | null;
};

/** Check `c` as his Later reads it: its matter (a new matter's is its ref), its draft, its decision's agent's project. */
export const laterOnOf = (c: RequestForOwner): LaterOn => ({
  deadline: c.deadline,
  draft: c.draft,
  matter: c.matter ?? (c.group === "new matter" ? { id: c.ref } : null),
  project:
    c.kind === "agent question"
      ? readSubmittedRequestById(c.ref)?.project
      : undefined,
});

/**
 * His `later` instruction in force on check `c` (`decidingOf`), its words, read as the gate reads his instructions
 * (`decisionInstructionsOf`: its matter's people and projects, its draft's chat and person, its agent's project): the
 * narrower one when both it and an older or newer one on everything stand.
 */
export function laterInstructionOf(c: LaterOn, now = clock()) {
  const lines = decidingOf(
    decisionInstructionsOf(
      { draft: c.draft, matter: c.matter?.id, project: c.project },
      now
    ),
    ["later"]
  );
  return (lines.findLast((i) => i.scope !== "all") ?? lines.at(-1))?.text;
}

/** Life's time for his Later before a deadline: 3 hours before it, never sooner than 30 minutes from now. */
const BEFORE_DEADLINE_MS = 3 * 3_600_000;
const SOONEST_MS = 30 * 60_000;

/**
 * Until when his Later holds check `c` from `now`: 24 hours when his newest `later` instruction on it names home
 * (`isHomeLaterOf`: his arrival home ends it sooner), else the next time of day it names (`laterTimeOf`), else tomorrow
 * 9:00 where he is; sooner before its deadline.
 */
export function laterOf(
  c: LaterOn,
  now = clock(),
  instruction = laterInstructionOf(c, now)
) {
  const zone = zoneNow();
  const today = wall(now.toISOString(), zone).day;
  const time = instruction && laterTimeOf(instruction);
  const at = (day: string, hm: string) => dayStart(day, zone, hm).getTime();
  const nextAt = time
    ? [at(today, time), at(daysBefore(today, -1), time)].find(
        (t) => t > now.getTime()
      )
    : at(daysBefore(today, -1), "09:00");
  const next =
    instruction && isHomeLaterOf(instruction)
      ? now.getTime() + HOME_LATER_FOR
      : nextAt;
  const due = c.deadline
    ? Math.max(
        Date.parse(c.deadline) - BEFORE_DEADLINE_MS,
        now.getTime() + SOONEST_MS
      )
    : Number.POSITIVE_INFINITY;
  return new Date(
    Math.min(next ?? now.getTime() + SOONEST_MS, due)
  ).toISOString();
}
