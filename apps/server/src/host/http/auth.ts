import type { AuthInfo } from "@modelcontextprotocol/server";
import { createMiddleware } from "hono/factory";
import type { JWTPayload, JWTVerifyGetKey } from "jose";
import { jwtVerify } from "jose";
import { text } from "../connector/connector-http";

// The owner's sign-in, for the connector (/mcp, a Bearer token): Life's own issuer
// (`oauth.ts`) issues the tokens for Life's resource; this checks them.

export const SCOPE = "life:read";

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
  isPaired: (clientId: string) => boolean;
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
      const scopes = String(payload.scope ?? "").split(" ");
      if (payload.sub !== ownerSub || !scopes.includes(SCOPE)) {
        const why = payload.sub === ownerSub ? `no ${SCOPE}` : "not the owner";
        return refused("forbidden", why);
      }
      if (!isPaired(String(payload.client_id))) {
        return refused("invalid", "this app was revoked");
      }
      const extra = extraOf(payload);
      return {
        clientId: String(payload.client_id),
        // When the token ends (s): a push stream (`events/stream`) ends with it, so an unpaired app hears nothing more.
        ...(typeof payload.exp === "number" ? { expiresAt: payload.exp } : {}),
        scopes,
        ...(Object.keys(extra).length > 0 ? { extra } : {}),
      };
    } catch (e) {
      return refused("invalid", (e as Error).message);
    }
  };
}
export type Verify = ReturnType<typeof ownerTokens>;

/**
 * A token's claims tools read on `extra`: the agent it was paired as (`bun life pair <agent>`), none for a plain app;
 * his phone (`oauth.ts`'s `phone` claim, a Mac-link-proved pairing), never with an agent.
 */
function extraOf(payload: JWTPayload) {
  const agent = typeof payload.agent === "string" ? payload.agent : undefined;
  return {
    ...(agent ? { agent } : {}),
    ...(payload.phone === true && !agent ? { phone: true } : {}),
  };
}

/** What a route behind `admitted` reads: the token's `AuthInfo` (`c.get("auth")`), its own policy decided from it. */
export interface Admitted {
  Variables: { auth: AuthInfo };
}

/** A refused token's answer on his app's routes: 403 for someone else's, else 401. */
const deniedOf = ({ refusal }: Refused & { token: string }) =>
  refusal === "forbidden" ? text("forbidden", 403) : text("unauthorized", 401);

/**
 * The public port's one admission: every protected route (`/mcp`, `/files`, `/chat-files`, `/web-address/proof`) runs
 * behind it. The Bearer token verified before the route, its `AuthInfo` (with the token) put on the context; a refused
 * one answered by `deny` (401 or 403); `isHisAppOnly`, an agent's token refused too (his own app's routes).
 * `apps/server/src/desk/door/route-admission.test.ts` proves no route of the port answers without it.
 */
export function admitted(
  verify: Verify,
  {
    deny = deniedOf,
    isHisAppOnly = false,
  }: {
    deny?: (refused: Refused & { token: string }) => Response;
    isHisAppOnly?: boolean;
  } = {}
) {
  return createMiddleware<Admitted>(async (c, next) => {
    const header = c.req.header("authorization") ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    const auth = await verify(token);
    if ("refusal" in auth) {
      return deny({ ...auth, token });
    }
    if (isHisAppOnly && auth.extra?.agent) {
      return text("his app's token only", 403);
    }
    c.set("auth", { ...auth, token });
    await next();
  });
}
