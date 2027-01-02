import { join } from "node:path";

import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";

import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { isOn, off } from "../../core/outputs";
import { LIFE_CODE_DIR, LIFE_STATE_DIR } from "../../core/paths";
import { APP_MACHINE_DIR, isOwnLife } from "../../core/platform";
import { settings } from "../../core/settings";
import { thrownErrorOf } from "../../core/thrown-error";
import { MAX_POLL_WAIT_MS } from "../../events/events";
import { settleInterruptedPurchases } from "../../memory/owner-requests/owner-request-after-answer";
import { VOICE_URL } from "../../voice-server/voice-server-call";
import {
  connector,
  HEADERS,
  LOCAL_PORT,
  PUBLIC_PORT,
  text,
  WEB_PORT,
} from "../connector/connector-http";
import { keyRefusal, localKey } from "../connector/local-key";
import { startMacLinkOnceKeyed } from "../connector/mac-link";
import type { IssuerState } from "../connector/oauth";
import { createIssuer, createIssuerState } from "../connector/oauth";
import { isPairedToken } from "../connector/oauth-store";
import { noteGatewayStart } from "../health/gateway-start";
import {
  writeConnectorOriginPolicy,
  writeUpdateChecksPolicy,
} from "../health/update-checks-policy";
import { hostPlatform } from "../platform/host-platform";
import { watchBrokenSetup } from "../status/look-for-broken-setup";
import { createOverview } from "../status/read-overview";
import { syncEmbedderModel } from "../watcher/watch-jobs";
import { adminRoutes } from "./admin-routes";
import { artifactRoutes } from "./artifact-routes";
import { askFileRoutes } from "./ask-files-routes";
import { readAssistantPowers } from "./assistant-powers";
import type { Admitted } from "./auth";
import { admittedPort, ownerTokens } from "./auth";
import { backupRoutes } from "./backup-routes";
import { browserTurnRoutes } from "./browser-turn-routes";
import { chatFileRoutes } from "./chat-files-routes";
import { codeSaveRoutes } from "./code-save-routes";
import { computerScreenRoutes } from "./computer-screen-routes";
import { computerSignInRoutes } from "./computer-sign-in-routes";
import { watchHolds } from "./gateway-holds";
import { googleAccountsRoutes } from "./google-accounts-routes";
import { hostUpdateRoutes, watchServingConnector } from "./host-update-routes";
import { liveActivityRoutes } from "./live-activity-routes";
import { liveVoiceRoutes } from "./live-voice-routes";
import { macOverviewRoutes } from "./mac-overview-routes";
import { serveMacPairing } from "./mac-pairing-socket";
import { createMcp } from "./mcp";
import {
  ANY_BODY,
  connectorOriginSafe,
  createPromotableGateway,
  minimalGatewayRoutes,
} from "./minimal-gateway";
import { newPhoneRoutes } from "./new-phone-routes";
import { notificationSoundRoutes } from "./notification-sound-routes";
import { phoneReportingRoute } from "./phone-reporting-route";
import { pluginActionRoutes } from "./plugin-action-route";
import { pluginChatRoutes } from "./plugin-chat-route";
import { notificationsTestRoute } from "./prove-notifications-route";
import { purchaseRoutes } from "./purchase-routes";
import { runtimeApprovalRoutes } from "./runtime-approval-routes";
import { satelliteRoutes } from "./satellite-routes";
import { secondMacRoutes } from "./second-mac-routes";
import { signInRoutes } from "./sign-in-routes";
import { BODY, createStatusReads } from "./status-reads";
import { storageRoutes } from "./storage-routes";
import { warmChatFold } from "./tools/messaging-tools";
import { unlockRoutes } from "./unlock-routes";
import { vaultConnectRoute } from "./vault-connect-route";
import { vaultRoutes } from "./vault-routes";
import { forwardToVoice, voiceProxyToken } from "./voice-forward";
import {
  startWebAddress,
  webAddressRoutes,
  webAddressStatus,
} from "./web-address";

// The gateway's one HTTP server, on loopback; a tunnel forwards the `connector` setting's origin to it, and the phone
// link its streams.

/** First and longest wait before trying a taken `LOCAL_PORT` again. */
const LOCAL_RETRY_START_MS = 500;
/** The public port's idle limit: past a held poll's longest wait. */
const PUBLIC_IDLE_S = MAX_POLL_WAIT_MS / 1000 + 10;
const LOCAL_RETRY_MAX_MS = 10_000;

