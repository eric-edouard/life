import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";

import { realTime } from "../../core/clock";
import { hostUpdateDirOf } from "../../core/host-update-dir";
import { LIFE_STATE_DIR } from "../../core/paths";
import { PUBLIC_PORT, text } from "../connector/connector-http";
import type { IssuerState } from "../connector/oauth";
import { createIssuer } from "../connector/oauth";
import { isPairedClient, isPairedToken } from "../connector/oauth-store";
import {
  isUpdateChecksAllowed,
  readConnectorOriginPolicy,
} from "../health/update-checks-policy";
import { readAssistantPowers } from "./assistant-powers";
import type { Admitted } from "./auth";
import { admittedPort, ownerTokens } from "./auth";
import { hostUpdateRoutes } from "./host-update-routes";

// Continuous authenticated minimal gateway: boots before preflight/migration, stays reachable throughout
// Preflight -> Migrating -> Verifying (and in diagnostic mode on failure), and promotes atomically in-place
// to full connector routes with zero port drop. Never depends on strict `settings()` or `memory/` readers.

const BODY = 256 * 1024;

/** The public and web listeners' body cap, over Bun's 128 MiB: none, as each route caps its own (`/files` has none). */
export const ANY_BODY = Number.MAX_SAFE_INTEGER;

const JsonObject = z.record(z.string(), z.unknown());

const mirroredOriginOf = (
  stateDir: string,
  fallback: string
): string | undefined => {
  const mirror = readConnectorOriginPolicy(stateDir);
  if (mirror?.off === true) {
    return undefined;
  }
  return mirror?.origin ?? fallback;
};

/**
 * Reads connector origin from raw `settings.json` without strict Zod parsing so minimal gateway
 * can authenticate the paired phone even if `settings.json` needs migration or failed parsing.
 * When `settings.json` is corrupt or absent, preserves the independent `connector-origin.json` mirror so
 * already-paired external-origin phone tokens keep authenticating in diagnostic mode.
 * Returns `undefined` when the owner explicitly turned the connector off.
 */
export function connectorOriginSafe(
  stateDir = LIFE_STATE_DIR,
  port = PUBLIC_PORT
): string | undefined {
  const fallback = `http://127.0.0.1:${port}`;
  const file = join(stateDir, "settings.json");
  if (!existsSync(file)) {
    return mirroredOriginOf(stateDir, fallback);
  }
  try {
    const parsed = JsonObject.safeParse(JSON.parse(readFileSync(file, "utf8")));
    if (!parsed.success) {
      return mirroredOriginOf(stateDir, fallback);
    }
    const conn = parsed.data.connector;
    if (conn === false) {
      return undefined;
    }
    const connObj = JsonObject.safeParse(conn);
    if (connObj.success) {
      if (connObj.data.off === true) {
        return undefined;
      }
      if (
        typeof connObj.data.origin === "string" &&
        URL.canParse(connObj.data.origin)
      ) {
        return connObj.data.origin.replace(/\/+$/u, "");
      }
    }
    return fallback;
  } catch {
    return mirroredOriginOf(stateDir, fallback);
  }
}

/**
 * Builds the minimal authenticated Hono app serving only OAuth refresh/discovery and `/host-update`
 * (fail-closed on `updateChecks`) for the paired native phone. Zero new public routes.
 */
export function minimalGatewayRoutes(
  options: {
    hostUpdateDir?: string;
    isPaired?: (clientId: string) => boolean;
    issuerState?: IssuerState;
    origin?: string;
    port?: number;
    stateDir?: string;
  } = {}
): Hono {
  const stateDir = options.stateDir ?? LIFE_STATE_DIR;
  const origin =
    options.origin ??
    connectorOriginSafe(stateDir, options.port ?? PUBLIC_PORT);
  if (origin === undefined) {
    return new Hono().all("*", () => text("connector is off", 503));
  }
  const resource = `${origin}/mcp`;
  const life = createIssuer(origin, resource, {
    readPowers: readAssistantPowers,
    state: options.issuerState,
  });
  const verify = ownerTokens({
    isPaired: options.isPaired ?? isPairedToken,
    issuer: life.issuer,
    jwks: life.jwks,
    ownerSub: life.owner,
    resource,
  });

  const routes = new Hono<Admitted>()
    .route(
      "/",
      hostUpdateRoutes({
        dir: options.hostUpdateDir ?? hostUpdateDirOf(stateDir),
        enabled: () => isUpdateChecksAllowed(stateDir),
        now: realTime,
        paired: options.isPaired ?? isPairedClient,
        android: () => undefined,
        pilot: () => undefined,
      })
    )
    .use(bodyLimit({ maxSize: BODY }))
    .route("/", life.app);

  return admittedPort(routes, verify).notFound(() => text("not found", 404));
}

/**
 * Starts one loopback listener initially serving `initial` (minimal gateway), and lets the caller
 * atomically swap to `full` once startup admission and verification complete — zero port drop.
 */
export function createPromotableGateway(
  initial: Hono,
  port = PUBLIC_PORT,
  idleTimeout = 120
) {
  let active = initial;
  const dispatch = (request: Request, server?: Bun.Server<undefined>) =>
    active.fetch(request, server);
  const server = Bun.serve({
    development: false,
    fetch: (request, srv) => dispatch(request, srv),
    hostname: "127.0.0.1",
    idleTimeout,
    maxRequestBodySize: ANY_BODY,
    port,
  });
  return {
    fetch: dispatch,
    port: server.port,
    promote(full: Hono) {
      active = full;
    },
    stop() {
      void server.stop(true);
    },
  };
}
