// Public transcribe surface; other zones import only this entry. Workers use their narrow leaves.
export type { IdentityConfig, ScribeTransport } from "./config";
// biome-ignore lint/performance/noBarrelFile: the zone boundary exposes named APIs and is enforced by voice-zones.
export { safeJson, textOf, verifySignature } from "./elevenlabs";
export { fieldDictation, type Said } from "./field-dictation";
export { type JobWorker, jobWorker } from "./jobs";
export { LiveWordsToken, liveWordsToken } from "./live-words";
export { embedRanges, speechServiceSet } from "./speech-service";
export {
  captureWordsOfJob,
  keptAt,
  type LoadedTurn,
  loadTurns,
  personOf,
  readStoredTranscript,
  shownWords,
  timedWords,
} from "./transcript";
export { voiceNoteHearing } from "./voice-notes";