export interface ServeOptions {
  /** Optional async startup admission step run while the minimal gateway is already live. */
  beforePromote?: () => Promise<void>;
  buildFullRoutes?: () => Hono;
  localPort?: number;
  pairingDirectory?: string;
  minimalOptions?: Parameters<typeof minimalGatewayRoutes>[0];
  /** Invoked once when full connector routes become live (either immediately or after diagnostic retry). */
  onPromoted?: () => void;
  publicPort?: number;
  /** Periodic promotion retry interval while parked in diagnostic mode (0 disables automatic timer; default 5000ms when background is true). */
  retryPromotionMs?: number;
  startBackground?: boolean;
  stateDir?: string;
}

export interface ServedGateway {
  local: ReturnType<typeof listenWithRetry>;
  promoted: Promise<boolean>;
  publicPort?: number;
  /** Re-attempts `beforePromote` and atomic promotion if still in diagnostic minimal mode; resolves true once promoted. */
  retryPromotion: () => Promise<boolean>;
  stop: () => void;
}

/**
 * Serves on loopback, bodies up to 256 KiB but an export from Life's window (`createStatusReads` holds `LOCAL_PORT`'s,
 * whose listener takes any size): the app's status reads on `LOCAL_PORT`, by its local key, always; and
 * unless the connector is off, on `PUBLIC_PORT` (where a tunnel forwards its origin, and the Mac link its streams)
 * boots immediately into the continuous authenticated minimal gateway (`/host-update` + OAuth), then promotes
 * atomically in-place to full connector routes (`publicPortRoutes()`) with zero port drop. If startup admission or
 * strict settings loading fails, stays alive in diagnostic minimal mode so the paired phone remains connected.
 */
