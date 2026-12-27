import { settings } from "../../core/settings";
import { SOURCES } from "../../memory/units/sources";
import { readPairedApps } from "../connector/oauth-store";
import {
  revokeSatelliteClients,
  SATELLITE_STATUS_FILE,
} from "../connector/satellite-status";
import { changeSetting } from "./settings-gate";

/**
 * Shared safe disconnect on the primary host, used by both `POST /overview/satellite/disconnect` and
 * `POST /satellite/unpair`. Revokes the target satellite OAuth client(s), clears stored status, and
 * disables capture BEFORE resetting `.source` to `"local"` for any collector currently set to `"satellite"`,
 * leaving already-local collectors and synced history untouched.
 */
export async function disconnectSatelliteOnPrimary({
  clientId,
  statusFile = SATELLITE_STATUS_FILE,
}: {
  clientId?: string;
  statusFile?: string;
} = {}): Promise<{ revoked: string[] }> {
  const { revoked } = revokeSatelliteClients({
    ...(clientId === undefined ? {} : { clientId }),
    statusFile,
  });
  const remainingSatellites = readPairedApps().filter((a) => a.isSatellite);
  if (remainingSatellites.length === 0) {
    const s = settings();
    const changes: { key: string; value: unknown }[] = [];
    if (s.screen?.source === "satellite") {
      changes.push(
        { key: "screen.remembersWords", value: false },
        { key: "screen.source", value: "local" }
      );
    }
    if (s.photos?.source === "satellite") {
      const photosName = SOURCES.find((d) => d.photos !== undefined)?.name;
      if (photosName !== undefined && s.sources.includes(photosName)) {
        changes.push({
          key: "sources",
          value: s.sources.filter((src) => src !== photosName),
        });
      }
      changes.push({ key: "photos.source", value: "local" });
    }
    if (changes.length > 0) {
      await changeSetting(changes, "satellite disconnected", "tap", {
        by: "tap",
      });
    }
  }
  return { revoked };
}
