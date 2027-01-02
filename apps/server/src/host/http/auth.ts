import type { AuthInfo } from "@modelcontextprotocol/server";
import type { MiddlewareHandler } from "hono";
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import type { JWTPayload, JWTVerifyGetKey } from "jose";
import { jwtVerify } from "jose";

import { log } from "../../core/log";
import { thrownErrorOf } from "../../core/thrown-error";
import { connector, text } from "../connector/connector-http";
import { isOverMacLink } from "../connector/mac-link";
import { hasSingleKind, SCOPE } from "../connector/oauth-store";

// The owner's sign-in, for the connector (/mcp, a Bearer token): Life's own issuer
// (`../connector/oauth.ts`) issues the tokens for Life's resource; this checks them.

export const SCOPES = [SCOPE, "offline_access"];

const refused = (refusal: "forbidden" | "invalid", why: string) => ({
  refusal,
  why,
});
export type Refused = ReturnType<typeof refused>;

/**
 * Whose a token is: the owner's OAuth client and scopes when the issuer signed it for Life (`life:read`) to the owner,
 * else a `refusal` and `why`: `forbidden` when it is valid but someone else's or another scope, `invalid` otherwise,
 * an app he revoked included (`isPaired` false: its client is gone, `revokePairedApp`). The one check behind /mcp.
 */
export function ownerTokens({
  isPaired,
  issuer,
  jwks,
  now = Date.now,
  ownerSub,
  resource,
}: {
  isPaired: (clientId: string, claims: JWTPayload) => boolean;
  issuer: string;
  jwks: JWTVerifyGetKey;
  now?: () => number;
  ownerSub: string;
  resource: string;
}) {
  return async (token: string) => {
    try {
      const { payload } = await jwtVerify(token, jwks, {
        algorithms: ["EdDSA"],
        audience: resource,
        currentDate: new Date(now()),
        issuer,
      });
      const scopes = (
        typeof payload.scope === "string" ? payload.scope : ""
      ).split(" ");
      if (payload.sub !== ownerSub || !scopes.includes(SCOPE)) {
        const why = payload.sub === ownerSub ? `no ${SCOPE}` : "not the owner";
        return refused("forbidden", why);
      }
      if (!isPaired(String(payload.client_id), payload)) {
        return refused("invalid", "this app was revoked");
      }
      if (hasConflictingClaims(payload)) {
        return refused("forbidden", "conflicting token claims");
      }
      const extra = extraOf(payload);
      return {
        clientId: String(payload.client_id),
        // When the token ends (s): a push stream (`events/stream`) ends with it, so an unpaired app hears nothing more.
        ...(typeof payload.exp === "number" ? { expiresAt: payload.exp } : {}),
        scopes,
        ...(Object.keys(extra).length > 0 ? { extra } : {}),
      };
    } catch (error) {
      return refused("invalid", thrownErrorOf(error).message);
    }
  };
}
export type Verify = ReturnType<typeof ownerTokens>;

function hasConflictingClaims(payload: JWTPayload): boolean {
  return !hasSingleKind(
    payload.satellite,
    payload.phone,
    payload.agent,
    payload.macApp
  );
}

export type AppKind = "phone" | "macApp" | "other";

/** One authenticated audience for discovery and execution. Only the connector accepts owner device claims. */
export function appKindOfAuth(auth?: AuthInfo): AppKind {
  const extra = auth?.extra;
  const agent =
    typeof extra?.agent === "string" && extra.agent !== ""
      ? extra.agent
      : undefined;
  if (
    agent !== undefined ||
    extra?.satellite === true ||
    !hasSingleKind(agent, extra?.phone, extra?.macApp, extra?.satellite)
  ) {
    return "other";
  }
  if (extra?.phone === true) {
    return "phone";
  }
  return extra?.macApp === true ? "macApp" : "other";
}

/** Route middleware requiring a paired phone (or phone/Mac owner app) token, and optionally the Mac link. */
export function requireOwnerRoute(
  tier: "phone" | "phoneOrMac",
  options: {
    appMessage?: string;
    macLink?: boolean;
    macLinkMessage?: string;
  } = {}
): MiddlewareHandler<Admitted> {
  const {
    appMessage = tier === "phone"
      ? "his phone's app only"
      : "his phone or Mac app only",
    macLink = false,
    macLinkMessage = "over the Mac link only",
  } = options;
  return createMiddleware<Admitted>(async (c, next) => {
    const kind = appKindOfAuth(c.get("auth"));
    const allowed = tier === "phone" ? kind === "phone" : kind !== "other";
    if (!allowed) {
      return text(appMessage, 403);
    }
    if (macLink && !isOverMacLink(c.env, c.req.raw)) {
      return text(macLinkMessage, 403);
    }
    return await next();
  });
}

