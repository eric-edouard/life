import { DAY, iso } from "../../core/clock";
import { digest } from "../../core/hash";
import type { MatterStepNow } from "./matter-steps";

/** Window for revisiting a changed matter policy. */
export const POLICY_LOOKBACK_DAYS = 14;

/** The steps he owes, that a card asks: a task of his (`to_do`), a promise, an item open in his to-do list; never a wait on someone. */
export const OWED_BY_HIM: MatterStepNow["kind"][] = [
  "promise",
  "to_do",
  "todo_item",
];

/** Whether a step of `kind` is one he owes (`OWED_BY_HIM`), whatever record holds it. */
export const isOwedByHim = (kind: string) =>
  (OWED_BY_HIM as readonly string[]).includes(kind);

/** Private recheck after the latest event: spread deterministically over 14 days, or 30/90 for quiet matters. Owner-owed steps stay within 14 days; this never interrupts him (`quiet-step-never-looked-at`). */
export function matterRecheckOf(m: {
  id: string;
  lastEventAt: string;
  sources?: readonly { at: string }[];
  steps: readonly { ending?: string; kind?: string }[];
}): string {
  const atMs = Date.parse(m.lastEventAt);
  const quietMs =
    atMs - Math.max(...(m.sources ?? []).map((s) => Date.parse(s.at)), 0);
  const isHisStepOpen = m.steps.some(
    (s) => isOwedByHim(s.kind ?? "to_do") && !s.ending
  );
  const spread =
    (isHisStepOpen
      ? undefined
      : [90, 30].find((days) => quietMs >= days * DAY)) ?? 14;
  const offset = 1 + (Number.parseInt(digest("sha256", m.id, 8), 16) % spread);
  return iso(atMs + offset * DAY);
}
