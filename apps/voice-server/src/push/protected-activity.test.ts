import { expect, test, setSystemTime, spyOn } from "bun:test";
import { createDecipheriv, generateKeyPairSync } from "node:crypto";
import { inflateRawSync } from "node:zlib";

import {
  activityIdOf,
  apnsPusher,
  type Transport,
} from "@life/push-relay/apns-request";
import {
  LifeActivityState,
  RelayPush,
  SealedActivityPush,
} from "@life/push-relay/push";
import { heyLifeAsk, heyLifeActivityToken } from "@voice/db/schema";
import { z } from "zod";

import { testConfig, testDb } from "../test-support/testing";
import { pusherFor } from "./apns";
import { heyLifeActivities } from "./hey-life-activity";
import { lifeActivityDelivery, lifePairedClientCheck } from "./life-activity";
import { protectedActivitySender } from "./protected-activity";

const start = 1798000000000;
const id = activityIdOf(start);
const phone = "aa".repeat(32);
const activity = "bb".repeat(32);
const endpoint = "http://127.0.0.1:1111";
const relay = "https://synthetic.invalid/push";
const topic = "org.example.synthetic";
const keyOf = (generation: number) => Buffer.alloc(32, generation);

function open({ state }: SealedActivityPush) {
  const { box, generation, event, sequence } = state;
  const bytes = Buffer.from(box, "base64");
  const cipher = createDecipheriv(
    "aes-256-gcm",
    keyOf(generation),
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
      if (url === `${endpoint}/paired-phones/phone`) {
        if (init?.method !== "POST") return Response.json({ paired: true });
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
      registered = false;
      const resumed = lifeActivityDelivery(env.db, sender(), options);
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
      const states = sent.map(open);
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
