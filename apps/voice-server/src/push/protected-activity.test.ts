import { expect, test, setSystemTime, spyOn } from "bun:test";
import { createDecipheriv, generateKeyPairSync } from "node:crypto";
import { inflateRawSync } from "node:zlib";

import type { Transport } from "@life/push-relay/apns-request";
import {
  activityIdOf,
  lifeActivityPushOf,
  apnsRequestOf,
  packedActivityToken,
  apnsPusher,
} from "@life/push-relay/apns-request";
import {
  LifeActivityState,
  RelayPush,
  SealedActivityPush,
} from "@life/push-relay/push";
import { heyLifeAsk, heyLifeActivityToken } from "@voice/db/schema";
import { z } from "zod";

import { testConfig, testDb } from "../../test-support/testing";
import { pusherFor } from "./apns";
import { heyLifeActivities } from "./hey-life-activity";
import { lifeActivityDelivery, lifePairedClientCheck } from "./life-activity";
import { protectedActivitySender, sealActivity } from "./protected-activity";

const start = 1798000000000;
const id = activityIdOf(start);
const phone = "aa".repeat(32);
const activity = "bb".repeat(32);
const endpoint = "http://127.0.0.1:1111";
const relay = "https://synthetic.invalid/push";
const topic = "org.example.synthetic";
const keyOf = (generation: number) => Buffer.alloc(32, generation);

function open({ state }: SealedActivityPush, key?: Buffer) {
  const { box, generation, event, sequence } = state;
  const bytes = Buffer.from(box, "base64");
  const cipher = createDecipheriv(
    "aes-256-gcm",
    key ?? keyOf(generation),
    bytes.subarray(0, 12)
  );
  cipher.setAuthTag(bytes.subarray(-16));
  cipher.setAAD(Buffer.from(`2|${generation}|${event}|${sequence}`));
  return LifeActivityState.parse(
    JSON.parse(
      inflateRawSync(
        Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()])
      ).toString()
    )
  );
}

