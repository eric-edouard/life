import { expect, test, setSystemTime, spyOn } from "bun:test";
import { createDecipheriv, generateKeyPairSync } from "node:crypto";
import { inflateRawSync } from "node:zlib";

import { activityIdOf, apnsRequestOf } from "@life/push-relay/apns-request";
import {
  LifeActivityState,
  RelayPush,
  SealedActivityPush,
} from "@life/push-relay/push";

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
    const config = testConfig(endpoint, {
      LIFE_PAIRED_CHECK_TOKEN: "synthetic-check-token",
      LIFE_PAIRED_CHECK_URL: endpoint,
      APNS_TOPIC: topic,
      PUSH_RELAY_URL: relay,
      ...(route === "direct"
        ? {
            APNS_KEY_ID: "KEY1234567",
            APNS_TEAM_ID: "TEAM123456",
            APNS_PRIVATE_KEY: generateKeyPairSync("ec", {
              namedCurve: "P-256",
            }).privateKey.export({ format: "pem", type: "pkcs8" }),
          }
        : {}),
    });
    const sent: SealedActivityPush[] = [];
    let generation = 7;
    let registered = true;
    const bodies: string[] = [];
    const apple = (body: string) => {
      bodies.push(body);
      const aps = JSON.parse(body).aps;
      sent.push(
        SealedActivityPush.parse({
          event: aps.event,
          kind: "liveActivity",
          priority: 10,
          state: aps["content-state"],
        })
      );
      if (sent.length === 3) throw new Error("timeout");
      return { status: 200, body: "" };
    };
    const fetchMock = spyOn(globalThis, "fetch").mockImplementation(
      async (input, init) => {
        const url = String(input);
        if (url === `${endpoint}/paired-phones/phone`) {
          if (init?.method !== "POST") return Response.json({ paired: true });
          const request = await new Request(url, init).json();
          if (
            request.token !== phone &&
            (request.token !== activity || request.askId !== id)
          )
            return new Response(null, { status: 400 });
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
        bodies.push(String(init?.body));
        const packet = RelayPush.parse(JSON.parse(String(init?.body)).push);
        apple(apnsRequestOf(packet, topic).body);
        return new Response("");
      }
    );
    try {
      const sender = () =>
        protectedActivitySender(
          pusherFor(config, (_, request) =>
            Promise.resolve(apple(request.body))
          ),
          config
        );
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
      expect(sent.map((p) => p.event)).toEqual(["start", "update", "end"]);
      registered = false;
      const resumed = lifeActivityDelivery(env.db, sender(), options);
      expect((await resumed.flush(id)).taken).toBe(false);
      expect(sent).toHaveLength(3);
      registered = true;
      generation = 8;
      expect((await resumed.flush(id)).sent).toBe(true);
      expect((await resumed.flush(id)).sent).toBe(false);
      expect(sent.map((p) => p.state.generation)).toEqual([7, 7, 7, 8]);
      expect(sent[2]?.state.sequence).toBe(sent[3]?.state.sequence);
      expect(sent[2]?.state.box).not.toEqual(sent[3]?.state.box);
      const states = sent.map(open);
      expect(states[2]).toEqual(states[3]);
      expect(states[3]?.lead).toMatchObject({
        heyLife: {
          state: {
            asked: "PRIVATE question",
            phase: { answered: { entry: 12, firstLine: "PRIVATE answer" } },
          },
        },
      });
      expect(bodies).toHaveLength(route === "relay" ? 8 : 4);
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
