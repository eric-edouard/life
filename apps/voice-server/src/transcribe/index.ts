// Public transcribe surface; other zones import only this entry. Workers use their narrow leaves.
export type { IdentityConfig, MaiTransport } from "./config";
export {
  composerDictation,
  composerRemoteDictation,
  fieldDictation,
  type Said,
} from "./field-dictation";
export { type JobWorker, jobWorker } from "./jobs";
export { safeJson, textOf } from "./mai";
export {
  type Embedding,
  embedRanges,
  speechServiceSet,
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