for (const route of ["direct", "relay"])
  test(`protected activity ${route} rechecks the pending end after a timeout and restart`, async () => {
    const env = testDb();
    const now = start + 22000;
    setSystemTime(new Date(now));
    const privateKey = generateKeyPairSync("ec", {
      namedCurve: "P-256",
    }).privateKey.export({ format: "pem", type: "pkcs8" });
    const config = testConfig(endpoint, {
      LIFE_PAIRED_CHECK_TOKEN: "synthetic-check-token",
      LIFE_PAIRED_CHECK_URL: endpoint,
      APNS_TOPIC: topic,
      PUSH_RELAY_URL: relay,
      ...(route === "direct"
        ? {
            APNS_KEY_ID: "KEY1234567",
            APNS_TEAM_ID: "TEAM123456",
            APNS_PRIVATE_KEY: privateKey,
          }
        : {}),
    });
    const sent: SealedActivityPush[] = [];
    let generation = 6;
    let registered = true;
    let currentHost = true;
    let acceptedSequence = 0;
    const bodies: string[] = [];
    const hosts: string[] = [];
    const apple: Transport = (origin, { body }) => {
      hosts.push(origin);
      bodies.push(body);
      const { aps } = z
        .object({
          aps: z.object({ event: z.string(), "content-state": z.unknown() }),
        })
        .parse(JSON.parse(body));
      sent.push(
        SealedActivityPush.parse({
          event: aps.event,
          kind: "liveActivity",
          priority: 10,
          state: aps["content-state"],
        })
      );
      if (sent.length === 1) {
        generation = 7;
        return Promise.resolve({
          status: 400,
          body: JSON.stringify({ reason: "BadDeviceToken" }),
        });
      }
      if (sent.length === 4) throw new Error("timeout");
      return Promise.resolve({ status: 200, body: "" });
    };
    const forward = apnsPusher(
      {
        environment: "production",
        keyId: "KEY1234567",
        teamId: "TEAM123456",
        privateKey,
      },
      topic,
      apple
    );
    const intercept = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : input.toString();
      if (url === `${endpoint}/paired-phones/status/phone`)
        return currentHost
          ? Response.json({ paired: true })
          : new Response(null, { status: 404 });
      if (
        url === `${endpoint}/paired-phones/phone` &&
        init?.method === "POST"
      ) {
        const request = z
          .object({
            token: z.string(),
            askId: z.string().optional(),
            acceptedGeneration: z.number().optional(),
            sequence: z.number(),
          })
          .parse(await new Request(url, init).json());
        if (
          request.token !== phone &&
          (request.token !== activity || request.askId !== id)
        )
          return new Response(null, { status: 400 });
        if (request.acceptedGeneration === generation)
          acceptedSequence = request.sequence;
        if (request.sequence === acceptedSequence)
          return Response.json({ paired: true, accepted: true });
        return Response.json(
          registered
            ? {
                paired: true,
                generation,
                activityKey: keyOf(generation).toString("base64"),
              }
            : { paired: true }
        );
      }
      if (url !== relay) throw new Error("unexpected request");
      const text = z.string().parse(init?.body);
      bodies.push(text);
      const { push: packet } = z
        .object({ push: RelayPush })
        .parse(JSON.parse(text));
      const answer = await forward(
        packet.kind === "liveActivity" && packet.event === "start"
          ? phone
          : activity,
        packet
      );
      return new Response(answer.body, {
        status: answer.status,
        headers: { "apns-environment": answer.host ?? "" },
      });
    };
    const fetchMock = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(intercept, { preconnect: fetch.preconnect })
    );
    try {
      const sender = () =>
        protectedActivitySender(pusherFor(config, apple), config);
      const options = {
        isClientPaired: lifePairedClientCheck({
          token: "synthetic-check-token",
          url: endpoint,
        }),
        now: () => now,
        retryMs: [],
      };
      const a = heyLifeActivities(env.db, sender(), options);
      await a.tokenStored(phone, undefined, "phone");
      await a.marked({ start, end: start + 2000 }, false, {
        askId: id,
        sourceId: "synthetic-check-token",
      });
      await a.tokenStored(activity, id, "phone");
      await a.told(start, {
        asked: "PRIVATE question",
        phase: { answering: { entry: 12, step: "PRIVATE step" } },
        isEnd: false,
      });
      const result = await a.told(start, {
        asked: "PRIVATE question",
        phase: { answered: { entry: 12, firstLine: "PRIVATE answer" } },
        isEnd: true,
      });
      expect(result.taken).toBe(false);
      expect(sent.map((p) => p.event)).toEqual([
        "start",
        "start",
        "update",
        "end",
      ]);
      const resumed = lifeActivityDelivery(env.db, sender(), options);
      // A host without the current status route cannot authorize delivery or revoke the token.
      currentHost = false;
      expect((await resumed.flush(id)).taken).toBe(false);
      expect(sent).toHaveLength(4);
      currentHost = true;
      registered = false;
      expect((await resumed.flush(id)).taken).toBe(false);
      expect(sent).toHaveLength(4);
      registered = true;
      generation = 8;
      const asks = env.db.select().from(heyLifeAsk).all();
      const tokens = env.db.select().from(heyLifeActivityToken).all();
      expect((await resumed.flush(id)).sent).toBe(true);
      expect((await resumed.flush(id)).sent).toBe(false);
      // Restore only the voice snapshot from before the acknowledged end.
      env.db
        .insert(heyLifeAsk)
        .values(asks)
        .onConflictDoUpdate({
          target: heyLifeAsk.askId,
          set: { isOver: false },
        })
        .run();
      env.db.delete(heyLifeActivityToken).run();
      env.db.insert(heyLifeActivityToken).values(tokens).run();
      const restored = lifeActivityDelivery(env.db, sender(), options);
      expect(await restored.flush(id)).toEqual({
        held: false,
        taken: true,
        sent: false,
      });
      expect(env.db.select().from(heyLifeActivityToken).get()?.sentSeq).toBe(
        asks[0]?.latestSeq
      );
      expect(sent.map((p) => p.state.generation)).toEqual([6, 7, 7, 7, 8]);
      expect(sent[3]?.state.sequence).toBe(sent[4]?.state.sequence);
      expect(sent[3]?.state.box).not.toEqual(sent[4]?.state.box);
      const states = sent.map((item) => open(item));
      expect(states[0]).toEqual(states[1]);
      expect(hosts.slice(0, 2).map((h) => h.includes("sandbox"))).toEqual([
        route === "direct",
        route === "relay",
      ]);
      expect(states[3]).toEqual(states[4]);
      expect(states[4]?.lead).toMatchObject({
        heyLife: {
          state: {
            asked: "PRIVATE question",
            phase: { answered: { entry: 12, firstLine: "PRIVATE answer" } },
          },
        },
      });
      expect(bodies).toHaveLength(route === "relay" ? 10 : 5);
      for (const body of bodies)
        expect(body).not.toMatch(
          /PRIVATE|heyLife|entry|agentCount|activityKey/
        );
    } finally {
      fetchMock.mockRestore();
      setSystemTime();
      env.drop();
    }
  });

test("binding credentials cannot follow a remote or redirected configuration", () => {
  for (const url of [
    "https://synthetic.invalid",
    "http://127.0.0.1:1111@synthetic.invalid",
    "http://127.0.0.1:1111/other",
  ])
    expect(() =>
      testConfig(endpoint, { LIFE_PAIRED_CHECK_URL: url })
    ).toThrow();
});

