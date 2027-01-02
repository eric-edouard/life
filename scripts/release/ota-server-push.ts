// Web Push subscription storage, VAPID signing, and new-build announcements for the OTA server.
import { readFileSync } from "node:fs";
import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { PushSubscriptionJson, VapidKeys } from "./ota-push";
import { isPushSubscription, newVapidKeys, pushRequestOf } from "./ota-push";
import type { HostCompatibilityState, PageBuild } from "./ota-view";
import { changesSinceOf } from "./ota-view";

export type OtaBuild = PageBuild;
export type PushSend = (
  endpoint: string,
  init: { body: Uint8Array<ArrayBuffer>; headers: Record<string, string> }
) => Promise<{ status: number }>;

export interface PushMessage {
  body: string;
  tag: string;
  title: string;
}

export interface OtaPush {
  /** Announces `latest` once when the host is compatible: the first compatible build seen is remembered, never
   * announced; a build seen while the host is too old or unknown is held and announced once the host catches up. */
  announce: (
    latest: PageBuild | null,
    hostState?: HostCompatibilityState
  ) => Promise<number>;
  publicKey: () => Promise<string>;
  subscribe: (sub: PushSubscriptionJson) => Promise<void>;
  test: (endpoint: string) => Promise<number>;
  unsubscribe: (endpoint: string) => Promise<void>;
}

export interface PushFiles {
  announced: string;
  keys: string;
  subscriptions: string;
}

export const OWNER_ONLY = 0o600;
export const PUSH_HTTP = { gone: 410, notFound: 404, notSuccess: 300 };
const PUSH_TIMEOUT_MS = 15_000;

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export const readJson = (path: string): unknown => {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
};

export const writeOwnerOnly = async (
  path: string,
  value: unknown
): Promise<void> => {
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
  await chmod(path, OWNER_ONLY);
};

interface PushConfig {
  /** The page's own https origin on the tailnet: the sender its pushes name. */
  origin?: string;
  publicDir: string;
  /** Where the push keys, subscriptions and the last announced build live (owner-only files). */
  pushDir?: string;
}

const isVapidKeys = (v: unknown): v is VapidKeys =>
  isRecord(v) && typeof v.publicKey === "string" && isRecord(v.privateJwk);

export const readVapidKeys = async (path: string): Promise<VapidKeys> => {
  const kept = readJson(path);
  if (isVapidKeys(kept)) {
    return kept;
  }
  const made = await newVapidKeys();
  await writeOwnerOnly(path, made);
  return made;
};
export const readSubscriptions = (path: string): PushSubscriptionJson[] => {
  const raw = readJson(path);
  return Array.isArray(raw) ? raw.filter(isPushSubscription) : [];
};

/** Sends one message to one subscription: sent, gone (its service answered 404 or 410) or failed. A push that could
 * not go is not retried: the page still shows the build. */
export const pushOne = async (
  sub: PushSubscriptionJson,
  message: PushMessage,
  vapid: VapidKeys,
  subject: string,
  send: PushSend
): Promise<"failed" | "gone" | "sent"> => {
  try {
    const req = await pushRequestOf(
      JSON.stringify(message),
      sub,
      vapid,
      subject,
      Date.now()
    );
    const { status } = await send(req.endpoint, {
      body: req.body,
      headers: req.headers,
    });
    if (status === PUSH_HTTP.gone || status === PUSH_HTTP.notFound) {
      return "gone";
    }
    return status < PUSH_HTTP.notSuccess ? "sent" : "failed";
  } catch {
    return "failed";
  }
};

/** Sends one message to the given subscriptions; a service that answers 404 or 410 loses its subscription. */
export const pushTo = async (
  files: PushFiles,
  sendTo: (sub: PushSubscriptionJson, vapid: VapidKeys) => Promise<string>,
  targets: PushSubscriptionJson[]
): Promise<number> => {
  const vapid = await readVapidKeys(files.keys);
  const outcomes = await Promise.all(
    targets.map((sub: PushSubscriptionJson): Promise<string> =>
      sendTo(sub, vapid)
    )
  );
  const gone = new Set(
    targets
      .filter(
        (_: PushSubscriptionJson, i: number): boolean => outcomes[i] === "gone"
      )
      .map((sub: PushSubscriptionJson): string => sub.endpoint)
  );
  if (gone.size > 0) {
    await writeOwnerOnly(
      files.subscriptions,
      readSubscriptions(files.subscriptions).filter(
        (s: PushSubscriptionJson): boolean => !gone.has(s.endpoint)
      )
    );
  }
  return outcomes.filter((outcome: string): boolean => outcome === "sent")
    .length;
};

