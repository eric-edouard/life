import { join } from "node:path";

import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";

import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { isOn, off } from "../../core/outputs";
import { LIFE_CODE_DIR } from "../../core/paths";
import { isOwnLife } from "../../core/platform";
import { settings } from "../../core/settings";
import { MAX_POLL_WAIT_MS } from "../../events/events";
import { VOICE_URL } from "../../sources/voice-server/voice-server-call";
import {
  connector,
  HEADERS,
  LOCAL_PORT,
  PUBLIC_PORT,
  WEB_PORT,
} from "../connector/connector-http";
import { keyRefusal } from "../connector/local-key";
import { isPairedClient } from "../connector/oauth-store";
import { hostPlatform } from "../platform/host-platform";
import { syncEmbedderModel } from "../watcher/watch-jobs";
import { artifactRoutes } from "./artifact-routes";
import { askFileRoutes } from "./ask-files-routes";
import type { Admitted } from "./auth";
import { admittedPort, ownerTokens } from "./auth";
import { chatFileRoutes } from "./chat-files-routes";
import { hostUpdateRoutes, watchServingConnector } from "./host-update-routes";
import { liveActivityRoutes } from "./live-activity-routes";
import { startMacLinkOnceKeyed } from "./mac-link";
import { createMcp } from "./mcp";
import { createIssuer } from "./oauth";
import { phoneReportingRoute } from "./phone-reporting-route";
import { signInRoutes } from "./sign-in-routes";
import { createStatusReads } from "./status-reads";
import { warmChatFold } from "./tools/messaging-tools";
import { unlockRoutes } from "./unlock-routes";
import { vaultConnectRoute } from "./vault-connect-route";
import { vaultRoutes } from "./vault-routes";
import { forwardToVoice } from "./voice-forward";
import { startWebAddress, webAddressRoutes } from "./web-address";

// The gateway's one HTTP server, on loopback; a tunnel forwards the `connector` setting's origin to it, and the phone
// link its streams.

/** Life's own bodies; what goes to the voice server is its own to cap. */
const BODY = 256 * 1024;
/** First and longest wait before trying a taken `LOCAL_PORT` again. */
const LOCAL_RETRY_START_MS = 500;
/** The public port's idle limit: past a held poll's longest wait. */
const PUBLIC_IDLE_S = MAX_POLL_WAIT_MS / 1000 + 10;
const LOCAL_RETRY_MAX_MS = 10_000;

/**
 * Serves on loopback, bodies up to 256 KiB: the app's status reads on `LOCAL_PORT`, by its local key, always; and
 * unless the connector is off, on `PUBLIC_PORT` (where a tunnel forwards its origin, and the Mac link its streams) the
 * connector, its issuer, Life's brand and the voice server's routes (`/voice/*`, its bodies capped by the voice
 * server). The key is never taken on the public port. 404 for any other path.
 */
export function serve() {
  // The app's port taken (a transient restart clash or another install's gateway) only leaves the app without its
  // status until a retry binds it; the public port never waits on it.
  const local = listenWithRetry(
    LOCAL_PORT,
    createStatusReads(keyRefusal()).notFound(notFound),
    // Disable Bun's 10 s default idle timeout: `/network/sign-in` holds display-and-wait polls (25 s) and first-time Synapse setup.
    { idleTimeout: 0, maxRequestBodySize: BODY }
  );
  const why = off("connector");
  if (why) {
    console.log(`${why}: /mcp is off`);
    return;
  }
  // Bun's own cap only: Life's routes keep theirs (`bodyLimit`), and the voice server caps its own. Idle past a held
  // `events/poll` (`MAX_POLL_WAIT_MS`), never cut by Bun's 10 s default.
  const routes = publicPortRoutes();
  try {
    listen(PUBLIC_PORT, routes, undefined, PUBLIC_IDLE_S);
  } catch (error) {
    local.stop();
    throw error;
  }
  watchServingConnector(PUBLIC_PORT);
  startMacLinkOnceKeyed();
  // The web address's TLS end: the same routes behind its certificate, listened again on each renewal.
  let web: ReturnType<typeof Bun.serve> | undefined;
  startWebAddress((tls) => {
    web?.stop();
    web = listen(WEB_PORT, routes, undefined, PUBLIC_IDLE_S, tls);
  });
  // Off the start's own turn: the fold's whole read (~2 s) never holds the ports before they answer once.
  setTimeout(warmChatFold, 0);
}

/**
 * Listens on `port`, or retries with bounded backoff until it binds or `stop()` is called: a transient clash on
 * `LOCAL_PORT` recovers on its own without blocking `PUBLIC_PORT` or restarting the gateway.
 */
