import { HOUR } from "../../core/clock";
import { refusalOfWords } from "../../core/refused";
import type {
  SendFailed,
  SubmittedRequestForOwner,
} from "./submitted-request-events";
import { OWNER_REQUESTS_VERSION } from "./submitted-request-events";

// What a send's outcome line means, read by the card's fold (`submitted-request-state.ts`) and written by the send
// (`owner-request-send.ts`). Pure.

type Send = NonNullable<SubmittedRequestForOwner["send"]>;

/** An act with no outcome this long past its own limit never ended (a crash): the reads before it and the line's write. */
export { MIN as ACT_GRACE } from "../../core/clock";
/** Why a send waiting its turn in its chat went nowhere: the send ahead passed its own limit, or its turn never came. */
export const TURN_NEVER_CAME = "another send into this chat didn't end";
/** Why a send that stopped before `send-started` was written leaves the draft open: nothing was handed over. */
export const SEND_STOPPED_BEFORE_HANDOFF = "a send stopped before handing over";

/** Why the message of a "Hey Life" request that closed, or may have, waits for his own Send (`sendHoldOf`). */
export const TURNED_AWAY =
  "he may have turned to something else right after he asked, so Life may have missed a change of mind: he confirms on the card.";

/** Why the message of a "Hey Life" request with unconfirmed words waits for his own Send (`sendHoldOf`). */
export const PARTLY_UNCONFIRMED =
  "some words in this request may have been said by someone near him, so Life waits for his own Send on the card.";

/** Why a message asked during a live voice conversation waits for his own Send (`sendHoldOf`). */
export const LIVE_VOICE_HELD =
  "this request was heard over a live voice microphone open to the room, so Life waits for his own Send on the card.";

/** Why a message asked in a turn begun before he deleted something waits for his own Send (`sendHoldOf`): that turn still holds what he deleted. */
export const DELETED_HELD =
  "he deleted something since this request began, so Life waits for his own Send on the card.";

/** Why a message asked via a connected assistant waits for his own Send (`sendHoldOf`): only his own Life app or voice approves an unattended send. */
export const ASSISTANT_ASK_HELD =
  "this request came from a connected assistant, so Life waits for his own Send on the card.";

/** How long past `sendAt` a scheduled card may still fire before expiring as missed. */
export const SCHEDULED_SEND_WINDOW_MS = 2 * HOUR;

/** The `not sent:` reason of a scheduled card whose 2 h window passed: the computer was off or asleep, or its chat stayed busy. */
export const MISSED_SCHEDULED_SEND =
  "not sent: its time passed before your computer could send it";

/** Why a send on his ask waits for his own Send after all, else undefined. */
export type HeldNow = () => string | undefined;

/** Whether nothing went (`not sent:`): his answer is voided and the card open again; once it went, or may have, it stays answered. */
export const isNothingSentOf = (l: Send): l is SendFailed =>
  l.kind === "send-failed" && refusalOfWords(l.error) === "not_sent";

/** Card `id`'s send line once its send never ended (a crash): it may have gone, so nothing is sent twice. */
export const sendNeverEndedOf = (id: string, at: string): Send => ({
  at,
  error:
    "may have gone: a send started and never ended: read the chat before asking again",
  id,
  kind: "send-failed",
  schemaVersion: OWNER_REQUESTS_VERSION,
});
