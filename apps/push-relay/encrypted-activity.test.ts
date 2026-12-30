// Synthetic vectors for the original experiment and the compressed wire.
import { expect, test } from "bun:test";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import {
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync, inflateRawSync } from "node:zlib";

import { z } from "zod";

import { PUSH_TOKEN, apnsRequestOf, lifeActivityPushOf } from "./apns-request";
import { LifeActivityPush, LifeActivityState, RelayPush } from "./push";
import { historicalActivityBody } from "./test-support/activity-fixture";

function reportMeasurement(values: Record<string, unknown>) {
  if (process.env.LIFE_ACTIVITY_MEASURE === "1") {
    process.stdout.write(`${JSON.stringify(values)}\n`);
  }
}

const envelope = z
  .object({
    v: z.literal([1, 2]),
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
    v: compact ? (2 as const) : (1 as const),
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
      packet.v !== (compact ? 2 : 1) ||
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
  const body = historicalActivityBody(push);
  const relay = { token, push: { ...push, state: packet } };
  const token64 = Buffer.from(
    token.padEnd(length + (length % 2), "0"),
    "hex"
  ).toString("base64");
  expect(PUSH_TOKEN.test(token)).toBe(true);
  expect(Buffer.from(token64, "base64").toString("hex").slice(0, length)).toBe(
    token
  );
  const apple = { aps: { ...body.aps, "content-state": packet } };
  for (const payload of [apple, relay]) {
    expect(JSON.stringify(payload)).not.toContain("Private synthetic text");
    expect(JSON.stringify(payload)).not.toContain("fixture");
    expect(JSON.stringify(payload)).not.toContain(id);
  }
  const parsed = RelayPush.safeParse(relay.push);
  expect(parsed.success).toBe(packet.v === 2 && packet.box.length <= 4096);
  // The uncompressed experiment and out-of-budget cases have no sendable request.
  const fits = packet.v === 2 && size(apple) <= 4096;
  const composed =
    parsed.success && fits
      ? Buffer.byteLength(apnsRequestOf(parsed.data, "example.test").body)
      : null;
  expect(composed).toBe(fits ? size(apple) : null);
  return {
    before: [size({ token, push }), size(body)],
    packedRelay: size({ token64, length, push: relay.push }),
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
  const device = pair(Number.MAX_SAFE_INTEGER);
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
    const packet = seal(push, device, Number.MAX_SAFE_INTEGER, true);
    expect(receiver(id, true)(packet, device)).toEqual(push.state);
    const result = measure(push, packet, 512);
    reportMeasurement({ voice, compact: true, ...result });
    expect(Math.max(...result.before)).toBeLessThanOrEqual(4096);
    expect(result.packedRelay).toBeLessThanOrEqual(4096);
    expect(result.after[1]).toBeLessThanOrEqual(4096);
    // The strict wire parser also accepts larger inputs than today's composer produces.
    ask.asked = words(300);
    LifeActivityPush.parse(push);
    const wider = measure(
      push,
      seal(push, device, Number.MAX_SAFE_INTEGER, true),
      16
    );
    reportMeasurement({ voice, wider });
    expect(Math.max(...wider.before)).toBeLessThanOrEqual(4096);
    expect(wider.after[1]).toBeGreaterThan(4096);
  }
});

