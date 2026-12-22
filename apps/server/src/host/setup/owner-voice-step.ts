import { MIN, realTime } from "../../core/clock";
import type { Settings } from "../../core/settings";
import { settings } from "../../core/settings";
import {
  findOwnerVoiceTurns,
  readOwnerVoiceState,
} from "../../sources/voice-server/teach-owner-voice";
import { hasHeardOwner } from "../../sources/voice-server/voice-server-speakers";
import type { OwnerVoiceNoticeId } from "../../wire/settings/teach-voice-words";
import type { VoiceRecognition } from "../processes/voice-recognition";
import { readVoiceRecognition } from "../processes/voice-recognition";
import { transcriptionStepStatus } from "./mac-steps";

// What setup's voice step shows, decided once for Life.app and Windows' page: both draw it and nothing more.

/** How long nothing at all may arrive, or a turn stay unchecked, before the step says so. */
const STUCK_AFTER_MS = 5 * MIN;

interface OwnerVoiceNotice {
  id: OwnerVoiceNoticeId;
  /** What the notice's `{line}` says. */
  line?: string;
}

/** Why the step is not simply listening, the cause that explains the others first; null when it is. Pure. */
export function ownerVoiceNoticeOf({
  checkingMs,
  found,
  isTranscriptionSet,
  recognition,
  waitedMs,
}: {
  /** How long ago the oldest turn not judged yet was said. */
  checkingMs: number;
  found: Pick<
    Awaited<ReturnType<typeof findOwnerVoiceTurns>>,
    "candidates" | "checking" | "state" | "unavailable"
  >;
  isTranscriptionSet: boolean;
  recognition: VoiceRecognition | null;
  waitedMs: number;
}): OwnerVoiceNotice | null {
  if (found.state === "ready" || found.candidates.length > 0) {
    return null;
  }
  // Before transcription: on Windows it is set only once the speech being installed is.
  if (recognition?.state === "downloading") {
    return { id: "downloading", line: recognition.line };
  }
  if (recognition?.state === "failed") {
    // The page goes on with a sentence of its own.
    return {
      id: "failed",
      line: recognition.reason.replace(/[^.!?]$/u, "$&."),
    };
  }
  if (!isTranscriptionSet) {
    return { id: "not_set_up" };
  }
  if (recognition?.state === "off") {
    return { id: "off" };
  }
  if (found.state === "down" || found.state === "unread") {
    return { id: found.state };
  }
  const [newest] = found.unavailable;
  if (newest) {
    return { id: newest.reason };
  }
  // A speaker model that gives no answer, or a check that keeps failing: `checking` alone would wait for ever.
  if (
    found.checking > 0 &&
    (found.state === "unavailable" || checkingMs >= STUCK_AFTER_MS)
  ) {
    return { id: "identity_unavailable" };
  }
  return found.checking === 0 && waitedMs >= STUCK_AFTER_MS
    ? { id: "nothing" }
    : null;
}

/**
 * Whether every recording is transcribed on this computer: neither his transcription choice nor his "Hey Life" one sends
 * any part of one to the cloud. Pure.
 */
export const isVoiceKeptHere = ({ voice }: Pick<Settings, "voice">) =>
  (voice?.transcriber ?? "local") === "local" &&
  voice?.heyLifeTranscriber !== "mai";

/** What was heard since the page opened (`since`), and what the step says when there is nothing to play. */
export async function readOwnerVoiceStep(since: number) {
  const [found, recognition] = await Promise.all([
    findOwnerVoiceTurns(since),
    // Secrets others can read stop it, as they stop voice: the server then reads as down.
    readVoiceRecognition().catch(() => null),
  ]);
  const now = realTime();
  return {
    ...found,
    isKeptHere: isVoiceKeptHere(settings()),
    notice: ownerVoiceNoticeOf({
      checkingMs: now - (found.checkingSince ?? now),
      found,
      isTranscriptionSet: transcriptionStepStatus(settings()) === "done",
      recognition,
      waitedMs: now - since,
    }),
  };
}

/** Whether setup may ask for his voice: never once Life knows it, also while the voice server gives no answer. */
export async function readOwnerVoiceKnown() {
  const { state } = await readOwnerVoiceState();
  return {
    isKnown: state === "ready" || (state !== "needed" && hasHeardOwner()),
    state,
  };
}
