import { Database } from "bun:sqlite";
import { beforeEach, onTestFinished, expect, spyOn, test } from "bun:test";
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  existsSync,
  readFileSync,
  mkdirSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";

import { Hono } from "hono";
import { z } from "zod";

import { SCHEMA } from "../../agent-service-reads/agent-service-schema";
import { clock, DAY } from "../../core/clock";
import { sha256Hex } from "../../core/hash";
import { AGENT_SERVICE_STORE } from "../../core/paths";
import { same, SECRET_DIRS, writePrivate } from "../../core/secret";
import { LOCAL_PORT, text } from "../connector/connector-http";
import { keyRefusal } from "../connector/local-key";
import * as macLink from "../connector/mac-link";
import {
  pair,
  readOAuthState,
  updateOAuthState,
} from "../connector/oauth-store";
import { isBeforeWriteBoundary } from "../updates/recovery-handshake";
import vector from "./activity-direct.fixture.json";
import type { Admitted } from "./auth";
import { liveActivityRoutes } from "./live-activity-routes";
import { publicPortRoutes } from "./server";
import { createStatusReads } from "./status-reads";

const TOKEN = "ab".repeat(32);
const ASK_ID = "11111111-2222-4333-8444-555555555555";

const KEY = Buffer.alloc(32, 1).toString("base64");
const REGISTER = { activityKey: KEY, generation: 7, token: TOKEN };
const clients = ["phone-client-1", "phone-client-2"];

beforeEach(() => {
  const previous = readOAuthState();
  const link = spyOn(macLink, "isOverMacLink").mockReturnValue(true);
  onTestFinished(() => {
    link.mockRestore();
    updateOAuthState(() => previous);
  });
  updateOAuthState(() => ({
    clients: Object.fromEntries(
      clients.map((id) => [id, { phone: true, name: id, redirects: [] }])
    ),
    refresh: Object.fromEntries(
      clients.map((id) => [
        id,
        { client: id, expires: clock().getTime() + DAY },
      ])
    ),
  }));
});

function mountLiveActivity(
  auth: {
    clientId: string;
    extra?: { agent?: string; macApp?: true; phone?: true; pairingId?: string };
  },
  register: Parameters<typeof liveActivityRoutes>[0],
  clear?: Parameters<typeof liveActivityRoutes>[1]
) {
  return new Hono<Admitted>()
    .use("*", async (c, next) => {
      c.set("auth", {
        clientId: auth.clientId,
        extra: auth.extra,
        scopes: ["life:read"],
        token: "test",
      });
      return await next();
    })
    .route("/", liveActivityRoutes(register, clear));
}

test("publicPortRoutes assembles cleanly with /live-activity-token admitted in PUBLIC_PORT_ROUTES", () => {
  const routes = publicPortRoutes(undefined);
  expect(routes).toBeDefined();
});

test("PUT /live-activity-token accepts only paired phone tokens, derives clientId from JWT, and rejects clientId in body", async () => {
  const seen: { askId?: string; clientId: string; token: string }[] = [];
  const register = (input: {
    askId?: string;
    clientId: string;
    token: string;
  }) => {
    seen.push(input);
    return Promise.resolve(true);
  };

  // Non-phone OAuth client gets 403.
  const desktopApp = mountLiveActivity({ clientId: "desktop-app" }, register);
  const asDesktop = await desktopApp.request("/live-activity-token", {
    body: JSON.stringify(REGISTER),
    headers: { "content-type": "application/json" },
    method: "PUT",
  });
  expect(asDesktop.status).toBe(403);
  expect(seen).toEqual([]);

  // Paired phone OAuth client derives clientId strictly from verified auth context.
  const phoneApp = mountLiveActivity(
    { clientId: "phone-client-1", extra: { phone: true } },
    register
  );
  const withBodyClient = await phoneApp.request("/live-activity-token", {
    body: JSON.stringify({ ...REGISTER, clientId: "spoofed" }),
    headers: { "content-type": "application/json" },
    method: "PUT",
  });
  expect(withBodyClient.status).toBe(400);

  const ok = await phoneApp.request("/live-activity-token", {
    body: JSON.stringify({ ...REGISTER, askId: ASK_ID }),
    headers: { "content-type": "application/json" },
    method: "PUT",
  });
  expect(ok.status).toBe(200);
  expect(await ok.json()).toEqual({ stored: true });
  expect(seen).toEqual([
    { askId: ASK_ID, clientId: "phone-client-1", token: TOKEN },
  ]);
});