/**
 * A token's claims tools read on `extra`: the agent it was paired as (`bun life pair <agent>`), none for a plain app;
 * his phone (`oauth.ts`'s `phone` claim, a Mac-link-proved pairing), never with an agent; or a paired satellite Mac
 * (`satellite` claim, never with phone or agent).
 */
function extraOf(payload: JWTPayload) {
  const agent =
    typeof payload.agent === "string" && payload.agent !== ""
      ? payload.agent
      : undefined;
  return {
    ...(typeof payload.pairingId === "string"
      ? { pairingId: payload.pairingId }
      : {}),
    ...(payload.macApp === true ? { macApp: true } : {}),
    ...(agent === undefined ? {} : { agent }),
    ...(payload.phone === true && agent === undefined ? { phone: true } : {}),
    ...(payload.satellite === true &&
    payload.phone !== true &&
    agent === undefined
      ? { satellite: true }
      : {}),
  };
}

/** What a route behind `admittedPort` reads: the token's `AuthInfo` (`c.get("auth")`), its own policy decided from it. */
export interface Admitted {
  Variables: {
    auth: AuthInfo;
    macVoiceRead?: "/status/live" | "/turns/latest";
  };
}

/** A refused token's answer on his app's routes: 403 for someone else's, else 401. */
const deniedOf = ({ refusal }: Refused & { token: string }) =>
  refusal === "forbidden" ? text("forbidden", 403) : text("unauthorized", 401);

/**
 * A refused token's answer on `/mcp`: logged when one was given (never its body; none at all is OAuth discovery or a
 * probe), 403 for someone else's, else 401 with the challenge naming the protected-resource metadata.
 */
const tokenDeniedOf = ({
  refusal,
  token,
}: Refused & { token: string }): Response => {
  if (token) {
    log("mcp.call", { error: true, refused: refusal });
  }
  if (refusal === "forbidden") {
    return text("forbidden", 403);
  }
  const challenge = `Bearer resource_metadata="${connector().metadata}", scope="${SCOPES.join(" ")}"`;
  return text("unauthorized", 401, {
    "WWW-Authenticate": token
      ? `${challenge}, error="invalid_token"`
      : challenge,
  });
};

/** Who may call a route of the public port: anyone, any paired token (`/mcp`), his own app's token only, or a paired satellite collector only. */
export type RouteAdmission =
  | "public"
  | "token"
  | "his-app"
  | "phone"
  | "satellite";

/**
 * Every route of the public port by its registered path (a trailing `/*` covers the path and all under it), by who may
 * call it: anyone (OAuth, Life's brand and icons, the artifacts he published), any paired
 * token (`/mcp`), or his own app's token only. `admittedPort` refuses to start with a route no path covers; a path with
 * no route still answers 404.
 */
export const PUBLIC_PORT_ROUTES: Readonly<
  Record<RouteAdmission, readonly string[]>
> = {
  "his-app": [
    "/artifacts/*",
    "/files/*",
    "/chat-files/*",
    "/web-address/proof",
    "/browser-turn",
    "/browser-turn/card",
    "/browser-turn/handoff",
    "/browser-turn/stream",
    "/sign-in",
    "/sign-in/code",
    "/sign-in/code/1password",
    "/sign-in/approve",
    "/sign-in/matches",
    "/sign-in/1password",
    "/sign-in/sessions",
    "/sign-in/sessions/revoke",
    "/admin/run",
    "/purchase",
    "/storage/encryption",
    "/computer-screen",
    "/computer-screen/clipboard",
    "/computer-screen/input",
    "/computer-screen/still",
    "/phone/new-phone-code",
    "/unlock/start",
    "/unlock/finish",
    "/computer-sign-in",
    "/computer-sign-in/start",
    "/computer-sign-in/finish",
    "/computer-sign-in/cancel",
    "/vault/1password",
    "/vault/1password/auto-sign-in",
    "/vault/1password/connect",
    "/vault/1password/disconnect",
    "/reporting/phone",
    "/live-activity-token",
    "/status/overview",
    "/status/overview/activity",
    "/status/overview/words",
    "/overview/screen",
    "/overview/screen/forget",
    "/overview/satellite/collect",
    "/overview/satellite/disconnect",
    "/overview/press",
    "/live-voice/*",
    "/plugin-chat/*",
    "/plugins/propose-action",
    "/host-update",
    "/requests/:id/continue",
    "/notifications-test",
    "/notification-sounds/:id",
    "/code-saves",
    "/vault/items",
    "/vault/items/replace",
    "/backup",
    "/backup/start",
    "/backup/key-saved",
    "/recovery-key",
    "/google-accounts",
    "/google-accounts/remove",
  ],
  phone: ["/voice/*"],
  public: [
    "/.well-known/*",
    "/auth/*",
    "/docs/brand.md",
    "/assets/*",
    "/icon.svg",
    "/icon-512.png",
    "/p/:token",
  ],
  satellite: [
    "/satellite/collect",
    "/satellite/commands",
    "/satellite/commands/:id",
    "/satellite/config",
    "/satellite/heartbeat",
    "/satellite/photos",
    "/satellite/photos/described",
    "/satellite/screen-words",
    "/satellite/unpair",
  ],
  token: ["/mcp"],
};

