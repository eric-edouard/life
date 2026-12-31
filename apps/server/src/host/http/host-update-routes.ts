import { linkSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { Hono } from "hono";
import { z } from "zod";

import { MIN, realTime, SECOND } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { hostUpdateDirOf } from "../../core/host-update-dir";
import { LIFE_STATE_DIR } from "../../core/paths";
import { readParkedState } from "../backups/move-lease";
import { HEADERS, text } from "../connector/connector-http";
import { isPairedOwnersApp, readPairedApps } from "../connector/oauth-store";
import {
  readSatelliteStatus,
  satelliteHostComputerOf,
  satelliteLiveStateOf,
} from "../connector/satellite-status";
import { isUpdateChecksAllowed } from "../health/update-checks-policy";
import { hostPlatform } from "../platform/host-platform";
import { androidVersion } from "../status/android-version";
import { pilotBuild } from "../status/pilot-build";
import type { HostUpdateStatus } from "../updates/host-update-status";
import {
  OFFER,
  readHostUpdateStatus,
  readLastFailure,
} from "../updates/host-update-status";
import { readMigrationProgress } from "../updates/recovery-handshake";
import type { Admitted } from "./auth";
import {
  isHisPhone,
  isOwnersApp,
  signInBodyLimit,
  signInJsonOf,
} from "./sign-in-routes";

const DIR = hostUpdateDirOf();
const REFRESH = 10 * SECOND;
const OfferDecision = z.strictObject({
  action: z.enum(["update", "later", "skip"]),
  offerId: OFFER,
});
const RecoveryDecision = z.strictObject({
  action: z.enum(["retry", "skip"]),
  recoveryOfferId: OFFER,
});
const CheckDecision = z.strictObject({
  action: z.literal("check"),
});
const CancelDecision = z.strictObject({
  action: z.literal("cancel"),
  attemptId: OFFER,
});
const Decision = z.union([
  OfferDecision,
  RecoveryDecision,
  CheckDecision,
  CancelDecision,
]);
type ParsedDecision = z.infer<typeof Decision>;

const CHECKABLE_PHASES = new Set<string>([
  "current",
  "desktop",
  "available",
  "updated",
  "rolledBack",
  "failed",
]);

// An atomic create, never replacement. Even two connectors overlapping during a restart can't
// replace the winning command. The updater binds it to its own release, expires it and rotates the id.
function publishDecision(
  dir: string,
  id: string,
  decision: ParsedDecision,
  at: number
) {
  const temp = join(dir, `.decision-${crypto.randomUUID()}.tmp`);
  writeFileSync(temp, JSON.stringify({ ...decision, at }), {
    flag: "wx",
    mode: 0o600,
  });
  try {
    linkSync(temp, join(dir, `decision-${id}.json`));
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST") {
      return false;
    }
    throw error;
  } finally {
    rmSync(temp, { force: true });
  }
}

const mapMigrationStage = (
  stage: "backingUp" | "failed" | "migrating" | "preflight" | "verifying"
) =>
  stage === "preflight"
    ? "preparing"
    : stage === "failed"
      ? "recovering"
      : stage;

const TERMINAL_MIGRATION_PHASES = new Set(["updated", "failed", "rolledBack"]);
const NON_TERMINAL_LAST_FAILURE_PHASES = new Set<HostUpdateStatus["phase"]>([
  "current",
  "available",
  "desktop",
]);

/** Validates active recovery transaction + migration progress identity and freshness for both overlay and fallback paths. */
function validMigrationProgress(
  dir: string,
  now: number,
  expectedAttemptId?: string
) {
  const { active, progress } = readMigrationProgress(dirname(dir));
  if (!active || TERMINAL_MIGRATION_PHASES.has(active.phase)) {
    return undefined;
  }
  const activeAttemptId = active.id.toLowerCase();
  if (
    expectedAttemptId !== undefined &&
    activeAttemptId !== expectedAttemptId.toLowerCase()
  ) {
    return { active, activeAttemptId, progress: undefined };
  }
  const validProgress =
    progress !== undefined &&
    progress.attempt.toLowerCase() === activeAttemptId &&
    progress.version === active.target &&
    progress.at <= now &&
    now - progress.at < 2 * MIN
      ? progress
      : undefined;
  return { active, activeAttemptId, progress: validProgress };
}

