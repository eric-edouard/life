import {
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  type JWK,
  SignJWT,
} from "jose";
import { ownerTokens } from "./auth";
import { connector } from "./http";
import { createMcp } from "./mcp";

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
export const verify = ownerTokens({
  issuer: ISSUER,
  jwks,
  now: () => NOW.getTime(),
  ownerSub: OWNER,
  resource: RESOURCE,
});
export const mcpConnector = createMcp(verify, ISSUER);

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

/** One JSON-RPC call to /mcp (the answer may come as JSON or as one server-sent event). */
export async function rpc(
  bearer: string | null,
  method: string,
  params: object = {},
  headers: Record<string, string> = {}
) {
  const res = await mcpConnector.request(
    new Request(RESOURCE, {
      body: JSON.stringify({ id: 1, jsonrpc: "2.0", method, params }),
      headers: {
        accept: "application/json, text/event-stream",
        ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
        "content-type": "application/json",
        "user-agent": "openai-mcp/1.0.0 (test)",
        ...headers,
      },
      method: "POST",
    })
  );
  const body = res ? await res.text() : "";
  const data = body.split("\n").find((l) => l.startsWith("data:"));
  const json = res?.ok ? JSON.parse(data ? data.slice(5) : body) : null;
  // `wire`: each answer's text as it came, before the data tag is taken off (`unwrapped`).
  const wire: string[] = [];
  for (const c of json?.result?.content ?? []) {
    wire.push(c.text);
    c.text = unwrapped(c.text);
  }
  return { json, res: res as Response, wire };
}

const DATA_TAG =
  /^<life-data from="[^"]*" note="[^"]*">\n([\s\S]*)\n<\/life-data>$/;

/** A read's answer without its data tag (`core/data-tag.ts`: an agent token's reads are wrapped), for the tests that read its JSON. */
export const unwrapped = (text: string) => DATA_TAG.exec(text)?.[1] ?? text;
