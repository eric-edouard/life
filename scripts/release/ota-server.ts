import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { chmod, writeFile } from "node:fs/promises";
import { join } from "node:path";
import process from "node:process";

import { readPhoneOffer } from "./ota-feeds";
import type { HostReader } from "./ota-host";
import { hostReaderOf } from "./ota-host";
import {
  otaLandingHtml,
  SERVICE_WORKER,
  versionInPage,
  webManifestOf,
} from "./ota-page";
import type { PushSubscriptionJson, VapidKeys } from "./ota-push";
import { isPushSubscription, newVapidKeys, pushRequestOf } from "./ota-push";
import type {
  HostCompatibility,
  HostCompatibilityState,
  OtaHostConfig,
  PageBuild,
  PageMaking,
  PageStatus,
  PhoneReport,
} from "./ota-view";
import { changesSinceOf } from "./ota-view";

// The install page's server (`install-phone-ota.ts` copies this file and every `./` file it imports beside its
// `config.json` and runs it under launchd, behind `tailscale serve`): the page and its Home Screen parts, the manifest,
// the build's .ipa, and `status.json`, what the page shows. It sees what an iPhone does with an install: the manifest
// read once he taps Install (`asked`), the .ipa sent (`downloading`), then all of it (`downloaded`); the build each of
// his iPhones then runs comes from its own heartbeats, read from the voice server on loopback (`phones`). iOS's
// installer names no model when it fetches, so a download is never tied to one phone. When a new build appears it pushes one
// notification to each subscribed Home Screen copy (`ota-push.ts`). Standalone: it imports nothing of the repo.

type OtaBuild = PageBuild;

interface OtaEvent {
  at: string;
  build: string;
  commit?: string;
  kind: "asked" | "cut" | "downloaded" | "downloading";
  model?: string;
}

type OtaStatus = PageStatus;

interface OtaConfig {
  /** The icon and font the page shows (`ASSETS`). */
  assetsDir?: string;
  eventsPath: string;
  /** Where to read the main Mac's running Life version and check ancestry (read-only). */
  host?: OtaHostConfig;
  ipaPrefix: string;
  /** The page's own https origin on the tailnet: the sender its pushes name. */
  origin?: string;
  port: number;
  publicDir: string;
  /** Where the push keys, subscriptions and the last announced build live (owner-only files). */
  pushDir?: string;
  title: string;
  /** The voice server on loopback and the file holding Life's token for it: where the phone's build is read. */
  voice?: { secretsPath: string; url: string };
}

/** What the server sends a push service with: `fetch` in the running server, a recorder in tests. */
type PushSend = (
  endpoint: string,
  init: { body: Uint8Array<ArrayBuffer>; headers: Record<string, string> }
) => Promise<{ status: number }>;

/** Each iPhone's newest report, empty before any; undefined when unreadable. */
type PhoneState = PhoneReport[] | undefined;
type PhoneReader = () => Promise<PhoneState>;

/** The .ipa being sent: how much went of how much, and which iPhone tapped Install when known. */
interface Transfer {
  model?: string;
  sent: number;
  total: number;
}

interface PushMessage {
  body: string;
  tag: string;
  title: string;
}

