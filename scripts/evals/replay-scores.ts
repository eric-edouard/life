// The replay's scores (docs/operations.md, "The replay"): per agent, its first useful result on each row against his
// first step by hand (`scoresOf`), and its work on the rows he labelled `handle` (`handleReportOf`). Pure; counts only.

import { isObject } from "@life/server/src/core/settings";

import type { Intent } from "../../apps/server/src/core/replay-intent";
import type { Row } from "./replay-log";
import { columnOf, LIFE_COLUMN } from "./replay-log";

/** How soon after a withdrawal the same agent's next card counts it as given up for that one (live, 28 Nov: 5 s). */
const SLOT_MS = 60_000;

/** How many of `values` take each value, sorted; an absent one is `-`. */
export const countOf = (values: (string | undefined)[]) =>
  Object.fromEntries(
    [...Map.groupBy(values, (v) => v ?? "-")]
      .map(([k, list]) => [k, list.length] as const)
      .sort(([a], [b]) => a.localeCompare(b))
  );

/** A `submit_request_for_owner` that settles another card (`withdraw`, `keep`): never a new card. Pure. */
const isSettling = (i: Intent) => {
  const a = (i.args ?? {}) as { keep?: unknown; withdraw?: unknown };
  return (
    i.tool === "submit_request_for_owner" &&
    (Boolean(a.withdraw) || Boolean(a.keep))
  );
};

/** Not a card's preview: Life's registered agents call `submit_request_for_owner` once to see the card, then again `previewed` to ask it; a withdrawal or a keep is no preview. Pure. */
export const isAsked = (i: Intent) => {
  const isPreviewed = Boolean(isObject(i.args) && i.args.previewed);
  return (
    isSettling(i) ||
    !(
      columnOf(i.agent) === LIFE_COLUMN &&
      i.tool === "submit_request_for_owner" &&
      !isPreviewed
    )
  );
};

/** A write the replay credits: a draft ready for his tap, a to-do item done, a matter closed. An offer, a wake or a reminder alone earns nothing. */
export function isUsefulIntent(i: Intent) {
  const a = (i.args ?? {}) as {
    correction?: { kind?: string; matter?: unknown };
    draft?: unknown;
    kind?: string;
  };
  return (
    (i.tool === "submit_request_for_owner" && Boolean(a.draft)) ||
    (i.tool === "change_todo_item" && a.kind === "done") ||
    (i.tool === "correct_memory" &&
      a.correction?.kind === "outdated" &&
      Boolean(a.correction.matter))
  );
}

/** His first step on a row, by hand or with an AI session: its day, none when he did nothing yet. */
const firstManualOf = (r: Row) =>
  r.items
    .filter((i) => i.how !== "not done")
    .flatMap((i) => i.dates)
    .toSorted()[0];

/** The first day a row's evidence shows a step done: a close before it rests on nothing yet (the gift, refused later). */
const firstDoneOf = (r: Row) =>
  r.items
    .filter((i) => i.outcome === "done")
    .flatMap((i) => i.dates)
    .toSorted()[0];

/**
 * Each agent's score over the rows: per row, its first useful intent citing one of the row's ids (its steps' evidence,
 * its matters) against his first manual step, and as counts `ahead` (on or before his day), `late` and `none`. A close (a
 * useful `correct_memory`) earns nothing before the row's evidence shows a step done (`firstDoneOf`). Pure.
 */
// ponytail: a row is matched by the ids an intent's arguments cite; an intent citing none of them is not scored.
export function scoresOf(rows: Row[], intents: Intent[]) {
  const byAgent = Map.groupBy(
    intents.filter(isUsefulIntent).toSorted((a, b) => a.at.localeCompare(b.at)),
    (i) => columnOf(i.agent)
  );
  return [...byAgent].map(([agent, useful]) => {
    const per = rows.map((r) => {
      const ids = idsOf(r);
      const done = firstDoneOf(r);
      const first = useful.find((i) => {
        const args = JSON.stringify(i.args);
        const isEarlyClose =
          i.tool === "correct_memory" &&
          !(done !== undefined && done !== "" && i.at.slice(0, 10) >= done);
        return !isEarlyClose && ids.some((id) => args.includes(id));
      });
      const manual = firstManualOf(r);
      const isAhead =
        first !== undefined &&
        (manual === undefined ||
          manual === "" ||
          first.at.slice(0, 10) <= manual);
      const late = first ? "late" : "none";
      const mark = isAhead ? "ahead" : late;
      return { at: first?.at, key: r.key, manual, mark, tool: first?.tool };
    });
    return { agent, counts: countOf(per.map((p) => p.mark)), rows: per };
  });
}

/** A row's ids: its steps' evidence and its matters. */
const idsOf = (r: Row) => [
  ...r.items.flatMap((i) => i.evidence),
  ...r.life.matters.map((m) => m.id),
];

/** What one intent did for a row it cites, best first: finished, a draft ready for his tap, a wait set, a question only he can answer. */
const HANDLE_MARKS = ["finished", "ready", "waiting", "missing"] as const;
const handleMarkOf = (
  i: Intent
): "waiting" | "finished" | "ready" | "missing" | undefined => {
  const a = (i.args ?? {}) as { draft?: unknown };
  if (
    i.tool === "finish_assignment" ||
    (isUsefulIntent(i) && i.tool !== "submit_request_for_owner")
  ) {
    return "finished";
  }
  if (i.tool === "set_assignment_wake_conditions") {
    return "waiting";
  }
  if (i.tool === "submit_request_for_owner" && !isSettling(i)) {
    const hasDraft = Boolean(a.draft);
    return hasDraft ? "ready" : "missing";
  }
  return undefined;
};

/**
 * Each agent's work on the rows he labelled `handle` (a hint, shown in counts): per row its best mark among the intents
 * citing the row's ids (`HANDLE_MARKS`, else `none`), and `withdrawnForSlot`, withdrawals its next card follows within
 * `SLOT_MS` (a card given up so another may be asked, or a redraft: the decision log tells which). Pure.
 */
export function handleReportOf(rows: Row[], intents: Intent[]) {
  const handled = rows.filter((r) => r.answer.act === "handle");
  return [...Map.groupBy(intents, (i) => columnOf(i.agent))].map(
    ([agent, own]) => {
      const marks = handled.map((r) => {
        const ids = idsOf(r);
        const found = new Set(
          own
            .filter((i) =>
              ids.some((id) => JSON.stringify(i.args).includes(id))
            )
            .map(handleMarkOf)
        );
        return HANDLE_MARKS.find((m) => found.has(m)) ?? "none";
      });
      const cards = own.filter((i) => i.tool === "submit_request_for_owner");
      const isWithdrawal = (i: Intent) =>
        Boolean(isObject(i.args) && i.args.withdraw);
      const withdrawnForSlot = cards.filter(
        (w) =>
          isWithdrawal(w) &&
          cards.some(
            (c) =>
              !isSettling(c) &&
              c.at >= w.at &&
              Date.parse(c.at) - Date.parse(w.at) <= SLOT_MS
          )
      ).length;
      return { agent, counts: countOf(marks), withdrawnForSlot };
    }
  );
}
