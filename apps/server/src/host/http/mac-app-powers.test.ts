import { expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { importJWK, SignJWT } from "jose";
import { z } from "zod";

import { isPhoneRinging } from "../../agent-service-reads/reminder-ringing";
import { clock, DAY } from "../../core/clock";
import { OWNER_ASKER } from "../../core/life-names";
import {
  readSettings,
  SETTINGS,
  setSettings,
  writeSettings,
} from "../../core/settings";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { readSubmittedRequestById } from "../../memory/owner-requests/submitted-requests";
import * as voice from "../../phone-push/voice-server-push";
import {
  rpc,
  RESOURCE,
  ISSUER,
} from "../../test-data/connector/mcp-test-harness";
import { Overview } from "../../wire/overview";
import { MAIN_SESSION_PATH } from "../connector/connector-http";
import { keyRefusal } from "../connector/local-key";
import * as macLink from "../connector/mac-link";
import {
  hasPairedPhone,
  readConnectedApps,
  readOAuthState,
  readPairedApps,
  updateOAuthState,
} from "../connector/oauth-store";
import type { Stored } from "../connector/oauth-store";
import {
  forgetRingingPhone,
  recordRinging,
} from "../connector/reminder-ringing-writes";
import { readOpenRequestForOwner } from "../open-requests/open-requests";
import {
  faceIdOutcomeOf,
  faceIdRequestOf,
} from "../owner-requests/face-id-check";
import { unlockRequestOf } from "../owner-requests/unlock-host-ask";
import { hostPlatform } from "../platform/host-platform";
import { appControlsOf } from "../status/overview-controls";
import * as overviewReads from "../status/read-overview";
import { CONNECTOR_TOOLS } from "./mcp";
import { publicPortRoutes } from "./server";
import { createStatusReads } from "./status-reads";

const clients: Stored["clients"] = {
  ios: { name: "iPhone", redirects: [], phone: true },
  android: { name: "Android", redirects: [], phone: true },
  endpoint: { name: "Endpoint", redirects: [], phoneIds: ["endpoint"] },
  desktop: { name: "Desk", redirects: [], macApp: true, macAppIds: ["desk"] },
  ordinary: { name: "Desk", redirects: [] },
  worker: { name: "Worker", redirects: [] },
  collector: { name: "Collector", redirects: [], satellite: true },
};
const cases = [
  ["ios", { phone: true }, true, 200],
  ["android", { phone: true }, true, 200],
  ["endpoint", { phone: true }, true, 200],
  ["desktop", { macApp: true }, true, 200],
  ["ordinary", {}, false, 200],
  ["worker", { agent: "Orbit" }, false, 200],
  ["collector", { satellite: true }, false, 403],
  ["revoked", { macApp: true }, false, 401],
  ["ordinary", { macApp: true }, false, 401],
  ["desktop", { phone: true }, false, 401],
] as const;

const calls = [
  ["mint_pairing_code", {}, "expiresAt"],
  ["sleep_host", { confirmed: true }, "sleeping"],
  [
    "change_ai_account",
    { act: "turn_on", instanceId: "absent", confirmed: true },
    "turn that account on",
  ],
  ["manage_connected_life", { action: "pause" }, "needs a connected Life"],
  ["act_in_chat", { act: "read", chat: "chat:absent:missing" }, "refused"],
  [
    "read_chat_notification",
    { chat: "chat:absent:missing" },
    "is not a chat ref",
  ],
  [
    "reconnect_messaging_network",
    { network: "whatsapp", answers: {} },
    "a step needs",
  ],
  [
    "remove_messaging_network",
    { network: "whatsapp", confirmed: false },
    "Invalid arguments",
  ],
] as const;
const closed = [
  ["POST", "/phone/new-phone-code"],
  ["POST", "/unlock/start"],
  ["POST", "/unlock/finish"],
  ["POST", "/admin/run"],
  ["POST", "/purchase"],
  ["GET", "/computer-screen"],
  ["GET", "/computer-screen/still"],
  ["POST", "/computer-screen/input"],
  ["POST", "/browser-turn/card"],
  ["POST", "/browser-turn/handoff"],
  ["GET", "/computer-screen/clipboard"],
  ["POST", "/computer-screen/clipboard"],
  ["POST", "/web-address/proof"],
  ["PUT", "/live-activity-token"],
  ["POST", "/notifications-test"],
  ["POST", "/reporting/phone"],
  ["POST", "/backup/start"],
  ["POST", "/backup/key-saved"],
  ["POST", "/recovery-key"],
] as const;

test("signed callers on the public port: both tool doors, device powers, revoke and contradictory grants", async () => {
  const previous = readOAuthState();
  const register = spyOn(
    voice,
    "registerVoiceLiveActivityToken"
  ).mockResolvedValue(true);
  const clear = spyOn(voice, "clearVoiceLiveActivityTokens").mockResolvedValue(
    true
  );
  const overview = Overview.parse(
    JSON.parse(
      readFileSync(
        join(
          import.meta.dir,
          "../../../../../fixtures/overview/everything.json"
        ),
        "utf8"
      )
    )
  );
  overview.satellite = overviewReads.satelliteOverviewOf({
    now: clock(),
    pairedSatellite: { client: "collector", name: "Helper" },
    saved: readSettings(),
    statusByClient: {},
  });
  const photos = overview.sources.find((node) => node.id === "photos");
  if (!photos) throw new Error("Missing Photos fixture");
  photos.collectedOn = "primary";
  const readFlow = spyOn(overviewReads, "createOverview").mockReturnValue(() =>
    Promise.resolve(overview)
  );
  const app = publicPortRoutes();
  readFlow.mockRestore();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: app.fetch,
  });
  const http = {
    request: (r: Request) =>
      fetch(new Request(new URL(new URL(r.url).pathname, server.url), r)),
  };
  const link = spyOn(macLink, "isOverMacLink").mockReturnValue(true);
  const sleep = spyOn(hostPlatform.power, "sleepNow").mockResolvedValue(
    undefined
  );
  const power = spyOn(hostPlatform.power, "read").mockResolvedValue({
    battery: 90,
    idleSeconds: 1,
    isGranted: true,
    isHeld: false,
    isHot: false,
    isOnBattery: false,
  });
  try {
    await (await fetch(new URL("/auth/jwks", server.url))).text();
    const jwk = z
      .looseObject({ kid: z.string(), kty: z.string() })
      .parse(readOAuthState().key);
    const key = await importJWK(jwk, "EdDSA");
    const bearer = (client: string, claims: object) =>
      new SignJWT({
        client_id: client,
        ...(client === "desktop" ? { pairingId: "desk-pair" } : {}),
        scope: "life:read",
        ...claims,
      })
        .setProtectedHeader({ alg: "EdDSA", kid: jwk.kid })
        .setIssuer(ISSUER)
        .setAudience(RESOURCE)
        .setSubject("owner")
        .setExpirationTime("5m")
        .sign(key);
    updateOAuthState((s) => ({
      ...s,
      clients,
      grants: { desktop: { id: "desk-pair", codeExpires: 0 } },
      phoneIds: ["endpoint"],
      refresh: Object.fromEntries(
        Object.keys(clients).map((client) => [
          client,
          {
            client,
            expires: clock().getTime() + DAY,
            ...(client === "desktop" ? { pairingId: "desk-pair" } : {}),
            ...(client === "worker" ? { agent: "Orbit" } : {}),
          },
        ])
      ),
    }));
    recordRinging("ios", { isAllowed: true, pushToken: "synthetic" });
    const putToken = (token: string) =>
      fetch(new URL("/live-activity-token", server.url), {
        method: "PUT",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          activityKey: Buffer.alloc(32, 1).toString("base64"),
          generation: 7,
          token: "ab".repeat(32),
        }),
      });
    expect((await putToken(await bearer("ios", { phone: true }))).status).toBe(
      200
    );
    expect(register).toHaveBeenCalledTimes(1);
    const phoneState = () => [
      register.mock.calls.length,
      clear.mock.calls.length,
      hasPairedPhone(),
      isPhoneRinging(),
      readOAuthState().phoneIds,
      readPairedApps().filter((a) => a.isPhone),
    ];
    const before = phoneState();
    expect(readPairedApps().find((a) => a.client === "desktop")).toMatchObject({
      name: "Desk",
      isPhone: false,
      isMacApp: true,
    });
    const controls = appControlsOf({ apps: readConnectedApps() }).filter(
      (row) => row.label === "Desk"
    );
    expect(controls).toHaveLength(2);
    expect(
      controls.find((row) => row.detail?.startsWith("Mac") === true)?.choices[0]
        ?.act
    ).toEqual({ revokes: ["desktop"] });
    const request = (token: string, method: string, path: string) =>
      fetch(new URL(path, server.url), {
        method,
        headers: { authorization: `Bearer ${token}` },
      });
    expect(
      CONNECTOR_TOOLS.filter((t) => t.ownerAppOnly === "phoneOrMac")
        .map((t) => t.name)
        .sort()
    ).toEqual(calls.map(([name]) => name).sort());
    expect((await fetch(new URL("/status/overview", server.url))).status).toBe(
      401
    );
    expect(
      (await fetch(new URL("/browser-turn/stream", server.url))).status
    ).toBe(401);
    const conflict = await bearer("desktop", { macApp: true, phone: true });
    expect((await request(conflict, "GET", "/status/overview")).status).toBe(
      401
    );
    expect(
      (await request(conflict, "GET", "/browser-turn/stream")).status
    ).toBe(401);
    const nonOwner = await new SignJWT({
      client_id: "ios",
      phone: true,
      scope: "life:read",
    })
      .setProtectedHeader({ alg: "EdDSA", kid: jwk.kid })
      .setIssuer(ISSUER)
      .setAudience(RESOURCE)
      .setSubject("stranger")
      .setExpirationTime("5m")
      .sign(key);
    expect(
      (await request(nonOwner, "GET", "/browser-turn/stream")).status
    ).toBe(403);
    // Exercise the real route with a synthetic task. Only the paired owner's tap gets as far as the agent service.
    const continueTask = async (token: string, expected: number) => {
      const relay = spyOn(globalThis, "fetch").mockResolvedValue(
        Response.json({ continued: true })
      );
      try {
        const response = await app.request("/requests/dec_test/continue", {
          headers: { authorization: `Bearer ${token}` },
          method: "POST",
        });
        expect(response.status).toBe(expected);
        expect(relay).toHaveBeenCalledTimes(expected === 200 ? 1 : 0);
      } finally {
        relay.mockRestore();
      }
    };
    await continueTask(conflict, 401);
    await continueTask(nonOwner, 403);
    for (const [client, claims, allowed, status] of cases) {
      const token = await bearer(client, claims);
      await continueTask(token, allowed ? 200 : status === 401 ? 401 : 403);
      const isMacApp = "macApp" in claims && status === 200;
      const ov = await request(token, "GET", "/status/overview");
      expect(ov.status, client).toBe(
        isMacApp ? 200 : status === 401 ? 401 : 403
      );
      expect((await request(token, "POST", "/sign-in")).status, client).toBe(
        allowed ? 400 : status === 401 ? 401 : 403
      );
      expect(
        (await request(token, "GET", "/browser-turn/stream")).status,
        client
      ).toBe(allowed ? 400 : status === 401 ? 401 : 403);
      expect(
        (await request(token, "POST", "/reporting/phone")).status,
        client
      ).toBe(status === 401 ? 401 : "phone" in claims ? 400 : 403);
      const list = await rpc(token, "tools/list", {}, {}, http);
      expect(list.res.status, client).toBe(status);
      const names =
        z
          .object({
            result: z.object({
              tools: z.array(z.object({ name: z.string() })),
            }),
          })
          .nullable()
          .parse(list.json)
          ?.result.tools.map((t) => t.name) ?? [];
      expect(names.includes("read_hey_life_request_end")).toBe(
        status === 200 && "phone" in claims
      );
      for (const [name, args, proof] of calls) {
        expect(names.includes(name), `${client} ${name}`).toBe(allowed);
        const result = await rpc(
          token,
          "tools/call",
          { name, arguments: args },
          {},
          http
        );
        expect(result.res.status).toBe(status);
        const refused =
          z
            .object({ error: z.object({ message: z.string() }) })
            .safeParse(result.json).success || status !== 200;
        expect(refused, `${client} ${name}`).toBe(!allowed);
        expect(result.wire.join(" ").includes(proof), `${client} ${name}`).toBe(
          allowed
        );
      }
    }
    expect(sleep).toHaveBeenCalledTimes(4);
    const mac = await bearer("desktop", { macApp: true });
    const ov = await request(mac, "GET", "/status/overview");
    expect(ov.status).toBe(200);
    expect(ov.headers.get("cache-control")).toBe("no-store");
    const parsedOverview = Overview.parse(await ov.json());
    expect(parsedOverview.satellite?.name).toBe("Helper");
    expect(parsedOverview.computer.name).not.toBe("This Mac");
    expect(parsedOverview.life).toHaveLength(overview.life.length);
    expect(parsedOverview.sources).toHaveLength(overview.sources.length);
    expect((await request(mac, "GET", "/live-flow")).status).toBe(404);
    expect((await request(mac, "GET", "/overview/key-unsaved")).status).toBe(
      404
    );
    expect((await putToken(mac)).status).toBe(403);
    for (const [method, path] of closed)
      expect((await request(mac, method, path)).status, path).toBe(403);
    for (const path of [
      "/browser-turn",
      "/sign-in/code",
      "/sign-in/matches",
      "/sign-in/1password",
      "/computer-sign-in/start",
      "/vault/1password/connect",
      "/plugins/propose-action",
      "/host-update",
    ])
      expect((await request(mac, "POST", path)).status, path).toBe(400);
    expect(
      (await request(mac, "GET", "/artifacts/a/revisions/b/preview")).status
    ).toBe(404);
    expect((await request(mac, "GET", "/backup")).status).toBe(200);
    const read = await request(mac, "GET", "/host-update");
    expect([200, 204]).toContain(read.status);
    expect(read.headers.has("Life-Pilot-Build")).toBe(false);
    expect(read.headers.has("Life-Android-Version")).toBe(false);
    const call = (token: string, name: string, args: object) =>
      rpc(token, "tools/call", { name, arguments: args }, {}, http);
    for (const args of [
      { opened: true },
      { siri: true, words: "Hello" },
      { ringing: { isAllowed: true } },
      { confirmVoice: { end: 9, entry: 1, start: 1 } },
      { wakeStart: clock().toISOString(), words: "Hello" },
      { fromNotification: true, words: "Hello" },
    ]) {
      expect((await call(mac, "ask_life", args)).wire.join(" ")).toContain(
        "only his phone"
      );
    }
    const ordinary = await bearer("ordinary", {});
    for (const args of [
      { fromNotification: true, words: "Hello" },
      {
        cancelReason: "spoken_cancelled",
        stop: true,
        wakeStart: clock().toISOString(),
      },
    ]) {
      expect((await call(ordinary, "ask_life", args)).wire.join(" ")).toContain(
        "only his phone"
      );
    }
    const settings = readSettings();
    // What the Mac app sends with every typed ask: refused, no ask from a Mac was ever answered.
    const passed = globalThis.fetch;
    const asks: unknown[] = [];
    const relay = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        async (...args: Parameters<typeof fetch>): Promise<Response> => {
          const request = new Request(...args);
          if (!request.url.endsWith(MAIN_SESSION_PATH)) return passed(request);
          asks.push(await request.json());
          return Response.json({
            answer: { acts: [], entry: 1, kind: "reply", refs: [], text: "Hi" },
            kind: "answer",
          });
        },
        { preconnect: passed.preconnect }
      )
    );
    try {
      setSettings({ agentService: {} });
      const wroteAt = clock().toISOString();
      const asked = await call(mac, "ask_life", {
        phoneChanges: [{ at: wroteAt, key: "microphone", value: "allowed" }],
        words: "Hello",
        wroteAt,
      });
      expect(asked.json).toMatchObject({ result: { isError: false } });
      expect(asks).toMatchObject([{ words: "Hello", wroteAt }]);
      expect(asks[0]).not.toHaveProperty("phoneChanges");
    } finally {
      relay.mockRestore();
      writeSettings(SETTINGS, settings);
    }
    try {
      const change = { changes: [{ key: "phone.androidSyncOn", value: true }] };
      expect(
        (await call(await bearer("ordinary", {}), "change_setting", change))
          .json
      ).toMatchObject({ result: { isError: true } });
      expect((await call(mac, "change_setting", change)).json).toMatchObject({
        result: { isError: false },
      });
      expect(readSettings().phone?.androidSyncOn).toBe(true);
    } finally {
      writeSettings(SETTINGS, settings);
    }
    const confirmation = await submitOwnerRequest(
      OWNER_ASKER,
      faceIdRequestOf("Finish", "Your agent", clock()),
      undefined,
      undefined,
      { verifiesOwner: true }
    );
    const confirm = {
      ref: confirmation.id,
      cardVersion: (await readOpenRequestForOwner(confirmation.id)).cardVersion,
      options: ["confirm"],
    };
    expect(
      (await call(mac, "answer_request_for_owner", confirm)).json
    ).toMatchObject({ result: { isError: true } });
    expect(
      (
        await call(mac, "answer_request_for_owner", {
          ...confirm,
          ownerVerified: true,
        })
      ).json
    ).toMatchObject({ result: { isError: false } });
    const settled = readSubmittedRequestById(confirmation.id, clock());
    if (!settled) throw new Error("Missing confirmation");
    expect(faceIdOutcomeOf(settled, clock())).toMatchObject({
      status: "verified",
      ref: confirmation.id,
    });
    const { id } = await submitOwnerRequest(
      OWNER_ASKER,
      unlockRequestOf("Finish", "Your agent", clock()),
      undefined,
      undefined,
      { verifiesOwner: true }
    );
    const answer = {
      ref: id,
      cardVersion: (await readOpenRequestForOwner(id)).cardVersion,
      ownerVerified: true,
      options: ["unlock"],
    };
    const recorded = readFileSync(OWNER_REQUESTS, "utf8");
    expect(
      (await call(mac, "answer_request_for_owner", answer)).wire.join(" ")
    ).toContain("Only his phone");
    expect(readFileSync(OWNER_REQUESTS, "utf8")).toBe(recorded);
    expect((await readOpenRequestForOwner(id)).cardVersion).toBe(
      answer.cardVersion
    );
    expect(
      (
        await call(
          await bearer("ios", { phone: true }),
          "answer_request_for_owner",
          answer
        )
      ).json
    ).toMatchObject({ result: { isError: false } });
    const stream = await fetch(new URL("/mcp", server.url), {
      method: "POST",
      signal: AbortSignal.timeout(4000),
      headers: {
        authorization: `Bearer ${mac}`,
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        "mcp-method": "events/stream",
        "mcp-name": "message.received",
        "mcp-protocol-version": "2026-07-28",
      },
      body: JSON.stringify({
        id: 7,
        jsonrpc: "2.0",
        method: "events/stream",
        params: {
          _meta: {
            "io.modelcontextprotocol/clientCapabilities": {},
            "io.modelcontextprotocol/clientInfo": {
              name: "Desk",
              version: "1",
            },
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
          },
          arguments: {},
          cursor: null,
          name: "message.received",
        },
      }),
    });
    expect(stream.status).toBe(200);
    const reader = stream.body
      ?.pipeThrough(new TextDecoderStream())
      .getReader();
    if (!reader) throw new Error("missing stream");
    let active = "";
    while (
      !active.includes("notifications/events/active") ||
      !active.endsWith("\n\n")
    ) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error(active);
      active += chunk.value;
    }
    expect(
      (
        await call(mac, "revoke_paired_app", {
          client: "desktop",
          confirmed: true,
        })
      ).json
    ).toMatchObject({ result: { isError: false } });
    expect(await reader.read()).toEqual({ done: true, value: undefined });
    await continueTask(mac, 401);
    expect((await request(mac, "GET", "/status/overview")).status).toBe(401);
    expect((await request(mac, "POST", "/sign-in")).status).toBe(401);
    expect((await request(mac, "GET", "/browser-turn/stream")).status).toBe(
      401
    );
    expect(phoneState()).toEqual(before);
  } finally {
    register.mockRestore();
    clear.mockRestore();
    forgetRingingPhone("ios");
    await server.stop(true);
    link.mockRestore();
    sleep.mockRestore();
    power.mockRestore();
    updateOAuthState(() => previous);
  }
}, 20_000);

test("only the native local port mints a no-store Mac link without a voice secret", async () => {
  const local = createStatusReads(keyRefusal("synthetic"), { port: 12_345 });
  const path = "http://127.0.0.1:12345/mac-app/pair-link";
  const issue = (headers: Record<string, string>) =>
    local.request(path, { method: "POST", headers });
  const auth = { authorization: "Bearer synthetic" };
  expect((await issue({})).status).toBe(401);
  expect(
    (await issue({ ...auth, origin: "http://127.0.0.1:12345" })).status
  ).toBe(403);
  expect((await issue({ ...auth, host: "other.invalid" })).status).toBe(403);
  expect(
    (await publicPortRoutes().request(path, { method: "POST", headers: auth }))
      .status
  ).toBe(404);
  const response = await issue(auth);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const { link } = z.object({ link: z.string() }).parse(await response.json());
  expect([...new URL(link).searchParams.keys()].sort()).toEqual([
    "code",
    "life",
    "mac",
    "macAppProof",
    "relay",
  ]);
});