/** The push side: its keys, his subscriptions, and one announcement per new build. */
interface OtaPush {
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

interface PushFiles {
  announced: string;
  keys: string;
  subscriptions: string;
}

/** One running server: its config, its parts and what it remembers between requests. */
interface OtaServer {
  config: OtaConfig;
  ipa: RegExp;
  manifest: string;
  page: string;
  /** The iPhone that most recently tapped Install (`POST /installing`), while fresh; `ambiguous` when two phones
   * tap concurrently before the first download finishes so attribution stays unknown instead of wrong. */
  pendingInstall:
    | { ambiguous?: boolean; at: number; model: string }
    | undefined;
  /** One reading of the phone's build and when it was taken. */
  phone: { at: number; value: PhoneState };
  push: OtaPush;
  readHost: HostReader;
  readPhone: PhoneReader;
  /** The .ipa being sent now; a newer send takes its place. */
  sending: Transfer | undefined;
}

const TIMINGS_MS = {
  /** How often the server looks for a new build to announce. */
  announceEvery: 20_000,
  asked: 45_000,
  /** How long one reading of the running host's compatibility serves the page. */
  hostCache: 15_000,
  /** No build outlives its job's two and a half hours (`tools/release-main.sh`): past it, its process id is some other program's. */
  making: 9_300_000,
  /** How long one reading of the phone's build serves the page. */
  phoneCache: 15_000,
  /** An install's steps older than this are over, whatever the last one was. */
  progress: 300_000,
  pushTimeout: 15_000,
  voiceTimeout: 5000,
} as const;

const HTTP = {
  badRequest: 400,
  bodyLimit: 8192,
  gone: 410,
  notFound: 404,
  /** The first status that is not a success. */
  notSuccess: 300,
} as const;

const OWNER_ONLY = 0o600;
const NO_STORE = { "cache-control": "no-store" };
const ASSETS = new Map([
  ["DMSans.ttf", "font/ttf"],
  ["icon-180.png", "image/png"],
  ["icon-512.png", "image/png"],
]);

const statusOf = (
  latest: PageBuild | null,
  events: OtaEvent[],
  now: number,
  sending: Transfer | undefined
): OtaStatus => {
  const done = events.findLast(
    (e: OtaEvent): boolean => e.kind === "downloaded"
  );
  const last = events.at(-1);
  // A download counts only while its .ipa is still going (none after a restart); an alert he cancelled is forgotten
  // once the page's own wait for it is over; a cut stays news for a while.
  const age = last === undefined ? 0 : now - Date.parse(last.at);
  const isUnderWay =
    last !== undefined &&
    last.build === latest?.build &&
    (sending !== undefined ||
      (last.kind === "asked" && age < TIMINGS_MS.asked) ||
      (last.kind === "cut" && age < TIMINGS_MS.progress));
  return {
    lastDownload: done
      ? {
          at: done.at,
          build: done.build,
          ...(done.commit === undefined ? {} : { commit: done.commit }),
          ...(done.model === undefined ? {} : { model: done.model }),
        }
      : null,
    latest,
    progress: isUnderWay
      ? {
          at: last.at,
          kind: sending === undefined ? last.kind : "downloading",
          ...(sending?.model === undefined
            ? last.model === undefined
              ? {}
              : { model: last.model }
            : { model: sending.model }),
          ...(sending === undefined
            ? {}
            : { sent: sending.sent, total: sending.total }),
        }
      : null,
  };
};

const readJson = <T>(path: string, fallback: T): T => {
  try {
    if (!existsSync(path)) {
      return fallback;
    }
    const value: T = JSON.parse(readFileSync(path, "utf-8"));
    return value;
  } catch {
    return fallback;
  }
};
const writeOwnerOnly = async (path: string, value: unknown): Promise<void> => {
  await writeFile(path, `${JSON.stringify(value)}\n`, { mode: OWNER_ONLY });
  await chmod(path, OWNER_ONLY);
};

/** Each iPhone's newest heartbeat as the voice server's `/status/live` lists it. */
interface VoiceLive {
  phones?: Partial<PhoneReport>[] | null;
}

/** The phones the voice server listed, each with a build and when; undefined when it lists none at all (too old). */
const phonesOf = (phones: VoiceLive["phones"]): PhoneState =>
  Array.isArray(phones)
    ? phones.flatMap((p: Partial<PhoneReport>): PhoneReport[] =>
        p.build !== undefined &&
        p.build !== "" &&
        p.seenAt !== undefined &&
        p.seenAt !== ""
          ? [
              {
                build: p.build,
                model: p.model ?? "unknown",
                runningSince: p.runningSince ?? p.seenAt,
                seenAt: p.seenAt,
              },
            ]
          : []
      )
    : undefined;

/** The build each iPhone last reported, empty before any; undefined when unreadable. */
const readPhoneBuild = async (
  voice: NonNullable<OtaConfig["voice"]>
): Promise<PhoneState> => {
  try {
    const token =
      readJson<{ lifeToken?: string }>(voice.secretsPath, {}).lifeToken ?? "";
    if (token === "") {
      return undefined;
    }
    const res = await fetch(`${voice.url}/status/live`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(TIMINGS_MS.voiceTimeout),
    });
    if (!res.ok) {
      return undefined;
    }
    const live: VoiceLive = await res.json();
    return phonesOf(live.phones);
  } catch {
    return undefined;
  }
};