/** Projects live `migration.json` stage/progress into `GET /host-update` without adding a second `status.json` writer. */
function withMigrationOverlay(
  dir: string,
  status: HostUpdateStatus,
  now: number
): HostUpdateStatus {
  if (status.phase !== "checking") {
    return status;
  }
  const valid = validMigrationProgress(dir, now, status.attemptId);
  if (!valid?.progress) {
    return status;
  }
  const { activeAttemptId, progress } = valid;
  return {
    ...status,
    ...(status.attemptId === undefined &&
    OFFER.safeParse(activeAttemptId).success
      ? { attemptId: activeAttemptId }
      : {}),
    ...(progress.step !== undefined
      ? {
          progress: {
            completed: progress.step,
            ...(progress.total === undefined ? {} : { total: progress.total }),
            unit: "steps" as const,
          },
        }
      : {}),
    stage: mapMigrationStage(progress.stage),
    stageAt: progress.at,
  };
}

/** Synthesizes live migration/repair status from `transaction.json` + `migration.json` when `status.json` is absent or >60s stale (e.g. long Mac admission before MacUpdates starts). */
function fallbackMigrationStatus(
  dir: string,
  now: number
): HostUpdateStatus | undefined {
  const valid = validMigrationProgress(dir, now);
  if (!valid) {
    return undefined;
  }
  const { active, activeAttemptId, progress } = valid;
  const platform = hostPlatform.windows ? "windows" : "mac";
  const attemptId = OFFER.safeParse(activeAttemptId).success
    ? activeAttemptId
    : undefined;
  if (active.phase === "repairNeeded" || active.phase === "manual") {
    return {
      ...(attemptId === undefined ? {} : { attemptId }),
      capabilities: ["check"],
      current: active.old ?? active.target,
      phase: "manual",
      platform,
      stage: "recovering",
      ...(progress === undefined ? {} : { stageAt: progress.at }),
      target: active.target,
    };
  }
  if (active.recoveryProtocol < 2 || !progress) {
    return undefined;
  }
  return {
    ...(attemptId === undefined ? {} : { attemptId }),
    capabilities: ["check"],
    current: active.old ?? progress.version,
    phase: "checking",
    platform,
    ...(progress.step === undefined
      ? {}
      : {
          progress: {
            completed: progress.step,
            ...(progress.total === undefined ? {} : { total: progress.total }),
            unit: "steps" as const,
          },
        }),
    stage: mapMigrationStage(progress.stage),
    stageAt: progress.at,
    target: active.target,
  };
}

const local = {
  android: (dir: string, now: number) => androidVersion(dir, now),
  dir: DIR,
  enabled: () => isUpdateChecksAllowed(),
  now: realTime,
  parked: () => readParkedState(),
  pilot: pilotBuild,
  paired: isPairedOwnersApp,
  satellite: (now: number) => {
    const pairedSat = readPairedApps(now).find((a) => a.isSatellite);
    if (!pairedSat) {
      return undefined;
    }
    const st = readSatelliteStatus()[pairedSat.client];
    const hostComputer = satelliteHostComputerOf(st);
    const state = satelliteLiveStateOf({ now: new Date(now), st });
    return {
      ...(st?.availableVersion !== undefined && {
        availableVersion: st.availableVersion,
      }),
      ...(hostComputer !== undefined && { hostComputer }),
      name: st?.name ?? pairedSat.name,
      ...(hostComputer !== undefined && { shape: hostComputer.shape }),
      state,
      ...(st?.updateState !== undefined && { updateState: st.updateState }),
      ...(st?.appVersion !== undefined && { version: st.appVersion }),
    };
  },
};

type HostUpdateHost = Omit<typeof local, "parked" | "satellite"> & {
  parked?: typeof local.parked;
  satellite?: typeof local.satellite;
};