export function serve(options: ServeOptions = {}): ServedGateway | undefined {
  const stateDir = options.stateDir ?? LIFE_STATE_DIR;
  const localPort = options.localPort ?? LOCAL_PORT;
  const publicPort = options.publicPort ?? PUBLIC_PORT;
  const background = options.startBackground ?? true;
  const issuerState =
    options.minimalOptions?.issuerState ?? createIssuerState();
  const readOverview = createOverview(webAddressStatus);
  const buildFull =
    options.buildFullRoutes ??
    (() =>
      publicPortRoutes(
        undefined,
        undefined,
        issuerState,
        undefined,
        readOverview
      ));

  // The app's port taken (a transient restart clash or another install's gateway) only leaves the app without its
  // status until a retry binds it; the public port never waits on it.
  const reads = createStatusReads(keyRefusal(), {
    port: localPort,
    readOverview,
  }).notFound(notFound);
  const local = listenWithRetry(
    localPort,
    reads,
    // Disable Bun's 10 s default idle timeout: `/network/sign-in` holds display-and-wait polls (25 s) and first-time Synapse setup.
    { idleTimeout: 0, maxRequestBodySize: Number.MAX_SAFE_INTEGER }
  );
  const safeOrigin =
    options.minimalOptions?.origin ?? connectorOriginSafe(stateDir, publicPort);
  if (safeOrigin === undefined) {
    process.stdout.write("Connector is off: /mcp is off\n");
    return {
      local,
      promoted: Promise.resolve(false),
      retryPromotion: () => Promise.resolve(false),
      stop: () => local.stop(),
    };
  }

  // Bind the public port immediately with the authenticated minimal gateway so paired phones remain reachable
  // throughout preflight, migration, verification, and diagnostic failure recovery without dropping the port.
  let gw: ReturnType<typeof createPromotableGateway>;
  try {
    gw = createPromotableGateway(
      minimalGatewayRoutes({
        ...options.minimalOptions,
        issuerState,
        origin: safeOrigin,
        port: publicPort,
        stateDir,
      }),
      publicPort,
      PUBLIC_IDLE_S
    );
  } catch (error) {
    local.stop();
    throw error;
  }

  let web: ReturnType<typeof Bun.serve> | undefined;
  let watcher: ReturnType<typeof watchServingConnector> | undefined;
  let stopPairing: (() => void) | undefined;
  let stopHolds: (() => void) | undefined;
  const pairingDirectory =
    options.pairingDirectory ??
    (background && hostPlatform.supportsLocalMacPairing && isOwnLife()
      ? join(APP_MACHINE_DIR, "pairing")
      : undefined);
  if (pairingDirectory !== undefined) {
    try {
      stopPairing = serveMacPairing(
        pairingDirectory,
        async () =>
          await reads.request(
            `http://127.0.0.1:${localPort}/mac-app/pair-link`,
            {
              headers: { authorization: `Bearer ${localKey()}` },
              method: "POST",
            }
          )
      );
    } catch {
      // A missing private socket leaves paste available and must never hold gateway startup.
    }
  }
  if (background) {
    stopHolds = watchHolds();
    watcher = watchServingConnector(gw.port ?? publicPort);
    startMacLinkOnceKeyed();
    // The web address's TLS end forwards to the same promotable dispatcher, so promotion needs no TLS restart.
    startWebAddress((tls) => {
      void web?.stop();
      web = listenFetch(WEB_PORT, gw.fetch, ANY_BODY, PUBLIC_IDLE_S, tls);
    });
  }

  const mirrorTrustedPolicy = () => {
    try {
      const current = settings();
      writeUpdateChecksPolicy(current.updateChecks !== false, stateDir);
      const isOff = Boolean(off("connector"));
      writeConnectorOriginPolicy(
        isOff
          ? { off: true }
          : { off: false, origin: current.connector?.origin },
        stateDir
      );
    } catch {
      // Never block promotion on best-effort mirror refresh.
    }
  };

  let isPromoted = false;
  let stopped = false;
  let retryTimer: ReturnType<typeof setInterval> | undefined;
  let promotionInFlight: Promise<boolean> | undefined;

  const stopRetryTimer = () => {
    if (retryTimer !== undefined) {
      clearInterval(retryTimer);
      retryTimer = undefined;
    }
  };

  const promoteNow = (): boolean => {
    if (isPromoted) {
      return true;
    }
    if (stopped) {
      return false;
    }
    try {
      const routes = buildFull();
      gw.promote(routes);
      isPromoted = true;
      noteGatewayStart(false);
      stopRetryTimer();
      if (background) {
        void settleInterruptedPurchases().catch(() =>
          log("run.error", { step: "purchase-recovery" })
        );
        mirrorTrustedPolicy();
        // Off the start's own turn: the fold's whole read (~2 s) never holds the ports before they answer once.
        setTimeout(() => {
          void warmChatFold();
        }, 0);
        watchBrokenSetup();
      }
      options.onPromoted?.();
      return true;
    } catch (error) {
      // Stay running in minimal diagnostic mode so the paired phone still sees /host-update status & recovery.
      log("run.error", { ...errorOf(error), step: "gateway.promote" });
      noteGatewayStart(true);
      return false;
    }
  };

  const attemptPromotion = (): Promise<boolean> => {
    if (isPromoted) {
      return Promise.resolve(true);
    }
    if (stopped) {
      return Promise.resolve(false);
    }
    if (promotionInFlight !== undefined) {
      return promotionInFlight;
    }
    const run = options.beforePromote
      ? options.beforePromote().then(
          () => promoteNow(),
          (error: unknown) => {
            log("run.error", { ...errorOf(error), step: "gateway.admission" });
            noteGatewayStart(true);
            return false;
          }
        )
      : Promise.resolve(promoteNow());
    promotionInFlight = run.finally(() => {
      promotionInFlight = undefined;
    });
    return promotionInFlight;
  };

  const retryMs = options.retryPromotionMs ?? (background ? 5000 : 0);
  const promoted = attemptPromotion().then((ok) => {
    if (!ok && !stopped && retryMs > 0) {
      retryTimer = setInterval(() => {
        void attemptPromotion();
      }, retryMs);
      retryTimer.unref();
    }
    return ok;
  });

  return {
    local,
    promoted,
    publicPort: gw.port,
    retryPromotion: attemptPromotion,
    stop() {
      stopped = true;
      stopRetryTimer();
      stopPairing?.();
      stopHolds?.();
      if (watcher) {
        clearInterval(watcher);
      }
      void web?.stop(true);
      gw.stop();
      local.stop();
    },
  };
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
      const { message } = thrownErrorOf(error);
      if (message !== lastError) {
        lastError = message;
        process.stderr.write(`Life: 127.0.0.1:${port} is off: ${message}\n`);
      }
      timer = setTimeout(attempt, delayMs);
      timer.unref();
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
      void server?.stop(true);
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
  return listenFetch(port, app.fetch, maxRequestBodySize, idleTimeout, tls);
}