test("production packets preserve the composed state at both final byte limits", () => {
  const max = Number.MAX_SAFE_INTEGER;
  let seed = 7;
  const words = (length: number) =>
    Array.from({ length }, () => {
      seed = (seed * 7919 + 104729) % 524287;
      return String.fromCharCode(0x1000 + (seed % 50000));
    }).join("");
  const agents = Array.from({ length: 3 }, () => ({
    isSilent: false,
    doing: words(80),
    title: words(80),
    provider: "fixture",
  }));
  const asked = words(300);
  const step = words(300);
  for (const voice of [false, true]) {
    for (const event of ["start", "update", "end"] as const) {
      const compose = (text: string, detail: string) =>
        lifeActivityPushOf({
          ask: { id, ...(voice ? { wake: { start, end: start + 2000 } } : {}) },
          asked: text,
          event,
          now: start + 4000,
          around: { agentCount: 3, agentsLead: false, agents, needs: "faceID" },
          phase:
            event === "end"
              ? { answered: { entry: 12, firstLine: detail } }
              : { answering: { entry: 12, step: detail } },
        });
      let retained = compose(asked, step);
      for (let i = 1; i < asked.length && !retained.state.agents.length; i++)
        retained = compose(asked.slice(i), step);
      expect(retained.state.agents).toHaveLength(3);
      expect(Buffer.byteLength(JSON.stringify(retained.state))).toBeGreaterThan(
        3190
      );
      const escaped = compose("\u0001".repeat(300), "\u0001".repeat(300));
      expect(escaped.state.agents).toHaveLength(0);
      for (const original of [retained, escaped]) {
        const packet = {
          ...sealActivity(original, keyOf(7), max, max),
          environment: "production" as const,
        };
        const wire = SealedActivityPush.parse(packet);
        expect(open(wire, keyOf(7))).toEqual(original.state);
        expect(
          Buffer.byteLength(apnsRequestOf(wire, topic).body)
        ).toBeLessThanOrEqual(4096);
        expect(
          Buffer.byteLength(
            JSON.stringify({
              token: packedActivityToken("a".repeat(512)),
              push: wire,
            })
          )
        ).toBeLessThanOrEqual(4096);
      }
    }
  }
});

test("late and restored tokens can receive only a wordless dismissal after the entry is gone", async () => {
  const calls: SealedActivityPush[] = [];
  const checks: unknown[] = [];
  const intercept = async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = z
      .object({
        entry: z.number(),
        answerDigest: z.string().optional(),
        dismiss: z.boolean().optional(),
        acceptedGeneration: z.number().optional(),
        sequence: z.number(),
      })
      .parse(await new Request(endpoint, init).json());
    checks.push(body);
    if (body.dismiss !== true)
      return Response.json({ paired: true, deleted: true });
    if (body.acceptedGeneration === 7)
      return Response.json({ paired: true, accepted: true });
    return Response.json({
      paired: true,
      activityKey: keyOf(7).toString("base64"),
      generation: 7,
    });
  };
  using mock = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(intercept, { preconnect: fetch.preconnect })
  );
  const sender = protectedActivitySender(
    (_token, packet) => {
      calls.push(SealedActivityPush.parse(packet));
      return Promise.resolve({ status: 200, body: "" });
    },
    { LIFE_PAIRED_CHECK_TOKEN: "fixture", LIFE_PAIRED_CHECK_URL: endpoint }
  );
  for (const sequence of [8, 3]) {
    const env = testDb();
    setSystemTime(new Date(start + 1000));
    try {
      const delivery = lifeActivityDelivery(env.db, sender, {
        retryMs: [],
        isClientPaired: () => Promise.resolve("paired"),
      });
      for (let i = 2; i < sequence; i++)
        await delivery.told(id, start, {
          isEnd: false,
          phase: { answering: { entry: 12, step: "PRIVATE step" } },
        });
      const result = await delivery.told(id, start, {
        asked: "PRIVATE question",
        isEnd: true,
        phase: { answered: { entry: 12, firstLine: "PRIVATE answer" } },
        around: {
          agentsLead: true,
          agentCount: 1,
          agents: [{ isSilent: false, title: "PRIVATE agent" }],
        },
      });
      expect(result).toMatchObject({ held: true, taken: true });
      await delivery.tokenStored(activity, id, "phone");
    } finally {
      setSystemTime();
      env.drop();
    }
  }
  expect(mock).toHaveBeenCalledTimes(6);
  expect(checks[0]).toMatchObject({
    entry: 12,
    sequence: 8,
    answerDigest: new Bun.CryptoHasher("sha256")
      .update("PRIVATE answer")
      .digest("hex"),
  });
  expect(checks[1]).not.toHaveProperty("answerDigest");
  expect(checks[3]).toMatchObject({ entry: 12, sequence: 3 });
  expect(calls).toHaveLength(2);
  for (const packet of calls) {
    expect(packet).toMatchObject({
      event: "end",
      stays: 0,
      state: { sequence: Number.MAX_SAFE_INTEGER },
    });
    const content = open(packet);
    expect(content.agents).toEqual([]);
    expect(JSON.stringify(content)).not.toContain("PRIVATE");
  }
  const [original, restored] = calls.map((item) => open(item));
  expect(restored).toEqual(original);
});
