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
