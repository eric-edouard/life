import { beforeEach, expect, onTestFinished, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";

import { Hono } from "hono";
import { z } from "zod";

import * as time from "../../core/clock";
import * as files from "../../core/files";
import { SECRETS } from "../../core/secret";
import {
  issueActivityConfirmation,
  readActivityConfirmations,
} from "../connector/activity-confirmation";
import { createActivityProof } from "../connector/activity-direct";
import * as connector from "../connector/connector-http";
import type { Stored } from "../connector/oauth-store";
import {
  PAIRING_MS,
  readOAuthState,
  REFRESH_MS,
  updateOAuthState,
} from "../connector/oauth-store";
import { hostPlatform } from "../platform/host-platform";
import { createSetupReporter } from "../setup/setup-reporting";
import { serveSetup } from "../windows/setup-server";
import type { Admitted } from "./auth";
import { liveActivityRoutes } from "./live-activity-routes";

const origin = "https://life.example.test";
const clientId = "direct-phone";
const grant = "phone-grant";
const start = Date.UTC(2026, 11, 30);
const credential = () => readFileSync(SECRETS.oauth, "utf8");
const clients: Record<string, Omit<Stored["clients"][string], "redirects">> = {
  [clientId]: { phone: true, name: "Life for iPhone" },
  android: { phone: true, name: "Life for Android" },
  linked: { phone: true, name: "Life for iPhone", phoneIds: ["linked-id"] },
  desktop: { macApp: true, name: "Life for iPhone" },
  ordinary: { name: "Life for iPhone" },
  protected: { phone: true, name: "Life for iPhone" },
  expired: { phone: true, name: "Life for iPhone" },
  missing: { phone: true, name: "Life for iPhone" },
};

beforeEach(() => {
  const saved = readOAuthState();
  const windows = hostPlatform.phoneNeedsReachableAddress;
  const now = spyOn(time, "clock").mockReturnValue(new Date(start));
  const address = spyOn(connector, "connectorOrigin").mockReturnValue(origin);
  hostPlatform.phoneNeedsReachableAddress = true;
  onTestFinished(() => {
    hostPlatform.phoneNeedsReachableAddress = windows;
    now.mockRestore();
    address.mockRestore();
    updateOAuthState(() => saved);
  });
  const entries = Object.entries(clients);
  const grantOf = (id: string) => (id === clientId ? grant : `grant-${id}`);
  updateOAuthState(() => ({
    clients: Object.fromEntries(
      entries.map(([id, c]) => [
        id,
        { ...c, redirects: ["http://127.0.0.1/life-app"] },
      ])
    ),
    grants: Object.fromEntries(
      entries
        .filter(([id]) => id !== "missing")
        .map(([id]) => [id, { id: grantOf(id), codeExpires: 0 }])
    ),
    refresh: Object.fromEntries(
      entries.map(([id]) => [
        id,
        {
          client: id,
          expires: id === "expired" ? start - 1 : start + REFRESH_MS,
          ...(id !== "missing" && { pairingId: grantOf(id) }),
        },
      ])
    ),
  }));
  createActivityProof(
    grantOf("protected"),
    origin,
    Buffer.alloc(32, 3).toString("base64url")
  );
});

function appFor(id = clientId, pairingId: string | undefined = grant) {
  const unexpected = () => {
    throw new Error("confirmation must not call Voice");
  };
  return new Hono<Admitted>()
    .use("*", async (c, next) => {
      c.set("auth", {
        clientId: id,
        extra: { phone: true, pairingId },
        scopes: ["life:read"],
        token: "synthetic",
      });
      return await next();
    })
    .route("/", liveActivityRoutes(unexpected, unexpected));
}
const route = "/live-activity-token";
const send = (body: object, method = "POST") =>
  appFor().request(route, { method, body: JSON.stringify(body) });
const hint = async (): Promise<unknown> =>
  await (await appFor().request(route)).json();

async function scanned() {
  const offer = issueActivityConfirmation(clientId);
  if (!offer) throw new Error("no offer");
  const url = new URL(offer.link);
  expect(url.protocol).toBe("life:");
  expect(url.host).toBe("activity-confirm");
  expect(url.searchParams.get("origin")).toBe(origin);
  expect(url.searchParams.get("clientId")).toBe(clientId);
  const proof = z
    .base64url()
    .length(43)
    .parse(url.searchParams.get("activityProof"));
  const key = await crypto.subtle.importKey(
    "raw",
    Buffer.from(proof, "base64url"),
    "AES-GCM",
    false,
    ["encrypt", "decrypt"]
  );
  const request = async (
    counter: number,
    body: object = { confirm: true },
    method = "POST"
  ) => {
    const aad = (extra: (string | number)[] = []) =>
      Buffer.from(
        JSON.stringify([
          "activity-v1",
          method,
          origin,
          clientId,
          counter,
          ...extra,
        ])
      );
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: aad() },
      key,
      Buffer.from(JSON.stringify(body))
    );
    const box = Buffer.concat([iv, Buffer.from(data)]).toString("base64");
    return {
      envelope: { counter, box },
      async open(response: Response) {
        const sealed = z
          .strictObject({ box: z.base64() })
          .parse(await response.json());
        const bytes = Buffer.from(sealed.box, "base64");
        const plain = await crypto.subtle.decrypt(
          {
            name: "AES-GCM",
            iv: bytes.subarray(0, 12),
            additionalData: aad([box, response.status]),
          },
          key,
          bytes.subarray(12)
        );
        return JSON.parse(Buffer.from(plain).toString()) as unknown;
      },
    };
  };
  return { offer, proof, request };
}

