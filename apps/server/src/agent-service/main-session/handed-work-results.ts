import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import { notDone } from "../../core/refused";
import type { AgentService } from "../store/agent-service-writes";
import { runAgentServiceTransaction } from "../store/agent-service-writes";
import type { TakenResult } from "../store/handed-results";
import {
  deliverHandedWork,
  owedNow,
  takeHandedResults,
} from "../store/handed-results";
import { checkedTextOf } from "./main-session-lines";
import { blankDeletedThreadEntries } from "./thread-deletions";

// A worker's result of work he asked for through Ask Life: given once to the conversation it came from, or to the
// assignment responsible for the whole (`agent-service/store/handed-results.ts` keeps it across a restart).

/**
 * `report_work_result`: `text` as the result of every ask handed to assignment `s` that still owes one, or of `asks`
 * alone, its blocks checked; what it still owes after. `admit` is asked again right before the write, so words of his that came meanwhile are read first.
 */
export async function reportWorkResult(
  { db }: AgentService,
  s: Pick<AssignmentRow, "id">,
  { asks, text }: { asks?: readonly string[] | undefined; text: string },
  admit: () => unknown
): Promise<{ delivered: string; stillOwed?: string[] }> {
  const checked = await checkedTextOf(db, text);
  if (!checked.text) {
    throw notDone("nothing of that result could be shown. Say it in words.");
  }
  const owedAsks = () => owedNow(db, s.id).map((r) => r.record.ask);
  const { stillOwed, to } = runAgentServiceTransaction(db, () => {
    admit();
    blankDeletedThreadEntries(db);
    const owed = owedAsks();
    const unknown = asks?.find((a) => !owed.includes(a));
    if (unknown !== undefined && owed.length > 0) {
      throw notDone(
        `${unknown} waits for no result from you. Still waiting: ${owed.join(", ")}.`
      );
    }
    const given = deliverHandedWork(db, s.id, {
      ...checked,
      asks,
      isFailure: false,
      // The work says it in his conversation now: a card on that ask goes silent (`hisAskOf`).
      openCards: "ignored",
    });
    return { stillOwed: owedAsks(), to: given };
  });
  if (to === undefined) {
    throw notDone(
      "no ask handed to you still waits for a result: it was delivered, deleted or never handed."
    );
  }
  return {
    delivered: [
      ...to.assignments.map((a) => `to ${a}, which answers for the whole`),
      ...(to.reply === undefined
        ? []
        : ["in the conversation it was asked in"]),
    ].join(", and "),
    ...(stillOwed.length > 0 && { stillOwed }),
  };
}

/** `read_work_result`: the results of assignment `from` for work that reports to `s`, as data; read, they wake nothing more. */
export function readWorkResults(
  { db }: AgentService,
  s: Pick<AssignmentRow, "id">,
  from: string
): { results: TakenResult[] } {
  blankDeletedThreadEntries(db);
  return {
    results: runAgentServiceTransaction(db, () =>
      takeHandedResults(db, s.id, from)
    ),
  };
}
