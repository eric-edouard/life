// Public backup surface; other zones import only this entry. Workers use their narrow leaves.
// biome-ignore lint/performance/noBarrelFile: the zone boundary exposes named APIs and is enforced by voice-zones.
export { archiveHealth, type HealthWatch, healthWatch } from "./archive-health";
export {
  backfillAudio,
  backupOf,
  backupStatus,
  isKept,
  keepRaw,
  MAX_BACKUP_BYTES,
  type RawFile,
  rawPack,
  rawSnapshot,
  snapshotArchive,
} from "./backup";
export { runCommand } from "./export";
export { type Restic, resticFor } from "./restic";
