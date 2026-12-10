// Public speakers surface; other zones import only this entry. Workers use their narrow leaves.
// biome-ignore lint/performance/noBarrelFile: the zone boundary exposes named APIs and is enforced by voice-zones.
export {
  centroid,
  NO_PROFILES,
  profilesWithout,
  rankPeople,
  soundsLikeOf,
} from "./decide";
export { isCalled, personRow, renamePerson } from "./named-people";
export { assign, merge, type Target } from "./owner-actions";
export {
  type ProfilesByModel,
  readProfiles,
  readSpeakerProfiles,
  speakerVoice,
} from "./profiles";
export { RECOGNITION } from "./recognition";
export { recognize } from "./recognize";
export { uncleanTurn } from "./sample-quality";
export { type VoiceUpkeep, voiceUpkeep } from "./upkeep";