test("DELETE /live-activity-token clears only the authenticated paired phone's tokens and refuses non-phone callers", async () => {
  const cleared: (string | undefined)[] = [];
  const register = () => Promise.resolve(true);
  const clear = (clientId?: string) => {
    cleared.push(clientId);
    return Promise.resolve(true);
  };

  for (const refused of [
    { clientId: "ordinary-assistant" },
    { clientId: "mac-app", extra: { macApp: true as const } },
    { clientId: "paired-agent", extra: { agent: "worker" } },
  ]) {
    const res = await mountLiveActivity(refused, register, clear).request(
      "/live-activity-token",
      { method: "DELETE", body: JSON.stringify({ generation: 7 }) }
    );
    expect(res.status).toBe(403);
  }
  expect(cleared).toEqual([]);

  const ok = await mountLiveActivity(
    { clientId: "phone-client-2", extra: { phone: true } },
    register,
    clear
  ).request("/live-activity-token", {
    method: "DELETE",
    body: JSON.stringify({ generation: 7 }),
  });
  expect(ok.status).toBe(200);
  expect(await ok.json()).toEqual({ cleared: true });
  expect(cleared).toEqual(["phone-client-2"]);

  const down = await mountLiveActivity(
    { clientId: "phone-client-2", extra: { phone: true } },
    register,
    () => Promise.resolve(false)
  ).request("/live-activity-token", {
    method: "DELETE",
    body: JSON.stringify({ generation: 7 }),
  });
  expect(down.status).toBe(502);
});

test("GET /paired-phones/status/:clientId enforces loopback host, no Origin, and dedicated pairedPhoneCheckToken disjoint from localKey", async () => {
  const paired = new Set(["phone-a"]);
  const localSecret = "local-key-secret-value";
  const checkSecret = "paired-phone-check-secret";
  const app = createStatusReads(
    keyRefusal(localSecret),
    LOCAL_PORT,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    {
      isPaired: (id) => paired.has(id),
      refusal: (req) => {
        const given =
          req.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
        return Promise.resolve(
          same(given, checkSecret) ? null : text("local only", 401)
        );
      },
    }
  );
  const url = (path: string) => `http://127.0.0.1:${LOCAL_PORT}${path}`;

  // The old writer must hold its work even with valid credentials and a paired phone.
  const retired = await app.request(url("/paired-phones/phone-a"), {
    headers: {
      authorization: `Bearer ${checkSecret}`,
      host: `127.0.0.1:${LOCAL_PORT}`,
    },
  });
  expect(retired.status).not.toBe(200);

  // Dedicated token reads paired status.
  const resA = await app.request(url("/paired-phones/status/phone-a"), {
    headers: {
      authorization: `Bearer ${checkSecret}`,
      host: `127.0.0.1:${LOCAL_PORT}`,
    },
  });
  expect(resA.status).toBe(200);
  expect(await resA.json()).toEqual({ paired: true });

  const resRevoked = await app.request(
    url("/paired-phones/status/phone-gone"),
    {
      headers: {
        authorization: `Bearer ${checkSecret}`,
        host: `127.0.0.1:${LOCAL_PORT}`,
      },
    }
  );
  expect(resRevoked.status).toBe(200);
  expect(await resRevoked.json()).toEqual({ paired: false });

  // localKey cannot open /paired-phones/status/:clientId; pairedPhoneCheckToken cannot open /status/integrations.
  expect(
    (
      await app.request(url("/paired-phones/status/phone-a"), {
        headers: {
          authorization: `Bearer ${localSecret}`,
          host: `127.0.0.1:${LOCAL_PORT}`,
        },
      })
    ).status
  ).toBe(401);
  expect(
    (
      await app.request(url("/status/integrations"), {
        headers: {
          authorization: `Bearer ${checkSecret}`,
          host: `127.0.0.1:${LOCAL_PORT}`,
        },
      })
    ).status
  ).toBe(401);

  // Browser Origin and non-loopback Host are refused with 403.
  expect(
    (
      await app.request(url("/paired-phones/status/phone-a"), {
        headers: {
          authorization: `Bearer ${checkSecret}`,
          host: `127.0.0.1:${LOCAL_PORT}`,
          origin: "https://evil.example",
        },
      })
    ).status
  ).toBe(403);
  expect(
    (
      await app.request(url("/paired-phones/status/phone-a"), {
        headers: {
          authorization: `Bearer ${checkSecret}`,
          host: "evil.example",
        },
      })
    ).status
  ).toBe(403);
});

