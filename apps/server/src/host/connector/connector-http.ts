// How Life's server answers (`mcp.ts`), the one place for it: never cached, never framed,
// no referrer to other sites, fonts served from Life itself. Same-origin, not no-referrer: under no-referrer a browser posts a form with `Origin: null`.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { Server } from "bun";

import { isOn, off } from "../../core/outputs";
import { LIFE_CODE_DIR } from "../../core/paths";
import { isOwnLife, USER_PORT_OFFSET } from "../../core/platform";
import { settings } from "../../core/settings";
import { hostPlatformFor } from "../platform/host-platform";

/** What the pairing link carries for the Mac link. */
export interface MacLinkAddress {
  /** The Mac's endpoint id: the public half of its key. */
  mac: string;
  relay: string;
}

/** Life's brand tokens (assets/brand/tokens.css), with any remote `@import` stripped so pages load nothing from outside. */
export const TOKENS = readFileSync(
  join(LIFE_CODE_DIR, "assets", "brand", "tokens.css"),
  "utf8"
).replace(/^@import .*$/mu, "");

export const HEADERS = {
  "cache-control": "no-store",
  "content-security-policy":
    "default-src 'self'; style-src 'self'; font-src 'self'; frame-ancestors 'none'",
  "referrer-policy": "same-origin",
  "x-content-type-options": "nosniff",
};

/** Body cap for `POST /plugin-chat/send` on both HTTP hops: 40 MB of files plus multipart overhead. */
export const PLUGIN_CHAT_SEND_BODY = 42 * 1024 * 1024;

const isBunServer = (env: unknown): env is Pick<Server<unknown>, "timeout"> =>
  typeof env === "object" && env !== null && "timeout" in env;

/** Turns off Bun's idle limit for this request alone, one that streams for as long as it lasts (none on a test's own request). */
export function liftIdleLimit(c: { env: unknown; req: { raw: Request } }) {
  if (isBunServer(c.env)) {
    c.env.timeout(c.req.raw, 0);
  }
}

export const text = (
  body: string,
  status: number,
  headers: Record<string, string> = {}
) => new Response(body, { headers: { ...HEADERS, ...headers }, status });

/**
 * Streams NDJSON lines produced by `run`, aborting `signal` when the client disconnects or cancels the stream.
 * Writes after disconnect are ignored without throwing; errors thrown by `run` become `{"error":…}` via `onError`.
 */
export function ndjsonStreamResponse(
  run: (send: (line: unknown) => void, signal: AbortSignal) => Promise<void>,
  options: {
    headers?: Record<string, string>;
    onError?: (error: unknown) => string | undefined;
    signal?: AbortSignal;
    timeoutMs?: number;
  } = {}
): Response {
  const {
    headers = HEADERS,
    onError,
    signal: requestSignal,
    timeoutMs,
  } = options;
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (requestSignal?.aborted === true) {
    controller.abort();
  } else {
    requestSignal?.addEventListener("abort", abort, { once: true });
  }
  const runSignal =
    timeoutMs === undefined
      ? controller.signal
      : AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs)]);
  const stream = new ReadableStream<Uint8Array>({
    cancel() {
      controller.abort();
    },
    start(streamController) {
      const encoder = new TextEncoder();
      const send = (value: unknown) => {
        if (controller.signal.aborted) {
          return;
        }
        try {
          streamController.enqueue(
            encoder.encode(`${JSON.stringify(value)}\n`)
          );
        } catch {
          controller.abort();
        }
      };
      const execute = async () => {
        try {
          await run(send, runSignal);
        } catch (error: unknown) {
          const message = onError?.(error);
          if (message !== undefined) {
            send({ error: message });
          }
        } finally {
          requestSignal?.removeEventListener("abort", abort);
          try {
            streamController.close();
          } catch {
            // Stream already closed or cancelled by caller.
          }
        }
      };
      void execute();
    },
  });
  return new Response(stream, {
    headers: { ...headers, "content-type": "application/x-ndjson" },
  });
}

const DIGITS = /^\d+$/;
/** Life's own public port: the one a tunnel forwards to (offset per macOS user above UID 501). */
export const OWN_PORT = 46_200 + USER_PORT_OFFSET;
/** `LIFE_PORT` as a port with room for the four after it; unset, Life's own. A second Life only: never with his own data. */
export function portOf(set = process.env.LIFE_PORT, isOwn = isOwnLife()) {
  if (set === undefined) {
    return OWN_PORT;
  }
  const port = Number(set);
  if (!(DIGITS.test(set) && port >= 1024 && port <= 65_531)) {
    throw new Error(`LIFE_PORT ${set} is not a port from 1024 to 65531`);
  }
  if (isOwn && port !== OWN_PORT) {
    throw new Error("LIFE_PORT is for a second Life, never his own data");
  }
  return port;
}
/**
 * Life's server on loopback: the port a tunnel forwards the connector's origin to (/mcp). `LIFE_PORT` moves it and the
 * four after it, for a second Life on this Mac (a demo, `scripts/e2e/demo.ts`).
 */
export const PUBLIC_PORT = portOf();
/** The connector's origin when no tunnel set one: this Mac's loopback. */
const LOOPBACK_ORIGIN = `http://127.0.0.1:${PUBLIC_PORT}`;
const LOOPBACK_HOSTS = new Set([
  "0.0.0.0",
  "127.0.0.1",
  "::",
  "::1",
  "[::]",
  "[::1]",
  "localhost",
]);
const TRAILING_DOTS = /\.+$/;
const IPV4_LOOPBACK = /^127(?:\.\d{1,3}){3}$/;
const IPV6_MAPPED_LOOPBACK = /^\[?::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]?$/;
const IPV6_MAPPED_UNSPECIFIED = /^\[?::ffff:0:0\]?$/;