export function listenWithRetry(
  port: number,
  app: Hono,
  options: {
    idleTimeout?: number;
    maxDelayMs?: number;
    maxRequestBodySize?: number;
    startDelayMs?: number;
  } = {}
) {
  const maxDelayMs = options.maxDelayMs ?? LOCAL_RETRY_MAX_MS;
  let delayMs = options.startDelayMs ?? LOCAL_RETRY_START_MS;
  let server: ReturnType<typeof Bun.serve> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let lastError: string | undefined;

  const attempt = () => {
    timer = undefined;
    if (stopped) {
      return;
    }
    try {
      server = listen(
        port,
        app,
        options.maxRequestBodySize,
        options.idleTimeout
      );
    } catch (error) {
      const { message } = error as Error;
      if (message !== lastError) {
        lastError = message;
        console.error(`Life: 127.0.0.1:${port} is off: ${message}`);
      }
      timer = setTimeout(attempt, delayMs);
      timer.unref?.();
      delayMs = Math.min(delayMs * 2, maxDelayMs);
    }
  };

  attempt();
  return {
    server: () => server,
    stop() {
      stopped = true;
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      server?.stop(true);
      server = undefined;
    },
  };
}

/** Any path a port's app has no route for. */
const notFound = () => new Response("not found", { status: 404 });

/** One listener on loopback, for `app`'s routes; a port it can't take throws. */
function listen(
  port: number,
  app: Hono,
  maxRequestBodySize?: number,
  idleTimeout?: number,
  tls?: { cert: string; key: string }
) {
  const server = Bun.serve({
    // No stack traces or source in an error page: much of this answers before a token.
    development: false,
    fetch: app.fetch,
    hostname: "127.0.0.1",
    ...(idleTimeout === undefined ? {} : { idleTimeout }),
    ...(maxRequestBodySize ? { maxRequestBodySize } : {}),
    port,
    ...(tls ? { tls } : {}),
  });
  console.log(`Life: listening on 127.0.0.1:${server.port}`);
  return server;
}

/**
 * Life's brand, nothing of his, open to all at its paths in the repo (so the guide's links work): his agent styles what
 * it makes for him with it.
 */
const BRAND = [
  "docs/brand.md",
  "assets/brand/tokens.css",
  "assets/brand/life.svg",
  "assets/icon/icon.svg",
];
const brand = new Hono();
for (const file of BRAND) {
  brand.get(
    `/${file}`,
    () =>
      new Response(Bun.file(join(LIFE_CODE_DIR, file)), { headers: HEADERS })
  );
}

/**
 * Where `/voice` forwards: the `voice.url` setting, else voice's own address on his own Life alone (a demo Life never
 * fronts his voice); none, no `/voice`.
 */
export const voiceAddressOf = ({
  own,
  set,
}: {
  own: boolean;
  set: string | undefined;
}) => set ?? (own ? VOICE_URL : undefined);

/**
 * The connector's parts: its issuer, /mcp (behind Life's own tokens) and Life's brand, bodies up to 256 KiB; Ask Life's
 * files (`/files`, his token, up to 25 MiB); a chat message's files (`/chat-files`, his token); the phone's web address proof (`/web-address/proof`, his token); his card's sign-in form (`/sign-in`, `/sign-in/code`, his phone's app only); his phone's onboarding steps (`/reporting/phone`, his phone's app only); and the voice server's routes under `/voice` (`voiceAddressOf`).
 */
export function publicPortRoutes(
  voice = voiceAddressOf({ own: isOwnLife(), set: settings().voice?.url }),
  onPhonePaired: () => void = () => {
    if (!hostPlatform.windows) {
      syncEmbedderModel().catch((error: unknown) =>
        log("run.error", { ...errorOf(error), step: "http.embedder-on-pair" })
      );
    }
  }
) {
  const { origin, resource } = connector();
  const life = createIssuer(origin, resource, { onPhonePaired });
  const verify = ownerTokens({
    isPaired: isPairedClient,
    issuer: life.issuer,
    jwks: life.jwks,
    ownerSub: life.owner,
    resource,
  });
  const routes = new Hono<Admitted>();
  if (voice) {
    routes.all("/voice/*", forwardToVoice(voice));
  }
  // Ask Life's files keep their own cap, so they come before Life's own.
  routes
    .route("/", artifactRoutes())
    .route("/", askFileRoutes())
    .route("/", chatFileRoutes())
    .route("/", webAddressRoutes())
    .route("/", signInRoutes())
    .route("/", unlockRoutes())
    .route("/", vaultRoutes())
    .route("/", vaultConnectRoute())
    .route("/", phoneReportingRoute())
    .route("/", liveActivityRoutes())
    .route("/", hostUpdateRoutes())
    .use(bodyLimit({ maxSize: BODY }))
    .route("/", life.app)
    .route("/", createMcp(life.issuer))
    .route("/", brand);
  const app = new Hono().use(async (_c, next) =>
    isOn("connector")
      ? await next()
      : new Response(off("connector"), { status: 503 })
  );
  return admittedPort(routes, verify, app).notFound(notFound);
}