function activityChecks(before?: () => boolean) {
  const secret = "paired-test";
  const host = `127.0.0.1:${LOCAL_PORT}`;
  const local = () =>
    createStatusReads(
      keyRefusal("unrelated"),
      LOCAL_PORT,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { refusal: keyRefusal(secret) },
      before
    );
  const askedAt = clock().getTime();
  const inspect = (
    id: string,
    target: object,
    headers: Record<string, string> = {}
  ) =>
    local().request(`http://${host}/paired-phones/${id}`, {
      method: "POST",
      headers: {
        host,
        authorization: `Bearer ${secret}`,
        "content-type": "application/json",
        ...headers,
      },
      body: JSON.stringify({
        askedAt,
        askId: ASK_ID,
        event: "askId" in target ? "update" : "start",
        sequence: "askId" in target ? 2 : 1,
        digest: sha256Hex("synthetic"),
        ...target,
      }),
    });
  const id = "phone-client-1";
  return { secret, host, local, askedAt, inspect, id };
}

test("activity receipts and dismissals wait for the recovery watcher to acknowledge the changed shape", async () => {
  const state = mkdtempSync(join(tmpdir(), "activity-update-"));
  onTestFinished(() => rmSync(state, { recursive: true, force: true }));
  const root = join(state, "host-update");
  const attempt = "11111111-2222-4333-8444-777777777777";
  mkdirSync(join(root, attempt), { recursive: true });
  writeFileSync(
    join(root, "transaction.json"),
    JSON.stringify({
      id: attempt,
      phase: "preflight",
      recoveryProtocol: 2,
      shape: "old",
      target: "next",
      targetShape: "new",
    })
  );
  const { inspect, id, local, host, secret } = activityChecks(() =>
    isBeforeWriteBoundary("next", state)
  );
  const app = mountLiveActivity({ clientId: id, extra: { phone: true } }, () =>
    Promise.resolve(true)
  );
  expect(
    (
      await app.request("/live-activity-token", {
        method: "PUT",
        body: JSON.stringify(REGISTER),
        headers: { "content-type": "application/json" },
      })
    ).status
  ).toBe(200);
  const path = join(SECRET_DIRS.activityBindings, sha256Hex(id));
  const dismissed = join(SECRET_DIRS.activityBindings, "dismissed");
  const deletion = () =>
    existsSync(dismissed) ? readFileSync(dismissed, "utf8") : undefined;
  const before = readFileSync(path, "utf8");
  const prior = deletion();
  const claim = () =>
    inspect(id, { token: TOKEN, askId: attempt, event: "start", sequence: 1 });
  const dismiss = () =>
    local().request(`http://${host}/paired-phones/dismiss/${attempt}`, {
      method: "POST",
      headers: { host, authorization: `Bearer ${secret}` },
    });
  expect((await claim()).status).toBe(503);
  expect((await dismiss()).status).toBe(503);
  expect(readFileSync(path, "utf8")).toBe(before);
  expect(deletion()).toBe(prior);
  writeFileSync(
    join(root, attempt, "write-boundary.ack"),
    JSON.stringify(attempt)
  );
  expect(await (await claim()).json()).toMatchObject({ activityKey: KEY });
  expect(readFileSync(path, "utf8")).not.toBe(before);
  expect((await dismiss()).status).toBe(204);
  expect(deletion()).not.toBe(prior);
});

