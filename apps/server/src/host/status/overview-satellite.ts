import { MIN } from "../../core/clock";
import type { settings } from "../../core/settings";
import type { OverviewSatellite } from "../../wire/overview";
import type { StoredSatelliteStatus } from "../connector/satellite-status";
import {
  satelliteHostComputerOf,
  satelliteLiveStateOf,
} from "../connector/satellite-status";

const SATELLITE_OFFLINE_MS = 15 * MIN;

function shortClockOf(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return "";
  }
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

/** Pure derivation of the paired helper Mac's overview state (Version B "Two computers"). */
export function satelliteOverviewOf({
  desiredPaused,
  now,
  pairedSatellite,
  saved,
  statusByClient,
}: {
  desiredPaused?: boolean;
  now: Date;
  pairedSatellite: { client: string; name: string } | undefined;
  saved: ReturnType<typeof settings>;
  statusByClient: Record<string, StoredSatelliteStatus>;
}): OverviewSatellite | null {
  if (!pairedSatellite) {
    return null;
  }
  const st = statusByClient[pairedSatellite.client];
  const name = st?.name ?? pairedSatellite.name;
  const collects: string[] = [];
  if (saved.photos?.source === "satellite") {
    collects.push("Photos");
  }
  if (
    saved.screen?.source === "satellite" &&
    saved.screen.remembersWords === true
  ) {
    collects.push("Remember the screen");
  }
  const liveState = satelliteLiveStateOf({
    now,
    offlineMs: SATELLITE_OFFLINE_MS,
    st,
  });
  const isSleeping = liveState === "asleep" || liveState === "offline";
  const paused = (desiredPaused ?? st?.paused) === true;
  const missingPermissions = st?.missingPermissions ?? [];
  const lastSynced = st?.lastSyncedAt ?? null;
  let health: OverviewSatellite["health"] = "ok";
  let line = "Connected";
  let status = "Connected.";
  if (liveState === "never_seen") {
    health = "away";
    line = "Waiting for helper";
    status = "Paired. Waiting for its first check-in.";
  } else if (liveState === "offline") {
    health = "away";
    const hhmm = st ? shortClockOf(st.lastSeenAt) : "";
    line = hhmm ? `Last seen ${hhmm}` : "Offline";
    status = hhmm
      ? `Last seen at ${hhmm}. It catches up when it’s back online.`
      : "Offline. It catches up when it’s back online.";
  } else if (liveState === "asleep") {
    health = "away";
    const hhmm = st ? shortClockOf(st.lastSeenAt) : "";
    line = hhmm ? `Asleep since ${hhmm}` : "Asleep";
    status = hhmm
      ? `Asleep since ${hhmm}. It catches up when it wakes.`
      : "Asleep. It catches up when it wakes.";
  } else if (liveState === "paused") {
    health = "off";
    line = "Paused";
    status = "Paused. Nothing is read or sent.";
  } else if (liveState === "updating") {
    health = "ok";
    line = "Updating";
    status = `Updating on ${name}.`;
  } else if (st !== undefined) {
    const needsPhotosPerm =
      saved.photos?.source === "satellite" &&
      missingPermissions.includes("full_disk_access");
    const needsScreenPerm =
      saved.screen?.source === "satellite" &&
      saved.screen.remembersWords === true &&
      missingPermissions.includes("screen_recording");
    if (needsPhotosPerm || needsScreenPerm) {
      health = "broken";
      line = "Needs permission";
      status = `Open Life on ${name} and click Allow.`;
    } else if (
      saved.photos?.source === "satellite" &&
      st.photosTotal !== undefined &&
      st.photosTotal > 0 &&
      (st.photosSynced ?? 0) < st.photosTotal
    ) {
      line = "Sending photos";
      status = "Sending your photos.";
    } else if (lastSynced !== null) {
      line = "Up to date";
      status = "Everything is up to date.";
    } else {
      line = "Connected";
      status =
        collects.length === 0
          ? "Turn on Photos or Remember the screen below."
          : "Waiting for first sync.";
    }
  }
  const hostComputer = satelliteHostComputerOf(st);
  return {
    ...(st?.appVersion !== undefined && { appVersion: st.appVersion }),
    ...(st?.availableVersion !== undefined && {
      availableVersion: st.availableVersion,
    }),
    clientId: pairedSatellite.client,
    collects,
    health,
    ...(hostComputer !== undefined && { hostComputer }),
    isSleeping,
    lastSynced,
    line,
    missingPermissions,
    name,
    paused,
    ...(st?.photosSynced !== undefined && { photosSynced: st.photosSynced }),
    ...(st?.photosTotal !== undefined && { photosTotal: st.photosTotal }),
    state: liveState,
    status,
    ...(st?.updateState !== undefined && { updateState: st.updateState }),
  };
}
