import "../only-in-tests";
import type { JWK } from "jose";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { z } from "zod";

import { insideDataTagOf } from "../../core/data-tag";
import { connector } from "../../host/connector/connector-http";
import { admittedPort, ownerTokens } from "../../host/http/auth";
import { createMcp } from "../../host/http/mcp";

/** What the connector's tests share: an issuer's key, the connector built on it, a signed token and one JSON-RPC call to /mcp. */
const settings = connector();
export const { metadata, resource: RESOURCE } = settings;
export const ISSUER = `${settings.origin}/auth`;

const OWNER = "owner-sub";
const NOW = new Date("2026-10-15T10:00:00Z");

export const { privateKey, publicKey } = await generateKeyPair("EdDSA", {
  extractable: true,
});
const jwk: JWK = {
  ...(await exportJWK(publicKey)),
  alg: "EdDSA",
  kid: "k1",
};
const jwks = createLocalJWKSet({ keys: [jwk] });
const tokensOf = (isPaired: () => boolean) =>
  ownerTokens({
    isPaired,
    issuer: ISSUER,
    jwks,
    now: () => NOW.getTime(),
    ownerSub: OWNER,
    resource: RESOURCE,
  });
// Its tokens are signed here for made-up apps: every one is paired.
export const verify = tokensOf(() => true);
export const mcpConnector = admittedPort(createMcp(ISSUER), verify);
/** The connector as an app he revoked meets it. */
export const revokedConnector = admittedPort(
  createMcp(ISSUER),
  tokensOf(() => false)
);

export const SECONDS = Math.floor(NOW.getTime() / 1000);

/** A token as the issuer would sign it, unless `over` says otherwise; `lifetime` in seconds from NOW. */
export function token(over: Record<string, unknown> = {}, lifetime = 3600) {
  return new SignJWT({
    agent: "Orbit",
    aud: RESOURCE,
    client_id: "chatgpt-client",
    iss: ISSUER,
    scope: "life:read offline_access",
    sub: OWNER,
    ...over,
  })
    .setProtectedHeader({ alg: "EdDSA", kid: "k1" })
    .setIssuedAt(SECONDS)
    .setExpirationTime(SECONDS + lifetime)
    .sign(privateKey);
}

const isUnknownArray = (value: unknown): value is unknown[] =>
  Array.isArray(value);

/** One JSON-RPC call to /mcp (the answer may come as JSON or as one server-sent event). */
export async function rpc<T = unknown>(
  bearer: string | null,
  method: string,
  params: object = {},
  headers: Record<string, string> = {},
  app: {
    request: (request: Request) => Response | Promise<Response>;
  } = mcpConnector
): Promise<{ json: T; res: Response; wire: string[] }> {
  const res = await app.request(
    new Request(RESOURCE, {
      body: JSON.stringify({ id: 1, jsonrpc: "2.0", method, params }),
      headers: {
        accept: "application/json, text/event-stream",
        ...(bearer !== null && bearer !== ""
          ? { authorization: `Bearer ${bearer}` }
          : {}),
        "content-type": "application/json",
        "user-agent": "openai-mcp/1.0.0 (test)",
        ...headers,
      },
      method: "POST",
    })
  );
  const body = await res.text();
  const data = body.split("\n").find((l) => l.startsWith("data:"));
  const json: unknown = res.ok
    ? JSON.parse(data !== undefined ? data.slice(5) : body)
    : null;
  // `wire`: each answer's text as it came, before the data tag is taken off (`insideDataTagOf`).
  const wire: string[] = [];
  if (
    typeof json === "object" &&
    json !== null &&
    "result" in json &&
    typeof json.result === "object" &&
    json.result !== null &&
    "content" in json.result &&
    isUnknownArray(json.result.content)
  ) {
    for (const c of json.result.content) {
      if (
        typeof c === "object" &&
        c !== null &&
        "text" in c &&
        typeof c.text === "string"
      ) {
        wire.push(c.text);
        Reflect.set(c, "text", insideDataTagOf(c.text));
      }
    }
  }
  return { json: z.custom<T>().parse(json), res, wire };
}