test("late delivery checks the original and shared answer after the activity cursor closed", async () => {
  const { inspect, id } = activityChecks();
  mkdirSync(dirname(AGENT_SERVICE_STORE), { recursive: true });
  const db = new Database(AGENT_SERVICE_STORE, { create: true, strict: true });
  onTestFinished(() => db.close());
  db.run(SCHEMA);
  const at = clock().toISOString();
  const entry = (n: number, turn: string, answer: string) =>
    db.run(
      "insert into thread_entry (id,asked_at,answered_at,words,answer,turn_id) values(?,?,?,?,?,?)",
      [n, at, at, "Question", answer, turn]
    );
  entry(91, "shared", "**Synthetic** answer");
  entry(92, "shared", "");
  entry(93, "single", "Synthetic answer");
  const app = mountLiveActivity({ clientId: id, extra: { phone: true } }, () =>
    Promise.resolve(true)
  );
  const register = async (n: number) => {
    const askId = `11111111-2222-4333-8444-5555555555${n}`;
    const response = await app.request("/live-activity-token", {
      method: "PUT",
      body: JSON.stringify({ ...REGISTER, askId }),
      headers: { "content-type": "application/json" },
    });
    expect(response.status).toBe(200);
    return async (): Promise<unknown> =>
      await (
        await inspect(id, {
          askId,
          token: TOKEN,
          entry: n,
          event: "end",
          answerDigest: sha256Hex("Synthetic answer"),
        })
      ).json();
  };
  const shared = await register(92);
  const single = await register(93);
  const authorized = { paired: true, activityKey: KEY, generation: 7 };
  expect(await shared()).toEqual(authorized);
  expect(await single()).toEqual(authorized);
  db.run("update thread_entry set deleted_at=?,answer=null where id=91", [at]);
  entry(94, "shared", "Different visible answer");
  expect(await shared()).toEqual({ paired: true, deleted: true });
  expect(await single()).toEqual(authorized);
  db.run("update thread_entry set deleted_at=? where id=93", [at]);
  expect(await single()).toEqual({ paired: true, deleted: true });
});

