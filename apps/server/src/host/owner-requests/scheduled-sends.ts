import { clock, HOUR } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { Refused } from "../../core/refused";
import { deletionsNow } from "../../memory/corrections/corrections";
import { effectOf } from "../../memory/matters/instructions";
import {
  agentQuestionCheckOf,
  readVersionClosures,
} from "../../memory/needs-owner/owner-request-model";
import type { HeldNow } from "../../memory/owner-requests/owner-request-delivery";
import {
  requestInstructionsOf,
  withDraftPerson,
} from "../../memory/owner-requests/owner-request-problems";
import { failMissedScheduledSend } from "../../memory/owner-requests/requests-for-owner";
import { isHiddenByDeletion } from "../../memory/owner-requests/submitted-request-state";
import {
  readOpenSubmittedRequestsWithClosure,
  readSubmittedRequestById,
} from "../../memory/owner-requests/submitted-requests";
import type { People } from "../../memory/people/read-people";
import { readPeople } from "../../memory/people/read-people";
import type { notifyPhone } from "../../phone-push/voice-server-push";
import { answerWithResult } from "./answer-result";
import { pushFailedScheduledSend } from "./owner-request-push";

// Scheduled sends (plan/2026-12-31-scheduled-sends.md, section A): code-only firing of approved cards whose `sendAt`
// arrived, with no model running. Fires once per card within its 2 h window; past the window appends one durable
// `send-failed` line and never retries. Any failure reopens the card and pushes once; success is silent.

/** How long past `sendAt` a scheduled card may still fire before expiring as missed. */
export const SCHEDULED_SEND_WINDOW_MS = 2 * HOUR;

/** Exact `not sent:` reason written when a scheduled card's 2 h window passed while the computer was off or asleep. */
export const MISSED_SCHEDULED_SEND =
  "not sent: its time passed while your computer was off";

/** Cards currently firing in this process: one in flight per card, while the `answered` line under lock guards across processes. */
const firing = new Set<string>();

/**
 * Fires one scheduled card `id` if it is still `scheduled` and due at `now`.
 * - Past `sendAt + 2 h`: appends one durable `send-failed` (`MISSED_SCHEDULED_SEND`) and pushes once.
 * - Inside `[sendAt, sendAt + 2 h)`: answers its stored option through `answerWithResult` with its approval's `via`,
 *   re-checking `ask-before-send` (for `via: "ask"`), host takeover, `draftVersion`, and someone writing since approval.
 * - On any `not sent:` reopening: pushes once (`pushFailedScheduledSend`). Success is silent.
 */
export async function sendScheduledCard(
  id: string,
  opts: {
    deliver?: Parameters<typeof answerWithResult>[2]["deliver"];
    notify?: typeof notifyPhone;
    now?: Date;
    readPeopleNow?: () => Promise<Pick<People, "isGuess" | "resolve">>;
  } = {}
): Promise<void> {
  if (firing.has(id)) {
    return;
  }
  firing.add(id);
  try {
    const now = opts.now ?? clock();
    const card = readSubmittedRequestById(id, now, {
      includeOwnerComposedMessages: true,
    });
    if (
      !card ||
      card.state !== "scheduled" ||
      card.schedule === undefined ||
      isHiddenByDeletion(deletionsNow().refs, card)
    ) {
      return;
    }
    const { schedule } = card;
    const sendAtMs = Date.parse(schedule.sendAt);
    const nowMs = now.getTime();
    if (nowMs < sendAtMs) {
      return;
    }
    if (nowMs >= sendAtMs + SCHEDULED_SEND_WINDOW_MS) {
      const failed = await failMissedScheduledSend(
        id,
        MISSED_SCHEDULED_SEND,
        now
      );
      if (failed !== undefined) {
        await pushFailedScheduledSend(id, now, opts.notify);
      }
      return;
    }
    const people =
      schedule.via === "ask"
        ? await (opts.readPeopleNow ?? readPeople)()
        : undefined;
    const heldNow: HeldNow = () => {
      if (schedule.via === "ask" && people && card.draft) {
        const inForce = requestInstructionsOf(
          withDraftPerson(people, { draft: card.draft, matter: card.matter }),
          opts.now ?? clock()
        );
        if (effectOf(inForce, "send-on-ask", "ask-before-send") === false) {
          return "he asked to approve each message here himself (Always ask before sending).";
        }
      }
      return undefined;
    };
    const closures = await readVersionClosures(card);
    const { cardVersion } = agentQuestionCheckOf(
      card,
      { statuses: {} },
      undefined,
      [],
      closures
    );
    try {
      await answerWithResult(
        id,
        { cardVersion, options: [schedule.option] },
        {
          deliver: opts.deliver,
          expectedDraftVersion: schedule.draftVersion,
          fromScheduled: "fire",
          heldNow,
          report: () => undefined,
          scheduledAt: schedule.at,
        },
        schedule.via
      );
    } catch (error) {
      if (
        error instanceof Refused &&
        (error.kind === "card_moved" ||
          error.kind === "no_longer_open" ||
          error.kind === "not_done")
      ) {
        return;
      }
      throw error;
    }
    const after = readSubmittedRequestById(id, opts.now ?? clock(), {
      includeOwnerComposedMessages: true,
    });
    if (after?.state === "open" && after.notSent !== undefined) {
      await pushFailedScheduledSend(id, opts.now ?? clock(), opts.notify);
    }
  } finally {
    firing.delete(id);
  }
}

/**
 * Starts firing every due scheduled card (`sendAt <= now`), un-awaited: never holds or fails the agent service's tick.
 */
export function fireDueScheduledSends(now = clock()): void {
  const { all } = readOpenSubmittedRequestsWithClosure(now, {
    includeOwnerComposedMessages: true,
  });
  const nowMs = now.getTime();
  const deleted = deletionsNow().refs;
  for (const d of all) {
    if (
      d.state === "scheduled" &&
      d.schedule !== undefined &&
      Date.parse(d.schedule.sendAt) <= nowMs &&
      !isHiddenByDeletion(deleted, d)
    ) {
      void sendScheduledCard(d.id).catch((error: unknown) =>
        log("run.error", {
          ...errorOf(error),
          id: d.id,
          step: "scheduled_sends",
        })
      );
    }
  }
}
