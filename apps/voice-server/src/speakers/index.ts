// Public speakers surface; other zones import only this entry. Workers use their narrow leaves.
export {
  centroid,
  isClearlyNotOwner,
  NO_PROFILES,
  ownerTurnOf,
  profilesWithout,
  rankPeople,
  soundsLikeOf,
} from "./decide";
export {
  findExistingPersonByName,
  isCalled,
  personRow,
  renamePerson,
} from "./named-people";
export { assign, assignIn, merge, type Target } from "./owner-actions";
export {
  type IdentityModel,
  isValidEmbedding,
  type OwnerVoiceIdentityConfig,
  ownerVoiceSetup,
  readIdentityModel,
} from "./owner-voice";
export {
  closeProfilePairs,
  match,
  type ProfilesByModel,
  readProfiles,
  readSpeakerProfiles,
  speakerVoice,
} from "./profiles";
export { RECOGNITION } from "./recognition";
export { recognize } from "./recognize";
export {
  cleanClipRange,
  cleanRunOf,
  IDENTITY_SAMPLE_RATE,
  identityClipSeconds,
  identitySampleCount,
  MIN_EVIDENCE_SAMPLES,
  MIN_OFFERED_CLIP_SAMPLES,
  MIN_OWNER_CONFIRMED_OFFERED_SAMPLES,
  MIN_OWNER_CONFIRMED_SAMPLES,
  sampleRange,
} from "./sample-quality";
export { type VoiceUpkeep, voiceUpkeep } from "./upkeep";
