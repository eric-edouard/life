import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { importJWK, SignJWT } from "jose";
import { z } from "zod";

import { clock, DAY } from "../../core/clock";
import { ISSUER, RESOURCE } from "../../test-data/connector/mcp-test-harness";
import { LOCAL_PORT } from "../connector/connector-http";
import { keyRefusal } from "../connector/local-key";
import { readOAuthState, updateOAuthState } from "../connector/oauth-store";
import { writeSatelliteHeartbeat } from "../connector/satellite-status";
import { RESULT_HEADER, SecondMacCommands } from "../connector/second-mac";
import { publicPortRoutes } from "./server";
import { createStatusReads } from "./status-reads";

// The two doors of the files queue as the gateway serves them: signed tokens on the public port, the local key on loopback.

const CALLERS = [
  ["phone", { phone: true }],
  ["desk", { macApp: true }],
  ["ordinary", {}],
  ["worker", { agent: "Orbit" }],
  ["helper", { satellite: true }],
] as const;

test("only the second Mac's token takes commands and answers them, whole and past the body limit", async () => {
  const app = publicPortRoutes();
  await app.request(`${ISSUER}/jwks`);
  const jwk = z
    .looseObject({ kid: z.string(), kty: z.string() })
    .parse(readOAuthState().key);
  const key = await importJWK(jwk, "EdDSA");
  updateOAuthState((s) => ({
    ...s,
    clients: Object.fromEntries(
      CALLERS.map(([id, claims]) => [
        id,
        {
          name: id,
          redirects: [],
          ...("agent" in claims ? {} : claims),
        },
      ])
    ),
    refresh: Object.fromEntries(
      CALLERS.map(([client, claims]) => [
        client,
        {
          client,
          expires: clock().getTime() + DAY,
          ...("agent" in claims ? { agent: claims.agent } : {}),
        },
      ])
    ),
  }));
  const callAs = async (
    client: string,
    claims: object,
    path: string,
    init: RequestInit = {}
  ) => {
    const token = await new SignJWT({
      client_id: client,
      scope: "life:read",
      ...claims,
    })
      .setProtectedHeader({ alg: "EdDSA", kid: jwk.kid })
      .setIssuer(ISSUER)
      .setAudience(RESOURCE)
      .setSubject("owner")
      .setExpirationTime("5m")
      .sign(key);
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${token}`);
    return await app.request(new URL(path, RESOURCE).href, {
      ...init,
      headers,
    });
  };
  for (const [client, claims] of CALLERS.slice(0, -1)) {
    for (const [method, path] of [
      ["GET", "/satellite/commands"],
      ["POST", "/satellite/commands/any"],
    ] as const) {
      const { status } = await callAs(client, claims, path, { method });
      expect({ client, path, status }).toEqual({ client, path, status: 403 });
    }
  }

  const local = createStatusReads(keyRefusal("synthetic"), {
    port: LOCAL_PORT,
  });
  const ask = async (headers: Record<string, string>) =>
    await local.request(`http://127.0.0.1:${LOCAL_PORT}/second-mac`, {
      body: JSON.stringify({ command: "cat made-up" }),
      headers: { "content-type": "application/json", ...headers },
      method: "POST",
    });
  const auth = { authorization: "Bearer synthetic" };
  expect((await ask({})).status).toBe(401);
  expect((await ask({ ...auth, origin: "http://127.0.0.1" })).status).toBe(403);

  writeSatelliteHeartbeat(
    "helper",
    {
      collectors: { photos: false, screenWords: false },
      files: true,
      missingPermissions: [],
      name: "Studio",
      paused: false,
      state: "awake",
    },
    clock()
  );
  const helper = { satellite: true };
  const take = async () =>
    SecondMacCommands.parse(
      await (await callAs("helper", helper, "/satellite/commands")).json()
    ).commands;
  const first = take();
  await Bun.sleep(200);
  const asked = ask(auth);
  const [command] = await first;
  expect(command?.command).toBe("cat made-up");
  const bytes = Buffer.alloc(1_000_000, "made-up ");
  const sent = await callAs(
    "helper",
    helper,
    `/satellite/commands/${command?.id}`,
    {
      body: bytes,
      headers: {
        [RESULT_HEADER]: Buffer.from(
          JSON.stringify({ errors: "", exitCode: 0 })
        ).toString("base64url"),
      },
      method: "POST",
    }
  );
  expect(sent.status).toBe(200);
  const { result } = z
    .object({ result: z.looseObject({ output: z.string() }) })
    .parse(await (await asked).json());
  expect(result).toMatchObject({ bytes: 1_000_000, computer: "Studio" });
  expect(readFileSync(result.output).equals(bytes)).toBe(true);
});
