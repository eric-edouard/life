import type { Correction } from "../../records/correction";
import type { Supersession } from "../../records/supersession";

// When an observation stops being current: a newer one replaced it, or his word (an `outdated` correction) retired it,
// until his later Reopen of its matter (`matter-reopened`). Pure.

/** A supersession as `observationStatusOf` reads it: a line of supersessions.jsonl, or one his `outdated` correction retires (`outdatedBy`). */
export type Retirement = Omit<Supersession, "madeBy"> & { dropped?: true };

/**
 * Observations a newer one replaced (memory/supersessions.jsonl), or he said are outdated (`by` itself): id -> the first
 * retirement recorded whose `by` is still current (a replacement re-read away no longer retires anything).
 */
export const retiredBy = (list: Retirement[], current: Set<string>) =>
  new Map(
    list
      .filter((s) => current.has(s.by))
      .toReversed() // the first recorded wins: a later entry overwrites
      .map((s): [string, Retirement] => [s.observation, s])
  );

/**
 * What his `outdated` corrections retire (true then, not anymore), as extraction retires a fact later evidence closed:
 * kept as history, not wrong. `by` is the observation itself (no successor: readers of `by` skip it); `why` his words.
 * One his later `matter-reopened` pins is lifted (`reopenedAtOf`): the latest of his words on it wins.
 */
export const outdatedBy = (corrections: Correction[]): Retirement[] => {
  const reopened = reopenedAtOf(corrections);
  return corrections.flatMap((c) =>
    c.kind === "outdated"
      ? c.observations
          .filter(
            (id) => !(Date.parse(reopened.get(id) ?? "") > Date.parse(c.at))
          )
          .map((id) => ({
            at: c.at,
            by: id,
            observation: id,
            schemaVersion: 1 as const,
            validTo: c.at.slice(0, 10), // his word's UTC day (a local day needs zones.ts, which imports this file)
            why: c.note ?? "outdated",
            ...(c.outcome === "dropped" ? { dropped: true as const } : {}),
          }))
      : []
  );
};

/** When he last reopened each step (`matter-reopened`), by its ref: the latest of his Reopens pinning it. Pure. */
export const reopenedAtOf = (corrections: readonly Correction[]) =>
  new Map(
    corrections
      .flatMap((c) => {
        if (c.kind === "matter-reopened") {
          return c.steps.map((ref): [string, string] => [ref, c.at]);
        }
        if (c.kind === "observations-restored") {
          return c.observations.map((ref): [string, string] => [ref, c.at]);
        }
        return [];
      })
      .toSorted((a, b) => Date.parse(a[1]) - Date.parse(b[1])) // the latest last: it overwrites
  );

/** What an agent's report says: `agent:<name>`, or a mail from his agents' report senders (`isReportSender`, by handle). */
export const isAgentReportSpeaker =
  (isReportSender: (handle: string) => boolean) => (speaker: string) =>
    speaker.startsWith("agent:") ||
    (speaker.startsWith("unknown:") &&
      isReportSender(speaker.slice("unknown:".length)));

/**
 * His agents' reports are never a step he owes (his ruling of 5 Dec 2026): each to-do, promise or wait read from one is
 * retired as of its own instant, so its matter's card never asks it. Pure.
 */
export const agentReportsRetiredOf = (
  observations: readonly {
    at: string;
    id: string;
    speaker: string;
    type: string;
  }[],
  isReport: (speaker: string) => boolean
): Retirement[] =>
  observations
    .filter(
      (o) =>
        ["to_do", "promise", "waiting_on_someone"].includes(o.type) &&
        isReport(o.speaker)
    )
    .map((o) => ({
      at: o.at,
      by: o.id,
      observation: o.id,
      schemaVersion: 1 as const,
      validTo: o.at.slice(0, 10),
      why: "His agents' report: never a step he owes.",
    }));
