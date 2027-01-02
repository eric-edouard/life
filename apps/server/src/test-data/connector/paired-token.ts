import "../only-in-tests";
import { randomBytes } from "node:crypto";

import { z } from "zod";

import { sha256Hasher } from "../../core/hash";
import { connector } from "../../host/connector/connector-http";
import { pair } from "../../host/connector/oauth";

type Request = (
  path: string,
  init?: RequestInit
) => Promise<Response> | Response;

const formOf = (fields: Record<string, string>): RequestInit => ({
  body: new URLSearchParams(fields),
  method: "POST",
  // The authorize answer redirects to the app: read it, never follow it.
  redirect: "manual",
});

/** Pairs a made-up app on the public port, as claude.ai does (register, authorize with a pairing, token), and returns its access token. */
export const pairedAccessTokenOf = async (
  at: Request,
  kind: "phone" | "satellite" | "external" | "agent" | "macApp" = "external"
): Promise<string> => {
  const callback = "https://claude.ai/api/mcp/auth_callback";
  const { client_id } = z.object({ client_id: z.string() }).parse(
    await (
      await at("/auth/oauth2/register", {
        body: JSON.stringify({ redirect_uris: [callback] }),
        method: "POST",
      })
    ).json()
  );
  const proof = randomBytes(32).toString("base64url");
  const phone = kind === "phone" ? proof : undefined;
  const satellite = kind === "satellite" ? proof : undefined;
  const mac = kind === "macApp" ? proof : undefined;
  const verifier = randomBytes(32).toString("base64url");
  const back = await at(
    "/auth/oauth2/authorize",
    formOf({
      client_id,
      code_challenge: sha256Hasher().update(verifier).digest("base64url"),
      code_challenge_method: "S256",
      pairing: pair(
        kind === "agent" ? "example" : undefined,
        undefined,
        phone,
        satellite,
        mac
      ),
      ...(phone !== undefined && { phoneProof: phone }),
      ...(satellite !== undefined && { satelliteProof: satellite }),
      ...(mac !== undefined && { macAppProof: mac }),
      redirect_uri: callback,
      resource: connector().resource,
      response_type: "code",
    })
  );
  const code = new URL(back.headers.get("location") ?? "").searchParams.get(
    "code"
  );
  const { access_token } = z.object({ access_token: z.string() }).parse(
    await (
      await at(
        "/auth/oauth2/token",
        formOf({
          client_id,
          code: code ?? "",
          code_verifier: verifier,
          grant_type: "authorization_code",
          redirect_uri: callback,
        })
      )
    ).json()
  );
  return access_token;
};
