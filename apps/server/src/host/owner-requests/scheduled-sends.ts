import { clock, DAY, MIN } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { Refused } from "../../core/refused";
import { deletionsNow } from "../../memory/corrections/corrections";
import { effectOf } from "../../memory/matters/instructions";
import {
  agentQuestionCheckOf,
  readVersionClosures,
} from "../../memory/needs-owner/owner-request-model";
import {
  failMissedScheduledSend,
  isPassingHold,
} from "../../memory/owner-requests/owner-request-after-answer";
import type { HeldNow } from "../../memory/owner-requests/owner-request-delivery";
import {
  MISSED_SCHEDULED_SEND,
  SCHEDULED_SEND_WINDOW_MS,
} from "../../memory/owner-requests/owner-request-delivery";
import {
  requestInstructionsOf,
  withDraftPerson,
} from "../../memory/owner-requests/owner-request-problems";
import { isHiddenByDeletion } from "../../memory/owner-requests/submitted-request-state";
import {
  readOpenSubmittedRequestsWithClosure,
  readSubmittedRequestById,
} from "../../memory/owner-requests/submitted-requests";
import type { People } from "../../memory/people/read-people";
import { readPeople } from "../../memory/people/read-people";
import type { notifyPhone } from "../../phone-push/voice-server-push";
import { answerWithResult } from "./answer-result";
import { pushFailedScheduledCard } from "./owner-request-push";

// Scheduled sends (plan/2026-12-31-scheduled-sends.md, section A): code-only firing of approved cards whose `sendAt`
// arrived, with no model running. Fires once per card within its 2 h window; past the window appends one durable
// `send-failed` line and never retries. Any failure reopens the card and pushes once; success is silent.

export {
  MISSED_SCHEDULED_SEND,
  SCHEDULED_SEND_WINDOW_MS,
} from "../../memory/owner-requests/owner-request-delivery";

/** When each failure's push may be tried again: what is owed is on the card (`firedSchedule`), so a restart loses none. */
const nextPushAt = new Map<string, number>();

/**
 * Pushes a failed scheduled send once (`requestForOwner.new`, opaque `pushId` only), including owner-composed cards.
 * Delegates the SEEN bookkeeping and phone push to `owner-request-push.ts` so the regular push path never reads typed cards.
 */
export async function pushFailedScheduledSend(
  id: string,
  now = clock(),
  notify?: typeof notifyPhone
): Promise<"not_accepted" | "not_owed" | "pushed"> {
  const card = readSubmittedRequestById(id, now, {
    includeOwnerComposedMessages: true,
  });
  return await pushFailedScheduledCard(card, id, now, notify);
}

/** Tells him scheduled card `id` did not go, once; tried again each minute until his phone's push is accepted. */
async function pushFailure(id: string, now: Date, notify?: typeof notifyPhone) {
  nextPushAt.set(id, now.getTime() + MIN);
  if ((await pushFailedScheduledSend(id, now, notify)) !== "not_accepted") {
    nextPushAt.set(id, Number.POSITIVE_INFINITY);
  }
}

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
        await pushFailure(id, now, opts.notify);
      }
      return;
    }
    const people =
      schedule.via === "ask"
        ? await (opts.readPeopleNow ?? readPeople)()
        : undefined;
    const heldNow: HeldNow = () => {
      const at = opts.now ?? clock();
      if (at.getTime() >= sendAtMs + SCHEDULED_SEND_WINDOW_MS) {
        return MISSED_SCHEDULED_SEND.replace(/^not sent: /, "");
      }
      if (schedule.via === "ask" && people && card.draft) {
        const inForce = requestInstructionsOf(
          withDraftPerson(people, { draft: card.draft, matter: card.matter }),
          at
        );
        if (effectOf(inForce, "send-on-ask", "ask-before-send") === false) {
          return '"Always ask before sending" was turned on here since.';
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
          reader: { clientId: "life", kind: "app" },
          report: () => undefined,
          scheduledAt: schedule.at,
        },
        schedule.via
      );
    } catch (error) {
      if (!(error instanceof Refused)) {
        throw error;
      }
      if (error.kind !== "not_done" || isPassingHold(error.words)) {
        // Moved, answered or cancelled under it, or a passing hold: the next tick reads it again.
        return;
      }
      // Refused for good before its answer was written: the card opens again and says why.
      await failMissedScheduledSend(
        id,
        `not sent: ${error.words ?? error.message}`,
        now
      );
    }
    const after = readSubmittedRequestById(id, opts.now ?? clock(), {
      includeOwnerComposedMessages: true,
    });
    if (after?.state === "open" && after.notSent !== undefined) {
      await pushFailure(id, opts.now ?? clock(), opts.notify);
    }
  } finally {
    firing.delete(id);
  }
}

/**
 * Starts firing every due scheduled card (`sendAt <= now`) and telling him of each that did not go, un-awaited: never holds or fails the agent service's tick.
 */
export function fireDueScheduledSends(
  now = clock(),
  notify?: typeof notifyPhone
): void {
  const { all } = readOpenSubmittedRequestsWithClosure(now, {
    includeOwnerComposedMessages: true,
  });
  const nowMs = now.getTime();
  const deleted = deletionsNow().refs;
  for (const d of all) {
    const isDue =
      d.state === "scheduled" &&
      d.schedule !== undefined &&
      Date.parse(d.schedule.sendAt) <= nowMs;
    const isOwedWord =
      d.state === "open" &&
      d.firedSchedule !== undefined &&
      d.notSent !== undefined &&
      Date.parse(d.notSent.at) + DAY >= nowMs &&
      (nextPushAt.get(d.id) ?? 0) <= nowMs;
    if (
      !(isDue || isOwedWord) ||
      firing.has(d.id) ||
      isHiddenByDeletion(deleted, d)
    ) {
      continue;
    }
    const doing = isDue
      ? sendScheduledCard(d.id, { notify })
      : pushFailure(d.id, now, notify);
    void doing.catch((error: unknown) =>
      log("run.error", {
        ...errorOf(error),
        id: d.id,
        step: "scheduled_sends",
      })
    );
  }
}