const RECEIPT_BUILD = /"buildNumber":\s*"(?<build>[^"]+)"/gu;
/** Every build number in Life's TestFlight receipts (`testflight-state.ts`), confirmed or on its way; none when
 * unreadable, so a damaged file never takes the page down.
 * shortcut: receipts keep 50 uploads; have the app report its channel if a phone ever falls further behind. */
const readTestFlightBuilds = (host: OtaHostConfig | undefined): Set<string> => {
  try {
    const kept = readFileSync(
      join(host?.repoDir ?? "", ".git/life-release/testflight.json"),
      "utf-8"
    );
    return new Set(
      [...kept.matchAll(RECEIPT_BUILD)].map(
        (match): string => match.groups?.build ?? ""
      )
    );
  } catch {
    return new Set();
  }
};

const phoneReaderOf = (voice: OtaConfig["voice"]): PhoneReader =>
  voice === undefined
    ? (): Promise<PhoneState> => Promise.resolve(undefined)
    : (): Promise<PhoneState> => readPhoneBuild(voice);

const readVapidKeys = async (path: string): Promise<VapidKeys> => {
  const kept = readJson<VapidKeys | undefined>(path, undefined);
  if (kept) {
    return kept;
  }
  const made = await newVapidKeys();
  await writeOwnerOnly(path, made);
  return made;
};
const readSubscriptions = (path: string): PushSubscriptionJson[] =>
  readJson<PushSubscriptionJson[]>(path, []).filter(isPushSubscription);

/** Sends one message to one subscription: sent, gone (its service answered 404 or 410) or failed. A push that could
 * not go is not retried: the page still shows the build. */
const pushOne = async (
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
    if (status === HTTP.gone || status === HTTP.notFound) {
      return "gone";
    }
    return status < HTTP.notSuccess ? "sent" : "failed";
  } catch {
    return "failed";
  }
};

