import { describe, expect, spyOn, test } from "bun:test";

import { createLocalJWKSet, exportJWK } from "jose";

import {
  ISSUER,
  publicKey,
  RESOURCE,
  SECONDS,
  token,
  verify,
} from "../../test-data/connector/mcp-test-harness";
import {
  AGENT_TOOL_PORT,
  RUNTIME_APPROVAL_CONTINUE_PATH,
} from "../connector/connector-http";
import { admittedPort, ownerTokens } from "./auth";
import { runtimeApprovalRoutes } from "./runtime-approval-routes";
import { publicPortRoutes } from "./server";

const CONTINUE_URL = `http://127.0.0.1:${AGENT_TOOL_PORT}${RUNTIME_APPROVAL_CONTINUE_PATH}`;
const OWNER = "owner-sub";

const revokedJwks = createLocalJWKSet({
  keys: [{ ...(await exportJWK(publicKey)), alg: "EdDSA", kid: "k1" }],
});
const revokedVerify = ownerTokens({
  isPaired: () => false,
  issuer: ISSUER,
  jwks: revokedJwks,
  now: () => SECONDS * 1000,
  ownerSub: OWNER,
  resource: RESOURCE,
});

const app = admittedPort(runtimeApprovalRoutes(), verify);
const revokedApp = admittedPort(runtimeApprovalRoutes(), revokedVerify);

const postContinue = (
  target: ReturnType<typeof admittedPort>,
  id: string,
  authorization?: string
) =>
  target.fetch(
    new Request(`https://life.example.test/requests/${id}/continue`, {
      headers: authorization === undefined ? {} : { authorization },
      method: "POST",
    })
  );

describe("POST /requests/:id/continue admission", () => {
  test("publicPortRoutes mounts /requests/:id/continue and refuses missing tokens without loopback", async () => {
    const passed = globalThis.fetch;
    let forwarded = 0;
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        (...args: Parameters<typeof fetch>): Promise<Response> => {
          forwarded += 1;
          throw new Error(`unexpected fetch: ${new Request(...args).url}`);
        },
        { preconnect: passed.preconnect }
      )
    );
    try {
      const publicApp = publicPortRoutes("http://127.0.0.1:1");
      const res = await publicApp.request(
        "https://life.example.test/requests/dec_1/continue",
        { method: "POST" }
      );
      expect(res.status).toBe(401);
      expect(forwarded).toBe(0);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  test("refuses missing, malformed, revoked, non-owner, conflicting, agent, satellite and ordinary tokens; admits phone and Mac apps", async () => {
    const passed = globalThis.fetch;
    const forwarded: { body: unknown; method: string; url: string }[] = [];
    const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        async (...args: Parameters<typeof fetch>): Promise<Response> => {
          const request = new Request(...args);
          if (request.url !== CONTINUE_URL) {
            throw new Error(`unexpected fetch: ${request.url}`);
          }
          forwarded.push({
            body: await request.json(),
            method: request.method,
            url: request.url,
          });
          return Response.json({ continued: true }, { status: 200 });
        },
        { preconnect: passed.preconnect }
      )
    );

    try {
      expect((await postContinue(app, "dec_1")).status).toBe(401);
      expect(
        (await postContinue(app, "dec_1", "Bearer not-a-token")).status
      ).toBe(401);

      const phoneToken = await token({ agent: undefined, phone: true });
      const macToken = await token({ agent: undefined, macApp: true });
      expect(
        (await postContinue(revokedApp, "dec_1", `Bearer ${phoneToken}`)).status
      ).toBe(401);
      expect(
        (await postContinue(revokedApp, "dec_1", `Bearer ${macToken}`)).status
      ).toBe(401);

      const refusedCases: [string, Record<string, unknown>][] = [
        ["non-owner", { agent: undefined, phone: true, sub: "stranger" }],
        ["conflicting", { agent: undefined, macApp: true, phone: true }],
        ["agent", { agent: "Orbit" }],
        ["satellite", { agent: undefined, satellite: true }],
        ["ordinary", { agent: undefined }],
      ];
      for (const [label, claims] of refusedCases) {
        const res = await postContinue(
          app,
          "dec_1",
          `Bearer ${await token(claims)}`
        );
        expect(res.status, label).toBe(403);
      }
      expect(forwarded).toEqual([]);

      const phoneRes = await postContinue(
        app,
        "dec_1",
        `Bearer ${phoneToken}`
      );
      expect(phoneRes.status).toBe(200);
      const macRes = await postContinue(app, "dec_2", `Bearer ${macToken}`);
      expect(macRes.status).toBe(200);
      expect(forwarded).toEqual([
        { body: { id: "dec_1" }, method: "POST", url: CONTINUE_URL },
        { body: { id: "dec_2" }, method: "POST", url: CONTINUE_URL },
      ]);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
