// Public naming surface; other zones import only this entry. Workers use their narrow leaves.
export { type ExcerptSampler, excerptSampler } from "./excerpts";
export { cardsForJobs, type QueueCache, queueCache } from "./naming-cache";
export {
  hearVerifiedHeyLife,
  prepareVerifiedHeyLife,
  NOT_VERIFIED,
  warmVerifiedHeyLife,
} from "./hey-life-verified";
export { readClip } from "./naming-clips";
export { answerTranscriptSpeaker, answerVoices } from "./naming-queue";
export {
  confirmOwnerVoiceTurn,
  exactOwnerVoiceCandidates,
  OWNER_VOICE_REFUSAL_REASONS,
  ownerVoiceCandidates,
  ownerVoiceClip,
} from "./owner-voice-recovery";
export { readSpeakerVoices } from "./sounds-like";
export { VOICE_SCOPES } from "./voice-map";