test("only the current grant and destination authorize dispatch across retry, rotation, disable, and revocation", async () => {
  const { secret, host, local, askedAt, inspect, id } = activityChecks();
  let reachable = false;
  const seen: object[] = [];
  let clears = 0;
  const app = mountLiveActivity(
    { clientId: id, extra: { phone: true } },
    (data) => {
      seen.push(data);
      return Promise.resolve(reachable);
    },
    () => {
      clears++;
      return Promise.resolve(true);
    }
  );
  const send = (data: object, method = "PUT") =>
    app.request("/live-activity-token", {
      method,
      body: JSON.stringify(data),
      headers: { "content-type": "application/json" },
    });
  const target = { token: TOKEN };
  const link = spyOn(macLink, "isOverMacLink").mockReturnValue(false);
  expect((await send(REGISTER)).status).toBe(403);
  link.mockReturnValue(true);
  for (const invalid of [
    target,
    { ...REGISTER, generation: 0 },
    { ...REGISTER, activityKey: Buffer.alloc(33).toString("base64") },
  ]) {
    expect((await send(invalid)).status).toBe(400);
  }
  expect(seen).toHaveLength(0);
  expect((await send(REGISTER)).status).toBe(502);
  reachable = true;
  expect((await send(REGISTER)).status).toBe(200);
  expect(seen).toEqual([
    { clientId: id, token: TOKEN },
    { clientId: id, token: TOKEN },
  ]);
  const path = join(SECRET_DIRS.activityBindings, sha256Hex(id));
  expect(readFileSync(path, "utf8")).not.toContain(TOKEN);
  const read = async (data: object = target): Promise<unknown> =>
    await (await inspect(id, data)).json();
  const first = { activityKey: KEY, generation: 7, paired: true };
  expect(await read()).toEqual(first);
  const original = readFileSync(path, "utf8");
  writePrivate(path, original.slice(0, -1));
  const corrupt = await inspect(id, target);
  expect(corrupt.status).toBe(503);
  expect(await corrupt.text()).not.toContain(KEY);
  expect((await send(REGISTER)).status).toBe(502);
  expect(seen).toHaveLength(2);
  writePrivate(path, original);
  expect((await inspect(id, target)).headers.get("cache-control")).toBe(
    "no-store"
  );
  expect(
    (await inspect(id, target, { authorization: "Bearer unrelated" })).status
  ).toBe(401);
  expect(
    (await inspect(id, target, { origin: "https://example.invalid" })).status
  ).toBe(403);
  expect((await inspect(id, target, { host: "example.invalid" })).status).toBe(
    403
  );
  expect(await (await inspect("phone-client-2", target)).json()).toEqual({
    paired: true,
  });
  expect(await read({ ...target, askId: ASK_ID })).toEqual({ paired: true });
  const activity = { token: "cd".repeat(32), askId: ASK_ID };
  expect((await send({ ...REGISTER, ...activity })).status).toBe(200);
  expect(await read(activity)).toEqual(first);
  const updated = { ...activity, token: "ed".repeat(32) };
  expect((await send({ ...REGISTER, ...updated })).status).toBe(200);
  expect((await send({ ...REGISTER, ...activity })).status).toBe(409);
  expect(await read(activity)).toEqual({ paired: true, retired: true });
  expect(await read(updated)).toEqual(first);
  expect(await read({ ...activity, acceptedGeneration: 7 })).toEqual({
    paired: true,
    retired: true,
  });
  expect(await read(updated)).toEqual(first);
  expect(await read({ ...updated, acceptedGeneration: 7 })).toEqual({
    paired: true,
    accepted: true,
  });
  expect(await read(updated)).toEqual({ paired: true, accepted: true });
  expect(await read({ ...updated, digest: sha256Hex("different") })).toEqual({
    paired: true,
  });
  expect(await read({ ...updated, sequence: 1 })).toEqual({ paired: true });
  expect(await read({ ...updated, askedAt: askedAt - DAY })).toEqual({
    paired: true,
  });
  expect(await read({ token: activity.token })).toEqual({
    paired: true,
    retired: true,
  });
  const rotated = {
    ...REGISTER,
    generation: 8,
    activityKey: Buffer.alloc(32, 2).toString("base64"),
  };
  expect((await send(rotated)).status).toBe(200);
  expect(await read(activity)).toEqual({ paired: true });
  expect((await send({ ...rotated, ...updated })).status).toBe(200);
  expect(await read({ ...updated, acceptedGeneration: 7 })).toEqual({
    paired: true,
  });
  const fresh = {
    paired: true,
    generation: 8,
    activityKey: rotated.activityKey,
  };
  expect(await read(updated)).toEqual(fresh);
  expect(await read({ ...updated, sequence: 3, event: "end" })).toEqual(fresh);
  expect(await read({ ...updated, sequence: 4 })).toEqual({ paired: true });
  const dismiss = (askId: string, credential = secret) =>
    local().request(`http://${host}/paired-phones/dismiss/${askId}`, {
      method: "POST",
      headers: { host, authorization: `Bearer ${credential}` },
    });
  const end = { ...updated, sequence: 3, event: "end" };
  const removal = {
    ...end,
    dismiss: true,
    sequence: Number.MAX_SAFE_INTEGER,
    digest: sha256Hex("empty"),
  };
  expect((await dismiss(ASK_ID, "wrong")).status).toBe(401);
  expect(await read(removal)).toEqual({ paired: true });
  expect(await read(end)).toEqual(fresh);
  expect((await dismiss(ASK_ID)).status).toBe(204);
  expect(await read(end)).toEqual({ paired: true, deleted: true });
  expect(await read(removal)).toEqual(fresh);
  expect(await read({ ...removal, acceptedGeneration: 8 })).toEqual({
    paired: true,
    accepted: true,
  });
  expect(await read(removal)).toEqual({
    paired: true,
    accepted: true,
  });
  const replacement = { ...updated, token: "fa".repeat(32) };
  expect((await send({ ...rotated, ...replacement })).status).toBe(200);
  expect(await read({ ...end, ...replacement })).toEqual({
    paired: true,
    deleted: true,
  });
  expect(await read({ ...removal, ...replacement })).toEqual(fresh);
  const older = { ...updated, askId: "11111111-2222-4333-8444-555555555557" };
  expect((await send({ ...rotated, ...older })).status).toBe(200);
  expect(await read({ ...older, sequence: 8 })).toEqual(fresh);
  expect((await dismiss(older.askId)).status).toBe(204);
  expect(await read({ ...older, sequence: 3 })).toEqual({
    paired: true,
    deleted: true,
  });
  expect(await read({ ...removal, ...older })).toEqual(fresh);
  const absent = "11111111-2222-4333-8444-555555555556";
  expect((await dismiss(absent)).status).toBe(204);
  const late = { ...updated, askId: absent };
  expect((await send({ ...rotated, ...late })).status).toBe(200);
  expect(await read(late)).toEqual({ paired: true, deleted: true });
  expect(await read({ ...removal, askId: absent })).toEqual(fresh);
  expect((await send(REGISTER)).status).toBe(409);
  expect((await send({ ...REGISTER, generation: 8 })).status).toBe(409);
  expect((await send({ generation: 7 }, "DELETE")).status).toBe(200);
  expect(clears).toBe(0);
  expect(await read()).toEqual({ paired: true, deleted: true }); // A restored start cannot follow the terminal end.
  expect((await send({ generation: 9 }, "DELETE")).status).toBe(200);
  expect(clears).toBe(1);
  expect(await read()).toEqual({ paired: true });
  expect((await send({ ...rotated, generation: 9 })).status).toBe(409);
  expect((await send({ ...rotated, generation: 10 })).status).toBe(200);
  updateOAuthState((s) => ({
    ...s,
    grants: { [id]: { id: "repaired", codeExpires: 0 } },
    refresh: {
      r: {
        client: id,
        expires: clock().getTime() + DAY,
        pairingId: "repaired",
      },
    },
  }));
  expect(await read()).toEqual({ paired: true });
  expect(existsSync(path)).toBe(false);
  expect((await send(REGISTER)).status).toBe(403);
  updateOAuthState(() => ({ clients: {}, refresh: {} }));
  expect(existsSync(path)).toBe(false);
  expect(await read()).toEqual({ paired: false });
  expect((await send(REGISTER)).status).toBe(403);
});

