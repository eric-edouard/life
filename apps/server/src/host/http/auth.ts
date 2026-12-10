import { type JWTPayload, type JWTVerifyGetKey, jwtVerify } from "jose";
import { text } from "../connector-http";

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

/** Whether a request's `Authorization` header is his own app's token (no agent claim): none when it is, else its 401 or 403. */
export async function isHis(verify: Verify, header: string | undefined) {
  const auth = await verify(
    header?.startsWith("Bearer ") ? header.slice(7) : ""
  );
  if ("refusal" in auth) {
    return auth.refusal === "forbidden"
      ? text("forbidden", 403)
      : text("unauthorized", 401);
  }
  return auth.extra?.agent ? text("his app's token only", 403) : undefined;
}