/** A decision is a receipt only. Installation and verified recovery belong to the desktop updater. */
export function hostUpdateRoutes(host: HostUpdateHost = local): Hono<Admitted> {
  const path = "/host-update";
  return new Hono<Admitted>().on(
    ["GET", "POST"],
    path,
    signInBodyLimit(),
    async (c) => {
      if (!isOwnersApp(c)) {
        return text("phone or Mac app only", 403);
      }
      const post = c.req.method === "POST";
      const parsed = post
        ? Decision.safeParse(await signInJsonOf(c))
        : undefined;
      if (parsed && !parsed.success) {
        return text("invalid decision", 400);
      }
      try {
        // Recheck after the last await. A phone may have been unpaired while sending its body.
        if (!host.paired(c.get("auth").clientId)) {
          return text("unavailable", 403);
        }
        const headers = new Headers(HEADERS);
        headers.set("Life-Protocol", "1-1");
        const parked = (host.parked ?? local.parked)();
        if (parked !== undefined) {
          headers.set("Life-Host-Moving", parked.parkedAt);
        }
        if (!host.enabled()) {
          return post
            ? text("unavailable", 403)
            : new Response(null, { status: 204, headers });
        }
        const now = host.now();
        const rawStatus = readHostUpdateStatus(host.dir, now)?.status;
        if (!parsed) {
          // Each phone's own newest version: GitHub is asked for no other's.
          const isAndroid = c.req.query("phone") === "android";
          const newest = !isHisPhone(c)
            ? undefined
            : isAndroid
              ? host.android(host.dir, now)
              : host.pilot(host.dir, now);
          if (newest !== undefined && newest !== "") {
            headers.set(
              isAndroid ? "Life-Android-Version" : "Life-Pilot-Build",
              newest
            );
          }
          const status = rawStatus
            ? withMigrationOverlay(host.dir, rawStatus, now)
            : fallbackMigrationStatus(host.dir, now);
          if (!status) {
            return new Response(null, { status: 204, headers });
          }
          const lastFailure = NON_TERMINAL_LAST_FAILURE_PHASES.has(status.phase)
            ? readLastFailure(host.dir, now)
            : undefined;
          const sat = (host.satellite ?? local.satellite)(now);
          return Response.json(
            {
              ...status,
              ...(lastFailure === undefined ? {} : { lastFailure }),
              ...(sat === undefined ? {} : { satellite: sat }),
            },
            { headers }
          );
        }
        const cmd = parsed.data;
        const caps = rawStatus?.capabilities ?? [];
        if (cmd.action === "check") {
          if (
            !rawStatus ||
            !caps.includes("check") ||
            !CHECKABLE_PHASES.has(rawStatus.phase)
          ) {
            return text("offer changed", 409);
          }
          writeJson(join(host.dir, "check.json"), now);
          return new Response(null, { status: 202, headers: HEADERS });
        }
        if (cmd.action === "cancel") {
          if (
            !rawStatus ||
            (rawStatus.phase !== "waiting" &&
              rawStatus.phase !== "downloading") ||
            !caps.includes("cancel") ||
            cmd.attemptId !== rawStatus.attemptId ||
            !publishDecision(host.dir, `cancel-${cmd.attemptId}`, cmd, now)
          ) {
            return text("offer changed", 409);
          }
          return new Response(null, { status: 202, headers: HEADERS });
        }
        if ("recoveryOfferId" in cmd) {
          if (
            !caps.includes(cmd.action) ||
            cmd.recoveryOfferId !== rawStatus?.recoveryOfferId ||
            !publishDecision(host.dir, cmd.recoveryOfferId, cmd, now)
          ) {
            return text("offer changed", 409);
          }
          return new Response(null, { status: 202, headers: HEADERS });
        }
        if (cmd.action === "skip" && !caps.includes("skip")) {
          return text("offer changed", 409);
        }
        if (
          cmd.offerId !== rawStatus?.offerId ||
          !publishDecision(host.dir, cmd.offerId, cmd, now)
        ) {
          return text("offer changed", 409);
        }
        return new Response(null, { status: 202, headers: HEADERS });
      } catch {
        return text("update status unavailable", 503);
      }
    }
  );
}

/** Exercise the real public listener and its admission layer without a token or a network dependency. */
export function watchServingConnector(port: number, dir = DIR) {
  const probe = async () => {
    try {
      // No ongoing loopback traffic or health writes outside a recovery rehearsal or update.
      const tx = readJson<{ phase?: string }>(join(dir, "transaction.json"));
      if (
        tx?.phase === undefined ||
        ![
          "installing",
          "preflight",
          "migrating",
          "validating",
          "restoring",
          "restored",
          "restarting",
        ].includes(tx.phase)
      ) {
        return;
      }
      const response = await fetch(`http://127.0.0.1:${port}/host-update`, {
        proxy: false,
        redirect: "error",
        signal: AbortSignal.timeout(3 * SECOND),
      });
      if (
        response.status !== 401 ||
        (await response.text()) !== "unauthorized"
      ) {
        return;
      }
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      writeJson(join(dir, "serving.json"), {
        at: realTime(),
        pid: process.pid,
      });
    } catch {
      // No response or storage failure means no fresh evidence for the recovery process.
    }
  };
  void probe();
  return setInterval(() => {
    void probe();
  }, REFRESH).unref();
}