test("revocation during registration removes the key before voice acknowledges and refuses queued writes", async () => {
  const clientId = "phone-client-1";
  const { promise, resolve } = Promise.withResolvers<boolean>();
  const entered = Promise.withResolvers<void>();
  let attempts = 0;
  const app = mountLiveActivity({ clientId, extra: { phone: true } }, () => {
    attempts++;
    entered.resolve();
    return promise;
  });
  const put = () =>
    app.request("/live-activity-token", {
      method: "PUT",
      body: JSON.stringify(REGISTER),
      headers: { "content-type": "application/json" },
    });
  const first = put();
  await entered.promise;
  const second = put();
  const path = join(SECRET_DIRS.activityBindings, sha256Hex(clientId));
  expect(existsSync(path)).toBe(true);
  updateOAuthState(() => ({ clients: {}, refresh: {} }));
  expect(existsSync(path)).toBe(false);
  resolve(true);
  await first;
  expect((await second).status).toBe(403);
  expect(attempts).toBe(1);
  expect(existsSync(path)).toBe(false);
});

test("direct enrollment requires the QR grant, authenticates replies and never replays across disable and renewal", async () => {
  const { origin, clientId, activityProof, box, counter } = vector;
  spyOn(macLink, "isOverMacLink").mockReturnValue(false);
  pair(undefined, undefined, "synthetic-phone-proof", undefined, undefined, {
    origin,
    activityProof,
  });
  const pairingId = readOAuthState().pairing?.id;
  if (pairingId === undefined) throw new Error("no QR grant");
  updateOAuthState((s) => ({
    ...s,
    pairing: undefined,
    grants: { [clientId]: { id: pairingId, codeExpires: 0 } },
    refresh: {
      r: { client: clientId, pairingId, expires: clock().getTime() + DAY },
    },
  }));
  const seen: object[] = [];
  let available = true;
  const send = (payload: object, method = "PUT") =>
    mountLiveActivity(
      { clientId, extra: { phone: true, pairingId } },
      (data) => {
        seen.push(data);
        return Promise.resolve(available);
      },
      (id) => {
        seen.push({ clear: id });
        return Promise.resolve(true);
      }
    ).request("/live-activity-token", {
      method,
      body: JSON.stringify(payload),
    });
  const key = await crypto.subtle.importKey(
    "raw",
    Buffer.from(activityProof, "base64url"),
    "AES-GCM",
    false,
    ["encrypt", "decrypt"]
  );
  const aad = (method: string, n: number, ...reply: (string | number)[]) =>
    Buffer.from(
      JSON.stringify(["activity-v1", method, origin, clientId, n, ...reply])
    );
  const seal = async (
    n: number,
    method: string,
    body: object,
    additionalData = aad(method, n)
  ) => {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData },
      key,
      Buffer.from(JSON.stringify(body))
    );
    return {
      counter: n,
      box: Buffer.concat([iv, Buffer.from(data)]).toString("base64"),
    };
  };
  const open = async (
    response: Response,
    request: { box: string; counter: number },
    method = "PUT"
  ) => {
    const body = z
      .strictObject({ box: z.base64() })
      .parse(await response.json());
    const bytes = Buffer.from(body.box, "base64");
    const plain = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: bytes.subarray(0, 12),
        additionalData: aad(
          method,
          request.counter,
          request.box,
          response.status
        ),
      },
      key,
      bytes.subarray(12)
    );
    return JSON.parse(Buffer.from(plain).toString()) as unknown;
  };
  const original = { counter, box };
  for (const bad of [
    await seal(
      1,
      "PUT",
      REGISTER,
      Buffer.from(
        JSON.stringify(["activity-v1", "PUT", origin, "another-phone", 1])
      )
    ),
    await seal(
      1,
      "PUT",
      REGISTER,
      Buffer.from(
        JSON.stringify(["activity-v1", "PUT", `${origin}/`, clientId, 1])
      )
    ),
    REGISTER,
    { counter: 2, box },
    { counter, box: `Z${box.slice(1)}` },
    { counter, box, ...REGISTER },
  ]) {
    expect((await send(bad)).status).toBe(403);
  }
  expect((await send(original, "DELETE")).status).toBe(403);
  expect(seen).toHaveLength(0);
  const responses = await Promise.all([send(original), send(original)]);
  expect(responses.map((r) => r.status).toSorted((a, b) => a - b)).toEqual([
    200, 403,
  ]);
  const stored = responses.find((r) => r.status === 200);
  if (!stored) throw new Error("no successful registration");
  await expect(
    open(stored.clone(), { counter, box: vector.replyBox })
  ).rejects.toThrow();
  expect(await open(stored, original)).toEqual({ stored: true });
  expect(await open(Response.json({ box: vector.replyBox }), original)).toEqual(
    { stored: true }
  );
  expect(seen).toEqual([{ clientId, token: TOKEN }]);
  const clear = await seal(2, "DELETE", { generation: 8 });
  expect(await open(await send(clear, "DELETE"), clear, "DELETE")).toEqual({
    cleared: true,
  });
  expect((await send(original)).status).toBe(403);
  const stale = await seal(3, "PUT", REGISTER);
  const conflict = await send(stale);
  expect(conflict.status).toBe(409);
  expect(await open(conflict, stale)).toEqual({ generation: 8 });
  available = false;
  const next = { ...REGISTER, generation: 9 };
  const lost = await seal(4, "PUT", next);
  const failed = await send(lost);
  expect(failed.status).toBe(502);
  expect(await open(failed, lost)).toEqual({});
  available = true;
  expect((await send(lost)).status).toBe(403);
  const retry = await seal(5, "PUT", next);
  expect(await open(await send(retry), retry)).toEqual({ stored: true });
  expect((await send(clear, "DELETE")).status).toBe(403);
  expect(seen).toHaveLength(4);
  updateOAuthState(() => ({ clients: {}, refresh: {} }));
  expect((await send(await seal(6, "PUT", next))).status).toBe(403);
});
