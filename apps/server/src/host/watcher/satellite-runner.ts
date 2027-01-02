import { clock, MIN, SECOND } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { screenWords } from "../processes/remember-screen";
import {
  fetchSatelliteConfig,
  pushSatelliteCollect,
  satelliteUpdateTo,
  sendSatelliteHeartbeat,
} from "./satellite-client";
import type { LifeApp } from "./satellite-follow";
import { LIFE_APP, lookAfterLifeApp } from "./satellite-follow";
import { syncPhotosPass } from "./satellite-photos-sync";
import {
  flushScreenSpoolOnce,
  keepSatelliteScreenLook,
} from "./satellite-screen-spool";
import type { SatelliteFetch } from "./satellite-store";
import {
  purgeScreenSpool,
  readSatelliteConfig,
  readSatelliteToken,
  SATELLITE_ROOT,
  writeSatelliteConfig,
} from "./satellite-store";

export {
  authedSatelliteFetch,
  countAcknowledgedPhotos,
  detectSatelliteMissingPermissions,
  pushSatelliteCollect,
  satelliteHostVersion,
  satelliteUpdateTo,
  sendSatelliteHeartbeat,
  sendSatelliteUnpair,
} from "./satellite-client";
export { syncPhotosPass } from "./satellite-photos-sync";
export {
  flushScreenSpoolOnce,
  keepSatelliteScreenLook,
} from "./satellite-screen-spool";

// MacBook Satellite runner: executes `screen-words` (reusing `remember-screen.ts`'s `screenWords({ keep, recordStatus: false })`
// and pre-spool privacy filtering via `isScreenLookExcluded`) and `photos` (+ local Qwen `describePhotos()` with
// injected `since`, `prompt`, and satellite-local `descriptions` path), flushing byte-bounded batches over HTTPS.

const FLUSH_BASE_MS = 5 * SECOND;
const FLUSH_MAX_BACKOFF_MS = 5 * MIN;
const CONFIG_EVERY_MS = 5 * SECOND;
const HEARTBEAT_EVERY_MS = 5 * MIN;
const LIFE_APP_EVERY_MS = MIN;
const PHOTOS_EVERY_MS = 10 * MIN;

