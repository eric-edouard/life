import { z } from "zod";

/** Canonical hardware shape shared by server, Overview, Mac, iOS, and Android. */
export const ComputerShape = z.enum(["laptop", "mini"]);
export type ComputerShape = z.infer<typeof ComputerShape>;

/** Canonical computer identity: `hasScreen` is only set for `"mini"` (`false` = headless; omitted = screened). */
export const HostComputer = z.object({
  hasScreen: z.boolean().optional(),
  shape: ComputerShape,
});
export type HostComputer = z.infer<typeof HostComputer>;

/** Single deterministic helper state computed once on the server (`never_seen > offline > asleep > paused > updating > awake`). */
export const SatelliteLiveState = z.enum([
  "never_seen",
  "offline",
  "asleep",
  "paused",
  "updating",
  "awake",
]);
export type SatelliteLiveState = z.infer<typeof SatelliteLiveState>;

export const SatelliteUpdateState = z.enum([
  "current",
  "available",
  "updating",
  "needsClick",
]);
export type SatelliteUpdateState = z.infer<typeof SatelliteUpdateState>;

/** Helper Mac app version string shared by heartbeat, update state, and host version records. */
export const SATELLITE_VERSION = z
  .string()
  .max(32)
  .regex(/^\d+\.\d+\.\d+$/u);

/** What the helper reads from `GET /satellite/config`. The host also sends its `hostComputer`, left out so a shape this
 * helper doesn't know never fails the whole config. */
export const RemoteSatelliteConfig = z.object({
  name: z.string().optional(),
  paused: z.boolean().optional(),
  photos: z.object({
    describeEnabled: z.boolean().optional(),
    enabled: z.boolean(),
    from: z.string().optional(),
    prompt: z.string().optional(),
  }),
  screen: z.object({
    enabled: z.boolean(),
    excludedApps: z.array(z.string()),
  }),
});
export type RemoteSatelliteConfig = z.infer<typeof RemoteSatelliteConfig>;

/** Body of `POST /satellite/heartbeat` shared by helper sender and host reader. Intentionally non-strict. */
export const SatelliteHeartbeat = z.object({
  appVersion: SATELLITE_VERSION.optional(),
  availableVersion: SATELLITE_VERSION.optional(),
  collectors: z
    .object({
      photos: z.boolean(),
      screenWords: z.boolean(),
    })
    .strict(),
  files: z.boolean().optional(),
  hostComputer: HostComputer.optional(),
  missingPermissions: z
    .array(z.enum(["screen_recording", "full_disk_access"]))
    .max(4),
  name: z.string().trim().min(1).max(80),
  paused: z.boolean(),
  photosSynced: z.number().int().nonnegative().optional(),
  photosTotal: z.number().int().nonnegative().optional(),
  shape: z.enum(["laptop", "mini"]).optional(),
  state: z.enum(["awake", "sleeping"]),
  updateState: SatelliteUpdateState.optional(),
});
export type SatelliteHeartbeat = z.infer<typeof SatelliteHeartbeat>;

/** Reply from `POST /satellite/heartbeat` shared by host route and helper runner. */
export const SatelliteHeartbeatReply = z.object({
  updates: z.boolean(),
  version: SATELLITE_VERSION,
});
export type SatelliteHeartbeatReply = z.infer<typeof SatelliteHeartbeatReply>;
