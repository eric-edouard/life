import { join } from "node:path";

import { MIN, realTime } from "../../core/clock";
import { CHAT_CHANGES, LIFE_STATE_DIR } from "../../core/paths";
import { WINDOWS } from "../../core/platform";
import { settings } from "../../core/settings";
import type { Settings } from "../../core/settings";
import { withReadOnlyDb } from "../../core/sqlite";
import { readHostUpdateStatus } from "../../host/status/host-update-status";
import {
  readLinkFailure,
  WHATSAPP_LINK_HEALTH,
} from "../../host/status/whatsapp-link-health";
import { appHere, enabledSources } from "../../memory/units/sources";
import { signedOutProvidersAt } from "../runtimes/t3/t3-catalog";

function readUpdate(dir: string, now: number) {
  const snapshot = readHostUpdateStatus(dir, now);
  if (!snapshot) {
    return undefined;
  }
  const { current, deferred, phase, platform, target } = snapshot.status;
  if (
    deferred === true ||
    (phase !== "desktop" && phase !== "available") ||
    target === undefined ||
    Bun.semver.order(target, current) !== 1
  ) {
    return undefined;
  }
  return {
    at: snapshot.at,
    update: {
      current,
      platform,
      target,
      confirmOn: phase === "available" ? "phone" : "computer",
    },
  };
}

interface Reach {
  at: string | number;
  reads: number | null;
  recovery?: string;
  source: string;
  state: "down" | "signed_out";
}

function readMessaging(path: string, sources: readonly string[]) {
  if (!sources.length) {
    return [];
  }
  return withReadOnlyDb(
    path,
    (db) =>
      db
        .query<Reach, []>(
          `select r.source, r.state, r.reads, c.cursor as at from network_reach r
     join cursors c on c.source = 'reach:' || r.source
     where r.state in ('down', 'signed_out')`
        )
        .all()
        .filter((r) => sources.includes(r.source)),
    []
  );
}

let host: ReturnType<typeof readUpdate>;
let messaging: Reach[] = [];

/** Only the existing agent-service poll reads local publications. An unreadable source goes quiet. */
export function refreshMainSessionHealth(
  now = realTime(),
  dir = join(LIFE_STATE_DIR, "host-update"),
  path = CHAT_CHANGES,
  config: Pick<Settings, "sources" | "updateChecks"> = settings(),
  windowsLink: string | null = WINDOWS ? WHATSAPP_LINK_HEALTH : null
) {
  try {
    host = config.updateChecks === false ? undefined : readUpdate(dir, now);
  } catch {
    host = undefined;
  }
  try {
    const enabled = enabledSources(undefined, config.sources);
    if (windowsLink !== null) {
      const source = enabled.find((s) => s.linked)?.name;
      const failure = source && readLinkFailure(windowsLink);
      messaging =
        source && failure ? [{ source, ...failure, reads: null }] : [];
      return;
    }
    const sources = enabled
      .filter((s) => s.messaging !== undefined && appHere(s))
      .map((s) => s.name);
    messaging = readMessaging(path, sources);
  } catch {
    messaging = [];
  }
}

/** No I/O while preparing an ask. Expiry runs from the original observations, never a cache read. */
export function mainSessionHealthAt(now: number) {
  const update =
    host && host.at <= now && now - host.at < MIN ? host.update : undefined;
  const signIn = signedOutProvidersAt(now);
  const networks = messaging.flatMap(
    ({ at, source, state, reads, recovery }) => {
      const observed = Number(at);
      if (
        !Number.isSafeInteger(observed) ||
        observed > now ||
        now - observed >= MIN
      ) {
        return [];
      }
      return [
        {
          source,
          state,
          ...(reads === 1 ? { reads: true } : {}),
          ...(recovery === undefined ? {} : { recovery }),
        },
      ];
    }
  );
  if (!update && !signIn.length && !networks.length) {
    return undefined;
  }
  return {
    ...(update ? { update } : {}),
    ...(signIn.length ? { signIn } : {}),
    ...(networks.length ? { networks } : {}),
  };
}