const WILD = "/*";

/** Whether `row`'s path covers the registered `path`. */
const isCoveredBy = (row: string, path: string): boolean =>
  row.endsWith(WILD)
    ? path === row.slice(0, -WILD.length) || path.startsWith(row.slice(0, -1))
    : path === row;

/** The registered routes of `routes` (middleware's catch-alls aside) that no row of `table` covers. */
const unlistedRoutesOf = (
  routes: Hono<Admitted>,
  table: typeof PUBLIC_PORT_ROUTES
): string[] => [
  ...new Set(
    routes.routes
      .filter(
        (r) =>
          r.path !== "*" &&
          r.path !== WILD &&
          Object.values(table)
            .flat()
            .every((row) => !isCoveredBy(row, r.path))
      )
      .map((r) => `${r.method} ${r.path}`)
  ),
];

/**
 * The public port's one admission layer, in front of every route of `routes`: each row of `table` not public verifies
 * the Bearer token before its routes and puts its `AuthInfo` (with the token) on the context; a refused one is answered
 * 401 or 403 (with the OAuth challenge on `token` rows); `his-app` rows refuse an agent's token too. Throws at start on a
 * route no row covers. `apps/server/src/agent-service/registered-agent-tools/route-admission.test.ts` proves no route answers without it.
 */
export const admittedPort = (
  routes: Hono<Admitted>,
  verify: Verify,
  app: Hono = new Hono(),
  table: typeof PUBLIC_PORT_ROUTES = PUBLIC_PORT_ROUTES
): Hono => {
  const unlisted = unlistedRoutesOf(routes, table);
  if (unlisted.length > 0) {
    throw new Error(`no admission row for ${unlisted.join(", ")}`);
  }
  for (const path of table.token) {
    app.use(path, admitted(verify, tokenDeniedOf, "token"));
  }
  const hisAppOnly = table["his-app"];
  for (const path of hisAppOnly) {
    app.use(path, admitted(verify, deniedOf, "his-app"));
  }
  for (const path of table.phone)
    app.use(path, admitted(verify, deniedOf, "phone"));
  for (const path of table.satellite) {
    app.use(path, admitted(verify, deniedOf, "satellite"));
  }
  return app.route("/", routes);
};

/** The Bearer token verified, its `AuthInfo` on the context; refused, `deny`'s answer. */
const admitted = (
  verify: Verify,
  deny: (refused: Refused & { token: string }) => Response,
  tier: Exclude<RouteAdmission, "public">
): MiddlewareHandler<Admitted> =>
  createMiddleware<Admitted>(async (c, next): Promise<Response | undefined> => {
    const header = c.req.header("authorization") ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    const auth = await verify(token);
    if ("refusal" in auth) {
      return deny({ ...auth, token });
    }
    if (tier === "phone" && auth.extra?.phone !== true) {
      // Hono decodes escapes in req.path. Match Bun's URL including any query,
      // and hand the proxy only the fixed destination that passed admission.
      const url = new URL(c.req.url);
      if (auth.extra?.macApp !== true || c.req.method !== "GET")
        return text("paired phone only", 403);
      if (url.href === `${url.origin}/voice/status/live`)
        c.set("macVoiceRead", "/status/live");
      else if (url.href === `${url.origin}/voice/turns/latest`)
        c.set("macVoiceRead", "/turns/latest");
      else return text("paired phone only", 403);
    }
    const isSatellite = auth.extra?.satellite === true;
    if (tier === "satellite" && !isSatellite) {
      return text("satellite token only", 403);
    }
    if (tier === "token" && isSatellite) {
      return text("satellite token not admitted here", 403);
    }
    if (
      tier === "his-app" &&
      (auth.extra?.agent !== undefined || isSatellite)
    ) {
      return text("his app's token only", 403);
    }
    c.set("auth", { ...auth, token });
    return next().then(() => undefined);
  });