test("time local composition and authenticated round trips separately from delivery", () => {
  const device = pair();
  const open = receiver(id, true);
  const push = sample("update", false);
  const sealed = RelayPush.parse({
    ...push,
    state: seal(push, device, 1, true),
  });
  const rounds = 100;
  const start = performance.now();
  for (let i = 0; i < rounds; i++) {
    apnsRequestOf(sealed, "example.test");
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

test("the compressed host fixture opens with the same version and answer as Swift", () => {
  const [box] = z
    .array(z.string())
    .length(5)
    .parse(
      JSON.parse(
        readFileSync(
          new URL(
            "../../fixtures/wire/activity-deflate-vectors.json",
            import.meta.url
          ),
          "utf8"
        )
      )
    );
  const state = receiver(id, true)(
    { v: 2, generation: 7, event: "end", sequence: 3, box },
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

// One serial writer, one trusted file per pair and activity. An absent file after setup is an error.
function restart(path: string, device: Pair | null) {
  const read = () => envelope.parse(JSON.parse(readFileSync(path, "utf8")));
  return {
    redraw: () => receiver(id, true)(read(), device),
    deliver: (packet: Envelope) => {
      const previous = read();
      const open = receiver(id, true);
      open(previous, device);
      if (previous.event === "end" || packet.event === "start") {
        throw new Error("invalid transition");
      }
      const state = open(packet, device);
      writeFileSync(`${path}.new`, JSON.stringify(packet));
      renameSync(`${path}.new`, path);
      return state;
    },
  };
}

test("restart rejects replays, preserves authenticated redraws and fails closed on state loss", () => {
  const dir = mkdtempSync(join(tmpdir(), "activity-test-"));
  try {
    const path = join(dir, "current");
    const device = pair();
    const start = seal(sample("start", true), device, 1, true);
    const update = seal(sample("update", true), device, 2, true);
    const end = seal(sample("end", true), device, 3, true);
    receiver(id, true)(start, device);
    writeFileSync(path, JSON.stringify(start));
    expect(() =>
      restart(path, device).deliver({ ...update, sequence: 9 })
    ).toThrow();
    const shown = restart(path, device).deliver(update);
    expect(restart(path, device).redraw()).toEqual(shown);
    for (const bad of [
      start,
      update,
      seal(sample("start", true), device, 4, true),
    ]) {
      expect(() => restart(path, device).deliver(bad)).toThrow();
    }
    for (const key of [null, pair(), pair(2)]) {
      expect(() => restart(path, key).redraw()).toThrow();
      expect(() => restart(path, key).deliver(end)).toThrow();
    }
    const final = restart(path, device).deliver(end);
    expect(restart(path, device).redraw()).toEqual(final);
    expect(() =>
      restart(path, device).deliver(
        seal(sample("update", true), device, 4, true)
      )
    ).toThrow();
    writeFileSync(path, "{");
    expect(() => restart(path, device).redraw()).toThrow();
    rmSync(path);
    expect(() => restart(path, device).deliver(update)).toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("simulated host, relay and reader matrix exposes incompatible combinations", () => {
  const device = pair();
  const push = sample("update", false);
  for (const encryptedHost of [false, true]) {
    const state = encryptedHost ? seal(push, device, 2, true) : push.state;
    const wire = { ...push, state };
    expect(JSON.stringify(wire).includes("Private synthetic text")).toBe(
      !encryptedHost
    );
    for (const relay of ["direct", "clear", "encrypted"]) {
      const forwarded =
        relay === "direct" ||
        (relay === "clear"
          ? LifeActivityPush.safeParse(wire).success
          : RelayPush.safeParse(wire).success);
      for (const encryptedPhone of [false, true]) {
        const delivered =
          forwarded &&
          (encryptedPhone
            ? envelope.safeParse(state).success
            : LifeActivityState.safeParse(state).success);
        expect(delivered).toBe(
          encryptedHost === encryptedPhone &&
            (relay === "direct" || (relay === "encrypted") === encryptedHost)
        );
        const received =
          delivered && encryptedPhone
            ? receiver(id, true)(state, device)
            : null;
        expect(received).toEqual(
          encryptedHost && relay !== "clear" && encryptedPhone
            ? push.state
            : null
        );
      }
    }
  }
});

test("budget long counters, odd token lengths, escapes and varied multilingual text", () => {
  const max = Number.MAX_SAFE_INTEGER;
  const device = pair(max);
  let largestRelay = 0;
  let largestApple = 0;
  for (const voice of [true, false]) {
    for (const text of [
      '"\\'.repeat(150),
      "\u0001".repeat(300),
      "🌍".repeat(150),
      "漢字ไทยمرحبا".repeat(27),
    ]) {
      const push = sample("start", voice, text);
      const packet = seal(push, device, max, true);
      expect(receiver(id, true)(packet, device)).toEqual(push.state);
      for (const length of [511, 512]) {
        const bytes = measure(push, packet, length);
        if (Math.max(...bytes.before) > 4096) {
          continue;
        }
        largestRelay = Math.max(largestRelay, bytes.packedRelay);
        largestApple = Math.max(largestApple, bytes.after[1] ?? 0);
        expect(bytes.packedRelay).toBeLessThanOrEqual(4096);
        expect(bytes.after[1]).toBeLessThanOrEqual(4096);
      }
    }
  }
  reportMeasurement({ largestRelay, largestApple });
});

test("the shipping composer removes agents once, even when escaped text still exceeds its threshold", () => {
  const device = pair();
  for (const voice of [true, false]) {
    for (const text of ["界".repeat(300), "\u0001".repeat(300)]) {
      const push = sample("update", voice, text);
      expect(push.state.agents).toEqual([]);
      expect(push.state.agentCount).toBe(3);
      expect(size(push.state) > 3200).toBe(text.startsWith("\u0001"));
      const packet = seal(push, device, 2, true);
      const restored = receiver(id, true)(packet, device);
      expect(restored).toEqual(push.state);
      const result = measure(push, packet, 512);
      reportMeasurement({ voice, postRemoval: size(push.state), ...result });
      expect(result.packedRelay).toBeLessThanOrEqual(4096);
      expect(result.after[1]).toBeLessThanOrEqual(4096);
    }
  }
});

test("older conversion and encrypted Apple composition preserve the spoken lead", () => {
  const device = pair();
  for (const text of ["Spoken test", "界".repeat(300)]) {
    const current = sample("update", true, text);
    const lead = current.state.lead;
    if (!("heyLife" in lead)) {
      throw new Error("expected spoken lead");
    }
    const bodyOf = (older: boolean) =>
      z
        .object({
          aps: z
            .object({ "content-state": z.record(z.string(), z.unknown()) })
            .passthrough(),
        })
        .parse(historicalActivityBody(current, older));
    const legacy = bodyOf(true);
    const direct = bodyOf(false);
    const converted = legacy.aps["content-state"];
    const baseline = direct.aps["content-state"];
    expect(baseline.lead).toEqual(lead);
    expect(converted.phase).toEqual(lead.heyLife.state.phase);
    expect(converted.asked).toEqual(text);
    expect(converted.lead !== undefined).toBe(text.length < 300);
    expect(baseline.phase !== undefined).toBe(text.length < 300);
    const packet = seal(current, device, 1, true);
    const wire = RelayPush.parse({ ...current, state: packet });
    const aps = z
      .object({ aps: z.object({ "content-state": envelope }) })
      .parse(JSON.parse(apnsRequestOf(wire, "example.test").body)).aps;
    const restored = receiver(id, true)(aps["content-state"], device);
    expect(restored.lead).toEqual(lead);
    reportMeasurement({
      olderApple: size(legacy),
      directApple: size(direct),
      encryptedApple: size({ aps: { ...direct.aps, "content-state": packet } }),
    });
  }
});
