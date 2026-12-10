// Public routes surface; other zones import only this entry. Workers use their narrow leaves.
// biome-ignore lint/performance/noBarrelFile: the zone boundary exposes named APIs and is enforced by voice-zones.
export { appleHealthRoutes } from "./apple-health";
export { backupRoutes } from "./backup";
export type { ApiEnv } from "./common";
export { conversationRoutes } from "./conversations";
export { dictationRoutes } from "./field-dictation";
export { healthRoutes } from "./health";
export { liveWordsRoutes } from "./live-words";
export { pageRoutes } from "./pages";
export { placeRoutes } from "./places";
export { searchRoutes } from "./search";
export { speakerRoutes } from "./speakers";
export { speechRoutes } from "./speech";
export { spendingRoutes } from "./spending";
export { switchRoutes } from "./switches";
export { MAC_SOCKET_PATH, syncRoutes } from "./sync";
export { timelineRoutes } from "./timeline";
export { transcriptionRoutes } from "./transcription";
export { voiceNoteRoutes } from "./voice-notes";
export { voicePageRoutes } from "./voice-page";
