// Public transcribe surface; other zones import only this entry. Workers use their narrow leaves.
export type {
  IdentityConfig,
  MaiTransport,
  TranscriptionConfig,
} from "./config";
export { effectiveTranscriber } from "./config";
export {
  composerDictation,
  composerRemoteDictation,
  fieldDictation,
  heldRecordings,
  type HeardWord,
  type Said,
} from "./field-dictation";
export { type JobWorker, jobWorker } from "./jobs";
export { safeJson, textOf } from "./provider-transcript";
export { routeIn } from "./route-turns";
export {
  type Embedding,
  embedRanges,
  type Heard,
  isSpeechServiceTranscribing,
  speechServiceSet,
  transcribeBlock,
  type Unanswered,
  warmSpeechService,
} from "./speech-service";
export {
  captureMillis,
  captureWordsOfJob,
  keptAt,
  type LoadedTurn,
  loadTurns,
  personOf,
  readConversationBefores,
  shownWords,
  type TurnBefore,
  timedWords,
} from "./transcript";
export { voiceNoteHearing } from "./voice-notes";