/** Sends one message to the given subscriptions; a service that answers 404 or 410 loses its subscription. */
const pushTo = async (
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
const announcementOf = (latest: PageBuild, previous: string): string => {
  const changes = changesSinceOf(latest, previous);
  const tail = changes === "" ? "" : `, with ${changes}`;
  return `Build ${latest.build} is ready to install${tail}.`;
};

const announceTo = async (
  files: PushFiles,
  pushAll: (message: PushMessage) => Promise<number>,
  latest: PageBuild | null,
  hostState: HostCompatibilityState = "compatible"
): Promise<number> => {
  if (!latest) {
    return 0;
  }
  const last = readJson<{ build?: string }>(files.announced, {}).build;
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
const otaPushOf = (config: OtaConfig, send: PushSend): OtaPush => {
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
const sendPush: PushSend = (
  endpoint: string,
  init: { body: Uint8Array<ArrayBuffer>; headers: Record<string, string> }
): Promise<{ status: number }> =>
  fetch(endpoint, {
    body: init.body,
    headers: init.headers,
    method: "POST",
    signal: AbortSignal.timeout(TIMINGS_MS.pushTimeout),
  });

const notFound = (): Response =>
  new Response("not found\n", { status: HTTP.notFound });

/** What `install-phone-ota.ts` writes as each step of a build begins, and removes once the build is served. */
interface MakingFile extends Omit<PageMaking, "isRunning"> {
  pid: number;
}
const isRunning = (pid: number): boolean => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
const readMaking = (config: OtaConfig): PageMaking | undefined => {
  const file = readJson<MakingFile | undefined>(
    join(config.publicDir, "..", "making.json"),
    undefined
  );
  return file === undefined
    ? undefined
    : {
        isRunning:
          Date.now() - Date.parse(file.startedAt) < TIMINGS_MS.making &&
          isRunning(file.pid),
        startedAt: file.startedAt,
        step: file.step,
        stepAt: file.stepAt,
      };
};
const parseEvent = (line: string): OtaEvent => {
  const event: OtaEvent = JSON.parse(line);
  return event;
};
const readEvents = (path: string): OtaEvent[] =>
  existsSync(path)
    ? readFileSync(path, "utf-8")
        .split("\n")
        .filter((line: string): boolean => line !== "")
        .map(parseEvent)
    : [];
const MODEL_ID = /^[A-Za-z0-9,._-]{1,40}$/u;
const activeModelOf = (server: OtaServer): string | undefined => {
  const pending = server.pendingInstall;
  if (
    pending === undefined ||
    pending.ambiguous === true ||
    Date.now() - pending.at > TIMINGS_MS.asked
  ) {
    return undefined;
  }
  return pending.model;
};
const note = (
  config: OtaConfig,
  latest: PageBuild,
  kind: OtaEvent["kind"],
  model?: string
): void => {
  const event: OtaEvent = {
    at: new Date().toISOString(),
    build: latest.build,
    commit: latest.commit,
    kind,
    ...(model === undefined ? {} : { model }),
  };
  appendFileSync(config.eventsPath, `${JSON.stringify(event)}\n`);
};
/** A fresh reading of the phone's build, stamped when it was asked for. */
const phoneReadingOf = async (
  readPhone: PhoneReader
): Promise<OtaServer["phone"]> => {
  const at = Date.now();
  return { at, value: await readPhone() };
};
const phoneNowOf = (server: OtaServer): Promise<PhoneState> => {
  if (Date.now() - server.phone.at <= TIMINGS_MS.phoneCache) {
    return Promise.resolve(server.phone.value);
  }
  return phoneReadingOf(server.readPhone).then(
    (reading: OtaServer["phone"]): PhoneState => {
      server.phone = reading;
      return reading.value;
    }
  );
};

const cachedHostReaderOf = (readHost: HostReader): HostReader => {
  const cache = new Map<
    string,
    { at: number; value: HostCompatibility | undefined }
  >();
  return async (
    requiredCommit: string | undefined
  ): Promise<HostCompatibility | undefined> => {
    if (requiredCommit === undefined || requiredCommit === "") {
      return undefined;
    }
    const cached = cache.get(requiredCommit);
    if (cached && Date.now() - cached.at <= TIMINGS_MS.hostCache) {
      return cached.value;
    }
    const at = Date.now();
    const value = await readHost(requiredCommit);
    cache.set(requiredCommit, { at, value });
    return value;
  };
};

/** The .ipa as a stream that counts what went, noting when all of it did or the iPhone hung up. Only the newest
 * send moves the progress and its notes. */
const countedStreamOf = (
  server: OtaServer,
  file: Blob,
  latest: PageBuild
): ReadableStream<Uint8Array> => {
  const reader = file.stream().getReader();
  const model =
    server.sending === undefined ? activeModelOf(server) : undefined;
  server.pendingInstall = undefined;
  const transfer: Transfer = {
    ...(model === undefined ? {} : { model }),
    sent: 0,
    total: file.size,
  };
  server.sending = transfer;
  note(server.config, latest, "downloading", model);
  const end = (kind: OtaEvent["kind"]): void => {
    if (server.sending !== transfer) {
      return;
    }
    server.sending = undefined;
    note(server.config, latest, kind, model);
    // A finished download makes the phone's next report worth reading at once.
    server.phone.at = 0;
  };
  return new ReadableStream({
    cancel(): void {
      end("cut");
      reader.cancel().catch((): undefined => undefined);
    },
    async pull(
      controller: ReadableStreamDefaultController<Uint8Array>
    ): Promise<void> {
      const { done, value } = await reader.read();
      if (done) {
        end("downloaded");
        controller.close();
        return;
      }
      transfer.sent += value.byteLength;
      controller.enqueue(value);
    },
  });
};

const serveIpa = async (
  server: OtaServer,
  path: string,
  req: Request
): Promise<Response> => {
  const isHead = req.method === "HEAD";
  const { dir, latest } = await readPhoneOffer(
    server.config.publicDir,
    server.readHost,
    isHead && isProbe(req),
    path.slice(server.config.ipaPrefix.length + 2, -".ipa".length)
  );
  if (!latest || path !== `/${server.config.ipaPrefix}-${latest.build}.ipa`) {
    return notFound();
  }
  const file = Bun.file(join(dir, path.slice(1)));
  if (!(await file.exists())) {
    return notFound();
  }
  return new Response(
    isHead ? undefined : countedStreamOf(server, file, latest),
    {
      headers: {
        ...NO_STORE,
        "content-length": String(file.size),
        "content-type": "application/octet-stream",
      },
    }
  );
};

const bodyOf = async (req: Request): Promise<unknown> => {
  const text = await req.text();
  return text.length > HTTP.bodyLimit ? undefined : JSON.parse(text);
};
/** The endpoint a push switch names, "" for none. */
const endpointOf = (body: unknown): string =>
  typeof body === "object" &&
  body !== null &&
  "endpoint" in body &&
  typeof body.endpoint === "string"
    ? body.endpoint
    : "";

const pushRoute = async (
  push: OtaPush,
  path: string,
  req: Request
): Promise<Response> => {
  if (path === "/push/key") {
    return Response.json(
      { publicKey: await push.publicKey() },
      { headers: NO_STORE }
    );
  }
  if (req.method !== "POST") {
    return notFound();
  }
  const body = await bodyOf(req).catch((): undefined => undefined);
  if (path === "/push/subscribe" && isPushSubscription(body)) {
    await push.subscribe({ endpoint: body.endpoint, keys: body.keys });
    return Response.json({ ok: true });
  }
  const endpoint = endpointOf(body);
  if (path === "/push/unsubscribe" && endpoint !== "") {
    await push.unsubscribe(endpoint);
    return Response.json({ ok: true });
  }
  if (path === "/push/test" && endpoint !== "") {
    return Response.json({ sent: await push.test(endpoint) });
  }
  return new Response("bad request\n", { status: HTTP.badRequest });
};

/** The page and its Home Screen parts, which never change while the server runs. */
const pageRouteOf = (server: OtaServer, path: string): Response | undefined => {
  if (path === "/health") {
    return new Response("ok\n");
  }
  if (path === "/" || path === "/index.html") {
    return new Response(server.page, {
      headers: { ...NO_STORE, "content-type": "text/html; charset=utf-8" },
    });
  }
  if (path === "/app.webmanifest") {
    return new Response(server.manifest, {
      headers: { ...NO_STORE, "content-type": "application/manifest+json" },
    });
  }
  if (path === "/sw.js") {
    return new Response(SERVICE_WORKER, {
      headers: {
        ...NO_STORE,
        "content-type": "text/javascript; charset=utf-8",
      },
    });
  }
  return undefined;
};

const isProbe = (req: Request): boolean =>
  req.headers.get("X-Life-OTA-Probe") === "1";
const statusResponseOf = async (
  server: OtaServer,
  req: Request
): Promise<Response> => {
  const [{ latest, host }, reported] = await Promise.all([
    readPhoneOffer(server.config.publicDir, server.readHost, isProbe(req)),
    phoneNowOf(server),
  ]);
  const testFlight = readTestFlightBuilds(server.config.host);
  const status = statusOf(
    latest,
    readEvents(server.config.eventsPath),
    Date.now(),
    server.sending
  );
  return Response.json(
    {
      ...status,
      ...(host === undefined ? {} : { host }),
      making: readMaking(server.config),
      page: versionInPage(server.page),
      phones: reported?.map((p: PhoneReport): PhoneReport =>
        testFlight.has(p.build) ? { ...p, isTestFlight: true } : p
      ),
    },
    { headers: NO_STORE }
  );
};

const assetResponseOf = async (
  config: OtaConfig,
  asset: string
): Promise<Response> => {
  const type = ASSETS.get(asset);
  const dir = config.assetsDir ?? "";
  if (type === undefined || dir === "") {
    return notFound();
  }
  const file = Bun.file(join(dir, asset));
  return (await file.exists())
    ? new Response(file, {
        headers: { "cache-control": "max-age=86400", "content-type": type },
      })
    : notFound();
};

const installingRoute = async (
  server: OtaServer,
  req: Request
): Promise<Response> => {
  if (req.method !== "POST") {
    return notFound();
  }
  const body = await bodyOf(req).catch((): undefined => undefined);
  const model =
    typeof body === "object" &&
    body !== null &&
    "model" in body &&
    typeof body.model === "string" &&
    MODEL_ID.test(body.model)
      ? body.model
      : "";
  if (model === "") {
    return new Response("bad request\n", { status: HTTP.badRequest });
  }
  const now = Date.now();
  const existing = server.pendingInstall;
  const isConflict =
    (existing !== undefined &&
      now - existing.at <= TIMINGS_MS.asked &&
      (existing.ambiguous === true || existing.model !== model)) ||
    (server.sending !== undefined && server.sending.model !== model);
  server.pendingInstall = isConflict
    ? { ambiguous: true, at: now, model }
    : { at: now, model };
  return Response.json({ ok: true }, { headers: NO_STORE });
};

const manifestResponseOf = async (
  server: OtaServer,
  req: Request
): Promise<Response> => {
  const version = new URL(req.url).searchParams.get("v");
  const { dir, latest } = await readPhoneOffer(
    server.config.publicDir,
    server.readHost,
    isProbe(req),
    version
  );
  if (!latest || (version !== null && version !== latest.build)) {
    return notFound();
  }
  if (req.method !== "HEAD" && !isProbe(req)) {
    note(server.config, latest, "asked", activeModelOf(server));
  }
  return new Response(Bun.file(join(dir, "manifest.plist")), {
    headers: {
      ...NO_STORE,
      "content-type": "application/xml; charset=utf-8",
    },
  });
};

/** What the owner's own Macs read as their update feed (`mac-feed.ts` fills the folder), and nothing else of it. */
const MAC_FEED_FILE =
  /^\/mac\/(appcast(?:-\d+\.\d+\.\d+)?\.xml|Life-\d+\.\d+\.\d+\.zip)$/u;
const macFeedResponseOf = async (
  config: OtaConfig,
  name: string
): Promise<Response> => {
  const file = Bun.file(join(config.publicDir, "..", "mac", name));
  return (await file.exists())
    ? new Response(file, { headers: NO_STORE })
    : notFound();
};

const routeOf = (server: OtaServer, req: Request): Promise<Response> => {
  const path = new URL(req.url).pathname;
  const macFile = MAC_FEED_FILE.exec(path)?.[1];
  if (macFile !== undefined) {
    return macFeedResponseOf(server.config, macFile);
  }
  const page = pageRouteOf(server, path);
  if (page) {
    return Promise.resolve(page);
  }
  if (path === "/status.json") {
    return statusResponseOf(server, req);
  }
  if (path === "/installing") {
    return installingRoute(server, req);
  }
  if (path.startsWith("/assets/")) {
    return assetResponseOf(server.config, path.slice("/assets/".length));
  }
  if (path.startsWith("/push/")) {
    return pushRoute(server.push, path, req);
  }
  if (path === "/manifest.plist") {
    return manifestResponseOf(server, req);
  }
  if (server.ipa.test(path)) {
    return serveIpa(server, path, req);
  }
  return Promise.resolve(notFound());
};

/** The server's one handler: the page and its parts, its status, the manifest, the build's .ipa and the push
 * switches; anything else is not found. */
const otaHandlerOf = (
  config: OtaConfig,
  push: OtaPush = otaPushOf(config, sendPush),
  readPhone: PhoneReader = phoneReaderOf(config.voice),
  readHost: HostReader = cachedHostReaderOf(hostReaderOf(config.host))
): ((req: Request) => Promise<Response>) => {
  const server: OtaServer = {
    config,
    ipa: new RegExp(`^/${config.ipaPrefix}-[0-9.]+\\.ipa$`),
    manifest: webManifestOf(config.title),
    page: otaLandingHtml(config),
    pendingInstall: undefined,
    phone: { at: 0, value: undefined },
    push,
    readHost,
    readPhone,
    sending: undefined,
  };
  return (req: Request): Promise<Response> => routeOf(server, req);
};

if (import.meta.main) {
  const config: OtaConfig = await Bun.file(
    join(import.meta.dir, "config.json")
  ).json();
  const push = otaPushOf(config, sendPush);
  const readHost = cachedHostReaderOf(hostReaderOf(config.host));
  Bun.serve({
    fetch: otaHandlerOf(config, push, phoneReaderOf(config.voice), readHost),
    hostname: "127.0.0.1",
    port: config.port,
  });
  const announce = async (): Promise<number> => {
    const { latest, host } = await readPhoneOffer(config.publicDir, readHost);
    return await push
      .announce(latest, host?.state ?? "compatible")
      .catch((): number => 0);
  };
  await announce();
  setInterval(announce, TIMINGS_MS.announceEvery);
}

export type { OtaBuild, OtaConfig, OtaEvent, OtaStatus, PushSend };
export { cachedHostReaderOf, otaHandlerOf, otaPushOf, statusOf };
