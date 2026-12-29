// Offline experiment only. Neither the relay nor a shipping phone accepts this wire.
import { expect, test } from "bun:test";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { deflateRawSync, inflateRawSync } from "node:zlib";

import { z } from "zod";

import { apnsRequestOf, lifeActivityPushOf } from "./apns-request";
import { LifeActivityPush, LifeActivityState, RelayPush } from "./push";

function reportMeasurement(values: Record<string, unknown>) {
  if (process.env.LIFE_ACTIVITY_MEASURE === "1") {
    process.stdout.write(JSON.stringify(values) + "\n");
  }
}

const envelope = z
  .object({
    v: z.literal(1),
    generation: z.int().positive(),
    event: LifeActivityPush.shape.event,
    sequence: z.int().positive(),
    box: z.base64().min(40).max(4096),
  })
  .strict();
type Envelope = z.infer<typeof envelope>;
const aad = ({ v, generation, event, sequence }: Omit<Envelope, "box">) =>
  Buffer.from([v, generation, event, sequence].join("|"));
const pair = (generation = 1) => ({ generation, key: randomBytes(32) });
type Pair = ReturnType<typeof pair>;
function seal(
  push: LifeActivityPush,
  device: Pair,
  sequence: number,
  compact = false
) {
  const header = {
    v: 1 as const,
    generation: device.generation,
    event: push.event,
    sequence,
  };
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", device.key, nonce);
  cipher.setAAD(aad(header));
  const raw = Buffer.from(JSON.stringify(push.state));
  const box = Buffer.concat([
    nonce,
    cipher.update(compact ? deflateRawSync(raw) : raw),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return { ...header, box: box.toString("base64") };
}

// A single activity's in-memory acceptance check, separate from repeat rendering.
function receiver(id: string, compact = false) {
  let last = 0;
  return (raw: unknown, device: Pair | null) => {
    const packet = envelope.parse(raw);
    if (
      !device ||
      packet.generation !== device.generation ||
      packet.sequence <= last
    ) {
      throw new Error("unavailable or stale");
    }
    const bytes = Buffer.from(packet.box, "base64");
    const cipher = createDecipheriv(
      "aes-256-gcm",
      device.key,
      bytes.subarray(0, 12)
    );
    cipher.setAAD(aad(packet));
    cipher.setAuthTag(bytes.subarray(-16));
    const clear = Buffer.concat([
      cipher.update(bytes.subarray(12, -16)),
      cipher.final(),
    ]);
    const state = LifeActivityState.parse(
      JSON.parse(
        (compact
          ? inflateRawSync(clear, { maxOutputLength: 4096 })
          : clear
        ).toString()
      )
    );
    if (state.id !== id) {
      throw new Error("wrong activity");
    }
    last = packet.sequence;
    return state;
  };
}

const id = "0b8f6a52-5d0e-4c1a-9e1f-1c3a2b4d5e6f";
const now = 1798000000000;
function sample(
  event: LifeActivityPush["event"],
  voice: boolean,
  words = "Private synthetic text"
) {
  return LifeActivityPush.parse(
    lifeActivityPushOf({
      ask: { id, ...(voice ? { wake: { start: now, end: now + 2000 } } : {}) },
      asked: words,
      now,
      event,
      around: {
        agentCount: 3,
        agentsLead: false,
        needs: "faceID",
        agents: Array.from({ length: 3 }, () => ({
          isSilent: false,
          doing: words.slice(0, 80),
          title: words.slice(0, 80),
          provider: "fixture",
        })),
      },
      phase:
        event === "end"
          ? { answered: { entry: 1, firstLine: words } }
          : { answering: { entry: 1, step: words } },
    })
  );
}
const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
function measure(push: LifeActivityPush, packet: Envelope, length: number) {
  const token = "a".repeat(length);
  const body = z
    .object({ aps: z.record(z.string(), z.unknown()) })
    .passthrough()
    .parse(JSON.parse(apnsRequestOf(push, "example.test").body));
  const relay = { token, push: { ...push, state: packet } };
  const token64 = Buffer.from(token, "hex").toString("base64");
  expect(Buffer.from(token64, "base64").toString("hex")).toBe(token);
  const apple = { aps: { ...body.aps, "content-state": packet } };
  for (const payload of [apple, relay]) {
    expect(JSON.stringify(payload)).not.toContain("Private synthetic text");
    expect(JSON.stringify(payload)).not.toContain("fixture");
    expect(JSON.stringify(payload)).not.toContain(id);
  }
  expect(RelayPush.safeParse(relay.push).success).toBe(false);
  return {
    before: [size({ token, push }), size(body)],
    packedRelay: size({ token64, push: relay.push }),
    after: [size(relay), size(apple)],
  };
}

test("the public CryptoKit vector opens with the same authenticated header", () => {
  const box = readFileSync(
    new URL("../../fixtures/wire/activity-test-vector.txt", import.meta.url),
    "utf8"
  ).trim();
  const state = receiver(id)(
    { v: 1, generation: 7, event: "end", sequence: 3, box },
    { generation: 7, key: Buffer.alloc(32, 2) }
  );
  expect(state.lead).toEqual({
    asked: {
      state: {
        asked: "Book the bike in",
        phase: { answered: { entry: 4128, firstLine: "Booked for Friday." } },
      },
    },
  });
});

test("voice and typed lifecycle preserve every field and measure both bodies", () => {
  for (const voice of [true, false]) {
    const device = pair();
    const open = receiver(id);
    let sequence = 0;
    for (const event of ["start", "update", "end"] as const) {
      const push = sample(event, voice);
      const packet = seal(push, device, ++sequence);
      expect(open(packet, device)).toEqual(push.state);
      const result = measure(push, packet, 512);
      expect(Math.max(...result.after)).toBeLessThanOrEqual(4096);
      reportMeasurement({ voice, event, ...result });
    }
  }
});

test("parity blocker: a valid multibyte state fits today but exceeds both encrypted budgets", () => {
  const push = sample("start", false, "界".repeat(220));
  const result = measure(push, seal(push, pair(), 1), 512);
  reportMeasurement(result);
  expect(Math.max(...result.before)).toBeLessThanOrEqual(4096);
  expect(Math.min(...result.after)).toBeGreaterThan(4096);
});

test("untrusted and stale input never advances acceptance or falls back to words", () => {
  const device = pair();
  const push = sample("update", true);
  const packet = seal(push, device, 2);
  const open = receiver(id);
  expect(seal(push, device, 2).box).not.toBe(packet.box);
  for (const bad of [
    { extra: true },
    { v: 2 },
    { sequence: 3 },
    { generation: 2 },
    { event: "end" },
    { box: "!" },
    { box: (packet.box.startsWith("A") ? "B" : "A") + packet.box.slice(1) },
  ]) {
    expect(() => open({ ...packet, ...bad }, device)).toThrow();
  }
  expect(() => open(push.state, device)).toThrow();
  expect(() => open(packet, null)).toThrow();
  expect(() => open(packet, pair())).toThrow();
  expect(() => receiver("different")(packet, device)).toThrow();
  expect(open(packet, device)).toEqual(push.state);
  expect(() => open(packet, device)).toThrow();
  expect(() => open(seal(push, device, 1), device)).toThrow();
  const next = pair(2);
  expect(() => open(seal(push, device, 3), next)).toThrow();
  expect(open(seal(push, next, 3), next)).toEqual(push.state);
});

// Compare a separate, fixed-codec experiment. No codec negotiation or decoding before authentication.
test("lossless field compression preserves varied near-limit states", () => {
  const device = pair(999999);
  for (const voice of [false, true]) {
    const push = sample("start", voice);
    let n = 7;
    // Deterministically varied three-byte code points across all free-text fields.
    const words = (length: number) =>
      Array.from({ length }, () => {
        n = (n * 7919 + 104729) % 524287;
        return String.fromCharCode(0x1000 + (n % 50000));
      }).join("");
    const lead = push.state.lead;
    const ask = "asked" in lead ? lead.asked.state : lead.heyLife.state;
    ask.asked = words(300);
    ask.phase = { answering: { entry: 1, step: words(300) } };
    for (const agent of push.state.agents) {
      agent.title = words(80);
      agent.doing = words(80);
    }
    ask.asked = ask.asked.slice(
      Math.max(0, Math.ceil((size(push.state) - 3200) / 3))
    );
    LifeActivityPush.parse(push);
    const packet = seal(push, device, 999999, true);
    expect(receiver(id, true)(packet, device)).toEqual(push.state);
    const result = measure(push, packet, 512);
    reportMeasurement({ voice, compact: true, ...result });
    expect(Math.max(...result.before)).toBeLessThanOrEqual(4096);
    expect(result.packedRelay).toBeLessThanOrEqual(4096);
    expect(result.after[1]).toBeLessThanOrEqual(4096);
  }
});

test("time local composition and authenticated round trips separately from delivery", () => {
  const device = pair();
  const open = receiver(id, true);
  const push = sample("update", false);
  const rounds = 100;
  const start = performance.now();
  for (let i = 0; i < rounds; i++) {
    apnsRequestOf(push, "example.test");
  }
  const baseline = performance.now();
  let state: LifeActivityState | undefined;
  for (let i = 1; i <= rounds; i++) {
    state = open(seal(push, device, i, true), device);
  }
  const end = performance.now();
  expect(state).toEqual(push.state);
  reportMeasurement({
    rounds,
    composeMs: baseline - start,
    roundTripMs: end - baseline,
  });
});