test("Windows offers one direct grant only. Its local-only QR survives cancellation without exposing either credential", async () => {
  const saved = credential();
  const setup = serveSetup(
    () => Promise.resolve({ code: 1 }),
    undefined,
    createSetupReporter({
      isFinished: () => false,
      read: () => undefined,
      send: () => {},
      write: () => {},
    })
  );
  onTestFinished(() => setup.close());
  const base = new URL(setup.url);
  const authorization = `Bearer ${base.hash.slice(1)}`;
  const post = (id: string, from = base.origin, bearer = authorization) =>
    fetch(new URL("/activity-confirm", base), {
      method: "POST",
      headers: { authorization: bearer, origin: from },
      body: JSON.stringify({ clientId: id }),
    });
  const app = await fetch(new URL("/app", base), {
    headers: { authorization },
  });
  expect(await app.json()).toMatchObject({
    activityConfirmations: [
      { clientId, lastUsedAt: new Date(start).toISOString() },
    ],
  });
  expect((await post(clientId, base.origin, "Bearer wrong")).status).toBe(401);
  expect((await post(clientId, "https://wrong.example.test")).status).toBe(403);
  for (const id of Object.keys(clients).filter((id) => id !== clientId)) {
    expect((await post(id)).status).toBe(409);
  }
  expect(await hint()).toEqual({ confirmationRequired: true });
  const response = await post(clientId);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const body = z
    .strictObject({ svg: z.string(), expiresAt: z.string() })
    .parse(await response.json());
  const { offer, proof } = await scanned();
  expect(body.svg).toContain("<svg");
  expect(body.svg).not.toContain(proof);
  expect(body.svg).not.toContain("life://");
  expect(body.expiresAt).toBe(new Date(start + PAIRING_MS).toISOString());
  expect(issueActivityConfirmation(clientId)).toEqual(offer);
  expect(credential()).toBe(saved);
  hostPlatform.phoneNeedsReachableAddress = false;
  expect(readActivityConfirmations()).toEqual([]);
  expect(await hint()).toEqual({ confirmationRequired: false });
  expect((await post(clientId)).status).toBe(409);
});

test("only a matching encrypted confirmation can promote. Lost acknowledgment recovers after expiry and restart without enrollment writes", async () => {
  const saved = credential();
  const { request } = await scanned();
  const check = await request(1);
  expect((await send({ confirm: true })).status).toBe(403);
  expect(
    (await send((await request(1, { confirm: true, extra: true })).envelope))
      .status
  ).toBe(403);
  expect(
    (
      await send(
        (await request(1, { generation: 9 }, "DELETE")).envelope,
        "DELETE"
      )
    ).status
  ).toBe(403);
  expect(
    (
      await send(
        (
          await request(
            1,
            {
              generation: 9,
              token: "ab".repeat(32),
              activityKey: Buffer.alloc(32, 1).toString("base64"),
            },
            "PUT"
          )
        ).envelope,
        "PUT"
      )
    ).status
  ).toBe(403);
  const other = appFor("protected", "grant-protected");
  expect(
    (
      await other.request(route, {
        method: "POST",
        body: JSON.stringify(check.envelope),
      })
    ).status
  ).toBe(403);
  spyOn(connector, "connectorOrigin").mockReturnValue(
    "https://changed.example.test"
  );
  expect((await send(check.envelope)).status).toBe(403);
  spyOn(connector, "connectorOrigin").mockReturnValue(origin);
  expect(await hint()).toEqual({ confirmationRequired: true });
  expect((await send(check.envelope)).status).toBe(200);
  expect((await send(check.envelope)).status).toBe(403);
  spyOn(time, "clock").mockReturnValue(new Date(start + 2 * PAIRING_MS));
  const retry = await request(2);
  expect(await retry.open(await send(retry.envelope))).toEqual({
    confirmed: true,
  });
  expect(await hint()).toEqual({ confirmationRequired: false });
  expect(readActivityConfirmations()).toEqual([]);
  expect(issueActivityConfirmation(clientId)).toBeUndefined();
  expect(credential()).toBe(saved);
});

test("expired proof cannot enable delivery, reissue supersedes it and revocation defeats a delayed scan", async () => {
  const saved = credential();
  const old = await scanned();
  spyOn(time, "clock").mockReturnValue(new Date(start + PAIRING_MS));
  const late = await old.request(1);
  const refusal = await send(late.envelope);
  expect(refusal.status).toBe(410);
  expect(await late.open(refusal)).toEqual({ expired: true });
  expect((await send(late.envelope)).status).toBe(403);
  expect(await hint()).toEqual({ confirmationRequired: true });
  const next = await scanned();
  expect(next.proof).not.toBe(old.proof);
  expect((await send((await old.request(2)).envelope)).status).toBe(403);
  expect(credential()).toBe(saved);
  updateOAuthState(() => ({ clients: {}, refresh: {} }));
  expect((await send((await next.request(1)).envelope)).status).toBe(403);
  expect(issueActivityConfirmation(clientId)).toBeUndefined();
});

test("Failed credential reads never signal completion or allow replacing trust", async () => {
  await scanned();
  using read = spyOn(files, "readJsonIfThere").mockImplementation(() => {
    throw new Error("unavailable");
  });
  expect(readActivityConfirmations()).toBeUndefined();
  expect((await appFor().request(route)).status).toBe(503);
  expect(() => issueActivityConfirmation(clientId)).toThrow("unavailable");
  expect(read).toHaveBeenCalled();
});
