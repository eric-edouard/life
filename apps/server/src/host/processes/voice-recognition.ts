import { MIN, realTime } from "../../core/clock";
import { isOwnLife } from "../../core/platform";
import { usesLocalSpeech } from "../../core/settings-schema";
import { readVoiceSecrets } from "../../voice-server/voice-server-call";
import type { SpeechMode } from "../platform/computer-facts";
import { hostPlatformFor } from "../platform/host-platform";
import type { SpeechServiceRecord } from "../platform/speech-install";
import {
  IDENTITY_URL,
  readSpeechRecord,
  recordInstalling,
  RESTARTS_WITHIN,
  SPEAKER_BYTES,
} from "../platform/speech-install";
import { FREE_GB, FULL_BYTES } from "./speech-install-mac";
import type { VoiceInputs } from "./voice";
import {
  canTranscribeOf,
  identityHomeOf,
  isSpeechModelAllowed,
  isVoiceAnswering,
  readVoiceInputs,
  voicePathsHere,
  voiceSpeechModeOf,
} from "./voice";

/**
 * Whether this computer can recognize a voice now, as setup shows it. `ready` says the speaker model answers, never
 * that Life knows his voice. A `failed` one is tried again by the host itself. `off` is his own choice.
 */
export type VoiceRecognition = { mode?: SpeechMode } & (
  | { state: "downloading"; line: string; percent?: number }
  | { state: "failed"; reason: string }
  | {
      state: "needs_consent";
      mode: SpeechMode;
      downloadBytes: number;
      requiredFreeGb: number;
    }
  | { state: "off" }
  | { state: "ready" }
);

/** An install writes its line every 2 seconds, so one silent for this long has stopped. */
const INSTALL_SILENT = MIN;
/** The service loads its models and checks them before it answers. */
const START_WITHIN = 5 * MIN;
const STARTS_BEFORE_FAILED = 3;

/** What a service that doesn't answer is doing, from the last thing it or its install wrote. Pure. */
export function recognitionOfRecord(
  record: SpeechServiceRecord | undefined,
  now: number
): VoiceRecognition {
  if (record === undefined) {
    return { line: "Preparing voice recognition…", state: "downloading" };
  }
  if (record.state === "failed") {
    return { reason: record.reason, state: "failed" };
  }
  const age = now - record.at;
  if (record.state === "installing") {
    if (age > INSTALL_SILENT) {
      return { reason: "Voice recognition setup stopped.", state: "failed" };
    }
    const percent = /\((\d+)%\)$/u.exec(record.line)?.[1];
    return {
      line: record.line,
      ...(percent !== undefined && { percent: Number(percent) }),
      state: "downloading",
    };
  }
  const isRestarting =
    (record.starts ?? 0) >= STARTS_BEFORE_FAILED &&
    now - (record.startedAt ?? now) < RESTARTS_WITHIN;
  return isRestarting || age > START_WITHIN
    ? { reason: "Voice recognition doesn’t start.", state: "failed" }
    : { line: "Starting voice recognition…", state: "downloading" };
}

/** Null when this computer has nothing to recognize with: unsupported, or no transcription chosen that would use it. */
export async function voiceRecognitionOf(
  v: VoiceInputs,
  {
    isAnswering = () => isVoiceAnswering(IDENTITY_URL),
    now = realTime(),
    record = readSpeechRecord(identityHomeOf(v.at)),
  } = {}
): Promise<VoiceRecognition | null> {
  // Windows can transcribe only once its speech is installed: until then, choosing it is what recognition waits for.
  const isInstallingLocal =
    hostPlatformFor(v.windows).speech !== undefined &&
    v.recognizes &&
    !v.capable &&
    usesLocalSpeech(v.transcriber);
  const activeMode = voiceSpeechModeOf(v);
  const mode = activeMode ?? voiceSpeechModeOf({ ...v, speakers: true });
  const isUsed =
    isInstallingLocal || (canTranscribeOf(v) && mode !== undefined);
  if (!isUsed) {
    return null;
  }
  if (
    !v.windows &&
    activeMode !== undefined &&
    !isSpeechModelAllowed(v, activeMode)
  ) {
    return {
      downloadBytes: activeMode === "full" ? FULL_BYTES : SPEAKER_BYTES,
      mode: activeMode,
      requiredFreeGb:
        activeMode === "full" ? FREE_GB.full : FREE_GB.recognition,
      state: "needs_consent",
    };
  }
  if (!v.speakers && activeMode !== "full") {
    return { state: "off" };
  }
  // Nothing starts before local speech is installed: a start on record is recognition's, from before he chose it.
  if (
    isInstallingLocal &&
    (record === undefined || record.state === "starting")
  ) {
    return { reason: "Local speech isn’t installed.", state: "failed" };
  }
  // Dictation needs full speech. Recordings can still need its own setup after that download is accepted.
  const progress: VoiceRecognition =
    !isInstallingLocal && (await isAnswering())
      ? { state: "ready" }
      : recognitionOfRecord(record, now);
  return activeMode === undefined
    ? progress
    : { ...progress, mode: activeMode };
}

/** Read from his own Life alone: another one's service would answer on the same port. */
export async function readVoiceRecognition(
  at = voicePathsHere(),
  isOwn = isOwnLife()
): Promise<VoiceRecognition | null> {
  if (!isOwn) {
    return null;
  }
  return await voiceRecognitionOf(
    await readVoiceInputs(
      at,
      readVoiceSecrets(),
      () => Promise.resolve(""),
      () => Promise.resolve(undefined)
    )
  );
}

/** Try again skips a failed install's pause. Never interrupt a download that resumed during the health check. */
export async function retryFailedSpeech(
  inputs: VoiceInputs,
  reload: () => Promise<void>,
  {
    isOwn = isOwnLife(),
    isAnswering = () => isVoiceAnswering(IDENTITY_URL),
  } = {}
): Promise<boolean> {
  if (!isOwn || inputs.speechModelsConsent !== true) {
    return false;
  }
  const home = identityHomeOf(inputs.at);
  const record = readSpeechRecord(home);
  if (!record) {
    return false;
  }
  const unchanged = () => {
    const current = readSpeechRecord(home);
    return current?.at === record.at && current.state === record.state;
  };
  const speech = await voiceRecognitionOf(inputs, { isAnswering, record });
  if (speech?.state !== "failed" || !unchanged()) {
    return false;
  }
  await reload();
  // A second tap should see progress, but the new job may already have written its own.
  if (unchanged()) {
    recordInstalling(home, "Preparing local speech…");
  }
  return true;
}