/** Whether `origin` points only to this machine's loopback/unspecified address (unreachable from a phone without a Mac link). */
export function isLoopbackOrigin(origin: string): boolean {
  try {
    const host = new URL(origin).hostname
      .toLowerCase()
      .replace(TRAILING_DOTS, "");
    return (
      LOOPBACK_HOSTS.has(host) ||
      host.endsWith(".localhost") ||
      IPV4_LOOPBACK.test(host) ||
      IPV6_MAPPED_LOOPBACK.test(host) ||
      IPV6_MAPPED_UNSPECIFIED.test(host)
    );
  } catch {
    return true;
  }
}

/**
 * Where an assistant (Claude, ChatGPT, any MCP client) adds Life: the connector's `/mcp` on the address a tunnel or the
 * web address gave it. None while the connector is off or only this Mac reaches it (its loopback origin).
 */
export function connectorAddressOf(origin: string | undefined): {
  connectorAddress?: string;
} {
  return origin !== undefined && origin !== "" && !isLoopbackOrigin(origin)
    ? { connectorAddress: `${origin}/mcp` }
    : {};
}

/**
 * Why `origin` cannot be advertised in a phone pairing QR on this host, or null when ready.
 * Without a native link, the phone reaches Life directly over HTTPS and cannot reach loopback.
 */
export function phonePairProblemOf(
  origin: string | undefined,
  { hasMacLink, windows }: { hasMacLink: boolean; windows: boolean }
): string | null {
  if (origin === undefined || origin === "") {
    return "Life's connector is off. Turn it on before pairing your phone.";
  }
  if (!hostPlatformFor(windows).phoneNeedsReachableAddress) {
    return null;
  }
  const url = URL.parse(origin);
  if (
    !url ||
    url.username ||
    url.password ||
    (!hasMacLink && /[?#]/.test(origin))
  ) {
    return "Your PC's connector origin is not a valid https:// URL.";
  }
  if (isLoopbackOrigin(origin)) {
    if (hasMacLink && (url.protocol === "http:" || url.protocol === "https:")) {
      return null;
    }
    return "Your PC needs a reachable HTTPS address (such as a tunnel in settings.connector.origin) before your phone can scan a pairing code.";
  }
  if (url.protocol !== "https:") {
    return "Your PC's connector origin must use https:// before your phone can pair.";
  }
  return null;
}

/** The connector's origin, worked out at read: the one a tunnel set, else this Mac's loopback, never written; none when off. */
export function connectorOrigin() {
  const set = settings().connector;
  return isOn("connector") ? (set?.origin ?? LOOPBACK_ORIGIN) : undefined;
}
/**
 * The connector: its origin (`connectorOrigin`), whether a tunnel serves it (`hasTunnel`: without one, only this Mac and
 * the Mac link reach it), and its issuer's resource and metadata. Off, it throws: only code behind it (server.ts checks
 * it is on) asks.
 */
export function connector() {
  const origin = connectorOrigin();
  if (origin === undefined || origin === "") {
    throw new Error(off("connector"));
  }
  return {
    hasTunnel: origin !== LOOPBACK_ORIGIN,
    /** The resource's OAuth metadata. */
    metadata: `${origin}/.well-known/oauth-protected-resource/mcp`,
    origin,
    resource: `${origin}/mcp`,
  };
}
/** The Mac app's local routes (`/status/integrations` and `/network/sign-in`), by its local key: no tunnel ever points here. */
export const LOCAL_PORT = PUBLIC_PORT + 1;
/** The agent service's agent tool server (`agent-service/registered-agent-tools/agent-tool-server.ts`): its registered agents' MCP, on loopback only, each call under its live turn's revocable grant (`trn_…`, `session-tool-credentials.ts`). */
export const AGENT_TOOL_PORT = PUBLIC_PORT + 2;
/** The web address's TLS end (`web-address.ts`): the public port's routes behind its certificate, for the web relay's streams. */
export const WEB_PORT = PUBLIC_PORT + 3;
/** The embedded T3 server (`agent-service/runtimes/t3/t3-server.ts`): Life's private T3 backend, on loopback only, behind its launch's secrets. */
export const EMBEDDED_T3_PORT = PUBLIC_PORT + 4;
/** The agent tool server's one other path: the connector hands it his words to the main session (Ask Life), by the local key. */
export const MAIN_SESSION_PATH = "/main-session";
/** The agent tool server's path of his provider setup on the embedded T3 (`provider-setup-call.ts`), by the local key. */
export const PLUGIN_CHAT_PATH = "/plugin-chat";
export const PROVIDER_SETUP_PATH = "/t3-providers";
/** The agent tool server's loopback check verifying live turn provenance before automatic sign-in types a password, by the local key. */
export const AUTO_SIGN_IN_CHECK_PATH = "/auto-sign-in/check";
/** The agent tool server's path where the gateway leaves what a voice answered without asking Life (`LiveVoiceExchange`), by the local key. */
export const LIVE_VOICE_EXCHANGE_PATH = "/live-voice-exchange";
export const RUNTIME_APPROVAL_CONTINUE_PATH = "/runtime-approval/continue";
/** The path on the agent tool server where his own T3 app's pairing credential is issued, by the local key. */
export const T3_OWNER_PAIRING_PATH = "/t3-pair";
/** Embedded T3 host-turn-admission loopback endpoints, guarded by the per-launch shared bearer secret. */
export const T3_CLAIM_AND_ARM_PATH = "/t3/claim-and-arm";
export const T3_RELEASE_CLAIM_PATH = "/t3/release-claim";
