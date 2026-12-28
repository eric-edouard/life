// The voice server's tables, by group: drizzle-kit reads them through this index (drizzle.config.ts).
export { appleHealth } from "./apple-health";
export { buttonPresses } from "./button-presses";
export * from "./conversations-and-runs";
export * from "./device-reports";
export {
  heyLifeCheckChoices,
  heyLifeTranscriberChoices,
  type MacEngine,
  macEngines,
  processingSwitches,
  transcriberChoices,
  transcribers,
} from "./processing-switches";
export * from "./recording-privacy";
export * from "./sources-and-pages";
export * from "./speakers-and-people";
export * from "./transcription-jobs";