/** One listener on loopback backed by a dynamic fetch dispatcher (used by both `listen` and TLS web-address forwarding). */
function listenFetch(
  port: number,
  fetch: (
    request: Request,
    server: Bun.Server<undefined>
  ) => Response | Promise<Response>,
  maxRequestBodySize?: number,
  idleTimeout?: number,
  tls?: { cert: string; key: string }
) {
  const server = Bun.serve({
    // No stack traces or source in an error page: much of this answers before a token.
    development: false,
    fetch,
    hostname: "127.0.0.1",
    ...(idleTimeout === undefined ? {} : { idleTimeout }),
    ...(maxRequestBodySize !== undefined && maxRequestBodySize > 0
      ? { maxRequestBodySize }
      : {}),
    port,
    ...(tls ? { tls } : {}),
  });
  process.stdout.write(`Life: listening on 127.0.0.1:${server.port}\n`);
  return server;
}

/**
 * Life's brand, nothing of his, open to all at its paths in the repo (so the guide's links work): his agent styles what
 * it makes for him with it.
 */
export const BRAND = [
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
 * fronts his voice). Report a missing address as unavailable because phones take a 404 on voice setup to mean an older computer.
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
 * files (`/files`, his token, any size); a chat message's files (`/chat-files`, his token); the phone's web address proof (`/web-address/proof`, his token); his card's sign-in form (`/sign-in`, `/sign-in/code`, owner apps only) and browser turns (`/browser-turn`, owner apps only); his phone's onboarding steps (`/reporting/phone`, his phone's app only); the AI and Google sign-ins he finishes in an owner app (`/computer-sign-in`); and the voice server's routes under `/voice` (`voiceAddressOf`).
 */
export function publicPortRoutes(
  voice = voiceAddressOf({ own: isOwnLife(), set: settings().voice?.url }),
  onPhonePaired: () => void = () => {
    if (hostPlatform.runsEmbedder) {
      syncEmbedderModel().catch((error: unknown) =>
        log("run.error", { ...errorOf(error), step: "http.embedder-on-pair" })
      );
    }
  },
  issuerState?: IssuerState,
  credential = voiceProxyToken,
  readOverview = createOverview(webAddressStatus)
) {
  const { origin, resource } = connector();
  const life = createIssuer(origin, resource, {
    onPhonePaired,
    readPowers: readAssistantPowers,
    state: issuerState,
  });
  const verify = ownerTokens({
    isPaired: isPairedToken,
    issuer: life.issuer,
    jwks: life.jwks,
    ownerSub: life.owner,
    resource,
  });
  const routes = new Hono<Admitted>();
  if (voice !== undefined && voice !== "") {
    routes.all("/voice/*", forwardToVoice(voice, credential));
  } else {
    routes.all("/voice/*", () => text("Voice unavailable", 503));
  }
  // Ask Life's files have no cap and the others here their own, so they come before Life's.
  routes
    .route("/", artifactRoutes())
    .route("/", askFileRoutes())
    .route("/", chatFileRoutes())
    .route("/", webAddressRoutes())
    .route("/", browserTurnRoutes())
    .route("/", signInRoutes())
    .route("/", adminRoutes())
    .route("/", purchaseRoutes())
    .route("/", storageRoutes())
    .route("/", computerScreenRoutes())
    .route("/", liveVoiceRoutes())
    .route("/", unlockRoutes())
    .route("/", newPhoneRoutes())
    .route("/", vaultRoutes())
    .route("/", vaultConnectRoute())
    .route("/", phoneReportingRoute())
    .route("/", liveActivityRoutes())
    .route("/", macOverviewRoutes({ readOverview }))
    .route("/", hostUpdateRoutes())
    .route("/", runtimeApprovalRoutes())
    .route("/", notificationsTestRoute())
    .route("/", notificationSoundRoutes())
    .route("/", codeSaveRoutes())
    .route("/", backupRoutes())
    .route("/", computerSignInRoutes())
    .route("/", googleAccountsRoutes())
    .route("/", secondMacRoutes())
    .route("/", pluginChatRoutes())
    .use(bodyLimit({ maxSize: BODY }))
    .route("/", pluginActionRoutes())
    .route("/", satelliteRoutes())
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