/** "Build X is ready to install, with 3 changes." counting the changes made since the build announced before. */
export const announcementOf = (latest: PageBuild, previous: string): string => {
  const changes = changesSinceOf(latest, previous);
  const tail = changes === "" ? "" : `, with ${changes}`;
  return `Build ${latest.build} is ready to install${tail}.`;
};

export const announceTo = async (
  files: PushFiles,
  pushAll: (message: PushMessage) => Promise<number>,
  latest: PageBuild | null,
  hostState: HostCompatibilityState = "compatible"
): Promise<number> => {
  if (!latest) {
    return 0;
  }
  const announced = readJson(files.announced);
  const last =
    isRecord(announced) && typeof announced.build === "string"
      ? announced.build
      : undefined;
  if (hostState !== "compatible") {
    // Remember that a build was held even on a fresh server so it announces once the host catches up (including across restarts).
    if (last === undefined) {
      await writeOwnerOnly(files.announced, { build: "" });
    }
    return 0;
  }
  if (last === latest.build) {
    return 0;
  }
  await writeOwnerOnly(files.announced, { build: latest.build });
  if (last === undefined) {
    return 0;
  }
  const sent = await pushAll({
    body: announcementOf(latest, last),
    tag: "build",
    title: "New Life build",
  });
  // His tap on the page is the only way a build installs, and this push is what asks for it: say whether it went.
  process.stdout.write(
    `${new Date().toISOString()} build ${latest.build} announced: ${sent} push service(s) accepted it\n`
  );
  return sent;
};

/** The push side: its keys, his subscriptions, and one announcement per new build. */
export const otaPushOf = (config: PushConfig, send: PushSend): OtaPush => {
  const dir = config.pushDir ?? join(config.publicDir, "..");
  const files: PushFiles = {
    announced: join(dir, "push-announced.json"),
    keys: join(dir, "push-keys.json"),
    subscriptions: join(dir, "push-subscriptions.json"),
  };
  const subject = config.origin ?? "https://localhost";
  const pushMessage = (
    targets: PushSubscriptionJson[],
    message: PushMessage
  ): Promise<number> =>
    pushTo(
      files,
      (sub: PushSubscriptionJson, vapid: VapidKeys): Promise<string> =>
        pushOne(sub, message, vapid, subject, send),
      targets
    );
  const keepWithout = (endpoint: string): PushSubscriptionJson[] =>
    readSubscriptions(files.subscriptions).filter(
      (s: PushSubscriptionJson): boolean => s.endpoint !== endpoint
    );
  return {
    announce: (
      latest: PageBuild | null,
      hostState: HostCompatibilityState = "compatible"
    ): Promise<number> =>
      announceTo(
        files,
        (message: PushMessage): Promise<number> =>
          pushMessage(readSubscriptions(files.subscriptions), message),
        latest,
        hostState
      ),
    publicKey: async (): Promise<string> =>
      (await readVapidKeys(files.keys)).publicKey,
    subscribe: (sub: PushSubscriptionJson): Promise<void> =>
      writeOwnerOnly(files.subscriptions, [...keepWithout(sub.endpoint), sub]),
    test: (endpoint: string): Promise<number> =>
      pushMessage(
        readSubscriptions(files.subscriptions).filter(
          (s: PushSubscriptionJson): boolean => s.endpoint === endpoint
        ),
        {
          body: "Notifications from your Mac work.",
          tag: "test",
          title: "Life Updates",
        }
      ),
    unsubscribe: (endpoint: string): Promise<void> =>
      writeOwnerOnly(files.subscriptions, keepWithout(endpoint)),
  };
};

/** Posts one push to the service his phone named. */
export const sendPush: PushSend = (
  endpoint: string,
  init: { body: Uint8Array<ArrayBuffer>; headers: Record<string, string> }
): Promise<{ status: number }> =>
  fetch(endpoint, {
    body: init.body,
    headers: init.headers,
    method: "POST",
    signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
  });
