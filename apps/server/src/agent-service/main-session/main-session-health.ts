import type { Database } from "bun:sqlite";
import { join } from "node:path";

import { MIN, realTime } from "../../core/clock";
import { CHAT_CHANGES, LIFE_STATE_DIR } from "../../core/paths";
import { WINDOWS } from "../../core/platform";
import { settings } from "../../core/settings";
import type { Settings } from "../../core/settings";
import { readNetworkReachIssues } from "../../host/messaging/chat-changes";
import {
  readLinkFailure,
  WHATSAPP_LINK_HEALTH,
} from "../../host/platform/whatsapp-link-health";
import { readHostUpdateStatus } from "../../host/updates/host-update-status";
import { appHere, enabledSources } from "../../memory/units/sources";
import { signedOutProvidersAt } from "../runtimes/t3/t3-catalog";
import { writing } from "../store/agent-service-writes";
import { insertHostUpdateNoticeEntry } from "../store/thread-writes";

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
    let old: Reach[] = [];
    if (windowsLink !== null) {
      const source = enabled.find((s) => s.bridge?.hasOwnArchive)?.name;
      if (source !== undefined && source.length > 0) {
        const failure = readLinkFailure(windowsLink);
        if (failure !== undefined) {
          old = [{ source, ...failure, reads: null }];
        }
      }
    }
    const sources = enabled
      .filter((s) => s.messaging !== undefined && appHere(s))
      .map((s) => s.name);
    // The old link's failure stands for its network: that one's bridge isn't reading yet.
    messaging = [
      ...old,
      ...readNetworkReachIssues(
        sources.filter((name) => !old.some((o) => o.source === name)),
        path
      ),
    ];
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

/** Posts one main-thread line per newer computer version with a direct Updates link; no extra push (host-update-push owns that). */
export function announceHostUpdateInThread(
  db: Database,
  now = realTime()
): boolean {
  const update = mainSessionHealthAt(now)?.update;
  if (!update) {
    return false;
  }
  const device = update.platform === "windows" ? "PC" : "Mac";
  const action =
    update.confirmOn === "phone" ? "to install it" : "to see how to install it";
  const answer = `Life ${update.target} is ready for your ${device}. [Open Updates](life://open?screen=settings/computer/updates) ${action}.`;
  return writing(db, () =>
    insertHostUpdateNoticeEntry(db, {
      answer,
      at: new Date(now).toISOString(),
      key: `host_update:${update.target}`,
    })
  );
}