/** Long-running satellite daemon loop (for `bun life satellite run` / LaunchAgent). */
export async function runSatelliteLoop(
  signal: AbortSignal,
  opts: {
    app?: LifeApp;
    fetchFn?: SatelliteFetch;
    now?: () => Date;
    root?: string;
  } = {}
): Promise<void> {
  const root = opts.root ?? SATELLITE_ROOT;
  const nowOf = opts.now ?? clock;
  const pairingNow = (): { clientId: string; origin: string } | undefined => {
    const c = readSatelliteConfig(root);
    const t = readSatelliteToken(root);
    if (!c || !t || (t.origin !== undefined && t.origin !== c.origin)) {
      return undefined;
    }
    return { clientId: t.clientId, origin: c.origin };
  };
  let activePairing: { clientId: string; origin: string } | undefined =
    pairingNow();
  const initialCfg = readSatelliteConfig(root);
  let remoteScreenEnabled =
    activePairing !== undefined &&
    initialCfg?.remoteScreenEnabled === true &&
    initialCfg.remoteExcludedApps !== undefined;
  let lastPhotosActive =
    initialCfg?.collectors.photos === true && initialCfg.paused !== true;
  let excludedApps: string[] =
    activePairing !== undefined ? (initialCfg?.remoteExcludedApps ?? []) : [];
  let backoffMs = FLUSH_BASE_MS;
  let nextPhotoAt = 0;

  const samePairing = (
    a: { clientId: string; origin: string } | undefined,
    b: { clientId: string; origin: string } | undefined
  ) => a?.origin === b?.origin && a?.clientId === b?.clientId;

  const resetIfPairingChanged = () => {
    const current = pairingNow();
    if (!samePairing(current, activePairing)) {
      remoteScreenEnabled = false;
      excludedApps = [];
      activePairing = current;
    }
  };

  const refreshConfig = async () => {
    resetIfPairingChanged();
    const pairingBefore = activePairing;
    const beforeCfg = readSatelliteConfig(root);
    if (beforeCfg?.pendingCollect !== undefined) {
      const pushed = await pushSatelliteCollect(beforeCfg.pendingCollect, opts);
      if (pushed === "ok") {
        const afterPush = readSatelliteConfig(root);
        if (
          afterPush &&
          JSON.stringify(afterPush.pendingCollect) ===
            JSON.stringify(beforeCfg.pendingCollect)
        ) {
          const { pendingCollect: _, ...rest } = afterPush;
          writeSatelliteConfig(rest, root);
        }
      } else if (pushed === "revoked" || pushed === "reauth_required") {
        return pushed;
      } else {
        return "transient" as const;
      }
    }
    const res = await fetchSatelliteConfig(opts);
    if (
      res.state === "ok" &&
      pairingBefore !== undefined &&
      samePairing(pairingNow(), pairingBefore)
    ) {
      remoteScreenEnabled = res.config.screen.enabled;
      excludedApps = res.config.screen.excludedApps;
      const current = readSatelliteConfig(root);
      if (current && current.pendingCollect === undefined) {
        const nextPhotos = res.config.photos.enabled;
        const nextScreen = res.config.screen.enabled;
        const nextPaused = res.config.paused ?? current.paused === true;
        const nextHostName = res.config.name ?? current.hostName;
        if (
          current.collectors.photos !== nextPhotos ||
          current.collectors.screenWords !== nextScreen ||
          (current.paused === true) !== nextPaused ||
          current.hostName !== nextHostName ||
          current.remoteScreenEnabled !== nextScreen ||
          JSON.stringify(current.remoteExcludedApps ?? []) !==
            JSON.stringify(res.config.screen.excludedApps)
        ) {
          writeSatelliteConfig(
            {
              ...current,
              collectors: {
                photos: nextPhotos,
                screenWords: nextScreen,
              },
              ...(nextHostName !== undefined && { hostName: nextHostName }),
              paused: nextPaused,
              remoteExcludedApps: res.config.screen.excludedApps,
              remoteScreenEnabled: nextScreen,
            },
            root
          );
          if (!nextScreen) {
            purgeScreenSpool(root);
          }
        }
        const nextPhotosActive = nextPhotos && !nextPaused;
        if (nextPhotosActive && !lastPhotosActive) {
          nextPhotoAt = 0;
        }
        lastPhotosActive = nextPhotosActive;
      }
      return "ok" as const;
    }
    if (!samePairing(pairingNow(), pairingBefore)) {
      resetIfPairingChanged();
    }
    return res.state;
  };

  let wasReached = (await refreshConfig()) === "ok";

  const isScreenActiveNow = () => {
    resetIfPairingChanged();
    const c = readSatelliteConfig(root);
    return (
      activePairing !== undefined &&
      remoteScreenEnabled &&
      c?.collectors.screenWords === true &&
      c.paused !== true &&
      readSatelliteToken(root)?.status === "ok"
    );
  };

  const screenTask = screenWords({
    excluded: () => excludedApps,
    isOn: isScreenActiveNow,
    isPaused: () => false,
    keep: (look, leftOut) => {
      if (!isScreenActiveNow() || activePairing === undefined) {
        return;
      }
      keepSatelliteScreenLook(look, leftOut, activePairing, {
        now: nowOf,
        root,
      });
    },
    recordStatus: false,
  });

  const controller = new AbortController();
  signal.addEventListener("abort", () => controller.abort(), { once: true });

  const screenLoop = screenTask
    .run(controller.signal)
    .catch((error: unknown) => {
      log("run.error", { ...errorOf(error), step: "satellite.screen" });
    });

  let nextHeartbeatAt = 0;
  let nextLifeAppAt = 0;
  let nextFlushAt = 0;
  let photoPassInFlight: Promise<void> | undefined;
  let nextConfigAt = nowOf().getTime() + CONFIG_EVERY_MS;
  const launchPhotoPass = () => {
    photoPassInFlight = syncPhotosPass(opts)
      .then((photoRes) => {
        if (
          photoRes.state === "revoked" ||
          photoRes.state === "reauth_required"
        ) {
          log("run.error", {
            error: photoRes.state,
            step: "satellite.stopped",
          });
          controller.abort();
        }
      })
      .catch((error: unknown) => {
        log("run.error", { ...errorOf(error), step: "satellite.photos" });
      })
      .finally(() => {
        photoPassInFlight = undefined;
      });
  };
  try {
    while (!controller.signal.aborted) {
      const t = nowOf().getTime();
      if (t >= nextConfigAt) {
        const cfgState = await refreshConfig();
        nextConfigAt = t + CONFIG_EVERY_MS;
        if (cfgState === "revoked" || cfgState === "reauth_required") {
          log("run.error", { error: cfgState, step: "satellite.stopped" });
          controller.abort();
          break;
        }
        // Back after a gap, as when it restarts on an update: ask its version now, not at the next heartbeat.
        const isReached = cfgState === "ok";
        if (isReached && !wasReached) {
          nextHeartbeatAt = 0;
        }
        wasReached = isReached;
      }
      if (t >= nextFlushAt) {
        const flush = await flushScreenSpoolOnce(opts);
        if (flush === "revoked" || flush === "reauth_required") {
          log("run.error", { error: flush, step: "satellite.stopped" });
          controller.abort();
          break;
        }
        if (flush === "disabled") {
          remoteScreenEnabled = false;
          backoffMs = FLUSH_BASE_MS;
        } else if (flush === "transient") {
          backoffMs = Math.min(backoffMs * 2, FLUSH_MAX_BACKOFF_MS);
        } else {
          backoffMs = FLUSH_BASE_MS;
        }
        nextFlushAt = nowOf().getTime() + backoffMs;
      }
      if (t >= nextHeartbeatAt) {
        nextHeartbeatAt = t + HEARTBEAT_EVERY_MS;
        await sendSatelliteHeartbeat("awake", opts).catch((error: unknown) => {
          log("run.error", {
            ...errorOf(error),
            step: "satellite.heartbeat",
          });
        });
      }
      const loopCfg = readSatelliteConfig(root);
      if (t >= nextLifeAppAt) {
        nextLifeAppAt = t + LIFE_APP_EVERY_MS;
        await lookAfterLifeApp({
          app: opts.app ?? LIFE_APP,
          now: nowOf,
          readTarget: () =>
            readSatelliteConfig(root)?.paused === true
              ? undefined
              : satelliteUpdateTo({ now: nowOf, root }),
          root,
        }).catch((error: unknown) => {
          log("run.error", { ...errorOf(error), step: "satellite.lifeApp" });
        });
      }
      if (
        loopCfg?.collectors.photos === true &&
        loopCfg.paused !== true &&
        t >= nextPhotoAt &&
        photoPassInFlight === undefined
      ) {
        nextPhotoAt = t + PHOTOS_EVERY_MS;
        launchPhotoPass();
      }
      const nextWakeAt = Math.min(nextConfigAt, nextFlushAt);
      const sleepMs = Math.max(
        250,
        Math.min(CONFIG_EVERY_MS, nextWakeAt - nowOf().getTime())
      );
      await Bun.sleep(sleepMs);
    }
  } finally {
    controller.abort();
    await sendSatelliteHeartbeat("sleeping", opts).catch((error: unknown) => {
      log("run.error", {
        ...errorOf(error),
        step: "satellite.heartbeat",
      });
    });
    await Promise.allSettled([screenLoop, photoPassInFlight]);
  }
}
