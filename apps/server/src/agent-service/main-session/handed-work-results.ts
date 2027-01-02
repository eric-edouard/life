import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import { handedAsksOf } from "../../agent-service-reads/handed-work-reads";
import { currentSubjectOf } from "../../agent-service-reads/requested-work";
import { keepSound } from "../../core/notification-sounds";
import { notDone } from "../../core/refused";
import type { AgentService } from "../store/agent-service-writes";
import { runAgentServiceTransaction } from "../store/agent-service-writes";
import type { TakenResult } from "../store/handed-results";
import {
  deliverHandedWork,
  owedNow,
  postHandedThreadUpdate,
  takeHandedResults,
} from "../store/handed-results";
import { checkedTextOf } from "./main-session-lines";
import { blankDeletedThreadEntries } from "./thread-deletions";

// A worker's result of work he asked for through Ask Life: given once to the conversation it came from, or to the
// assignment responsible for the whole (`agent-service/store/handed-results.ts` keeps it across a restart). Ongoing
// owner-handed work may also post follow-up or recurring updates (`update: true`), optionally with a sound of its own (`sound`) or none (`silent: true`): it always reaches his notifications.

/**
 * `report_work_result`: `text` as the result of every ask handed to assignment `s` that still owes one, or of `asks`
 * alone, its blocks checked; what it still owes after. With `update: true` when no ask is owed, posts a follow-up or
 * recurring entry on the assignment's live owner-handed thread. `admit` is asked again right before the write, so words
 * of his that came meanwhile are read first.
 */
export async function reportWorkResult(
  { db }: AgentService,
  s: Pick<AssignmentRow, "id">,
  {
    asks,
    silent = false,
    sound: given,
    text,
    update = false,
  }: {
    asks?: readonly string[] | undefined;
    silent?: boolean | undefined;
    sound?: string | undefined;
    text: string;
    update?: boolean | undefined;
  },
  admit: () => unknown
): Promise<{ delivered: string; stillOwed?: string[] }> {
  const checked = await checkedTextOf(db, text);
  if (!checked.text) {
    throw notDone("nothing of that result could be shown. Say it in words.");
  }
  const sound =
    given === undefined
      ? undefined
      : await keepSound(given, { canReadFiles: true });
  const owedAsks = () => owedNow(db, s.id).map((r) => r.record.ask);
  const { stillOwed, to } = runAgentServiceTransaction(db, () => {
    admit();
    blankDeletedThreadEntries(db);
    const owed = owedAsks();
    if (owed.length === 0 && update) {
      const posted = postHandedThreadUpdate(db, s.id, {
        ...checked,
        asks,
        isSoundless: silent ? true : undefined,
        sound,
      });
      if (posted !== null && "unknownAsk" in posted) {
        throw notDone(
          `${posted.unknownAsk} is not an owner ask handed to this assignment.`
        );
      }
      return {
        stillOwed: [] as string[],
        to:
          posted === null
            ? undefined
            : { assignments: [], cards: [], reply: posted.reply },
      };
    }
    const unknown = asks?.find((a) => !owed.includes(a));
    if (unknown !== undefined && owed.length > 0) {
      throw notDone(
        `${unknown} waits for no result from you. Still waiting: ${owed.join(", ")}.`
      );
    }
    const delivered = deliverHandedWork(db, s.id, {
      ...checked,
      asks,
      isFailure: false,
      isSoundless: silent ? true : undefined,
      // The work says it in his conversation now: a card on that ask goes silent (`hisAskOf`).
      openCards: "ignored",
      sound,
    });
    return { stillOwed: owedAsks(), to: delivered };
  });
  const hasOwnerHandedAsk =
    to === undefined
      ? handedAsksOf(db, s.id, currentSubjectOf(db, s.id)?.handed).length > 0
      : true;
  if (to === undefined) {
    throw notDone(
      !hasOwnerHandedAsk
        ? "this work was not handed on by the owner; use `submit_request_for_owner` for cards."
        : update
          ? "no live owner ask on this assignment to post an update to."
          : "no ask handed to you still waits for a result: it was delivered, deleted or never handed. Pass `update: true` for a follow-up or recurring post."
    );
  }
  return {
    delivered: [
      ...to.assignments.map((a) => `to ${a}, which answers for the whole`),
      ...(to.reply === undefined
        ? []
        : [
            silent
              ? "in the conversation it was asked in, with a notification that makes no sound"
              : "in the conversation it was asked in",
          ]),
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
