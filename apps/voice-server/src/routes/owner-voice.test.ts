import { afterAll, expect, test } from "bun:test";

import { sha256Hex } from "@life/server/src/core/hash";
import { ownerVoice, people, transcripts } from "@voice/db/schema";
import { z } from "zod";

import { createApp } from "../app";
import { services } from "../services";
import { merge, recognize } from "../speakers/index";
import {
  auth,
  conversation,
  enroll,
  env,
  setUpRecognizeDb,
  speakersOf,
  v,
} from "../test-support/recognize-fixture";
import { pendantOgg, testConfig } from "../test-support/testing";

setUpRecognizeDb();
const secret = "local-test-secret";
const pin = { modelId: "test/ecapa", modelRevision: "r1" };
const good = { ...pin, durationSeconds: 9, embedding: v([0, 1]) };
let answer: () => Response | Promise<Response> = () => Response.json(good);
let uploads = 0;
const worker = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    if (
      req.headers.get("X-Identity-Secret") !== secret ||
      new URL(req.url).pathname !== "/owner-voice"
    ) {
      return new Response(null, { status: 401 });
    }
    if (req.method === "GET") {
      return Response.json(pin);
    }
    if (req.headers.get("X-Priority") !== "interactive") {
      return new Response(null, { status: 503 });
    }
    await req.arrayBuffer();
    uploads++;
    return await answer();
  },
});
afterAll(() => worker.stop(true));
function client(extra: Record<string, string> = {}) {
  const app = createApp(
    services(
      testConfig("http://localhost:1", {
        IDENTITY_URL: worker.url.href,
        IDENTITY_SECRET: secret,
        READ_TOKEN_HASH: sha256Hex("reader"),
        ...extra,
      }),
      env.db
    )
  );
  return async (
    body?: Uint8Array,
    headers: { Authorization: string } = auth,
    signal?: AbortSignal
  ) => {
    const res = await app.request("/owner-voice", {
      method: body ? "POST" : "GET",
      body: body?.slice(),
      headers: { ...headers, "Content-Type": "audio/ogg" },
      signal,
    });
    if (!res.ok) {
      return res.status;
    }
    return z.object({ state: z.string() }).parse(await res.json()).state;
  };
}
const audio = pendantOgg(12);
test("device setup on a fresh host identifies the owner on a later job without a setup transcript", async () => {
  const call = client();
  const before = uploads;
  answer = () => Response.json(good);
  expect(await call()).toBe("needed");
  expect(await call(audio)).toBe("ready");
  expect(await call()).toBe("ready");
  expect(await call(audio)).toBe("ready");
  expect(uploads - before).toBe(1);
  expect(env.db.select().from(transcripts).all()).toHaveLength(0);
  const owners = env.db.select().from(people).all();
  expect(owners).toHaveLength(1);
  expect(owners[0]?.isOwner).toBe(true);
  const job = conversation(good.embedding, v([1, 1]));
  recognize(env.db, job);
  expect(speakersOf(job).map((s) => s.personId)).toEqual([
    owners[0]?.id ?? null,
    null,
  ]);
});
test("reject non-device, disabled, remote, oversized and invalid requests before processing", async () => {
  const before = uploads;
  const call = client();
  for (const body of [undefined, audio]) {
    expect(await call(body, { Authorization: "Bearer reader" })).toBe(403);
    expect(await call(body, { Authorization: "Bearer unknown" })).toBe(401);
    expect(await client({ IDENTITY_RECOGNITION: "off" })(body)).toBe(
      "unavailable"
    );
    expect(await client({ IDENTITY_URL: "https://speech.invalid" })(body)).toBe(
      "unavailable"
    );
  }
  expect(await call(new Uint8Array(1024 * 1024 + 1))).toBe(413);
  for (const body of [pendantOgg(7), pendantOgg(21), new Uint8Array(40)]) {
    expect(await call(body)).toBe("retry");
  }
  expect(uploads).toBe(before);
});
test("refuse uncertain, invalid or incompatible features and ambiguous owners", async () => {
  const call = client();
  for (const features of [
    { retry: true },
    { ...good, embedding: [1] },
    { ...good, durationSeconds: 2 },
    { ...good, modelRevision: "other" },
  ]) {
    answer = () => Response.json(features);
    expect(await call(audio)).toBe(
      "retry" in features ? "retry" : "unavailable"
    );
  }
  answer = () => new Response(null, { status: 503 });
  expect(await call(audio)).toBe("busy");
  expect(env.db.select().from(people).all()).toHaveLength(0);
  env.db
    .insert(people)
    .values([
      { name: "One", isOwner: true },
      { name: "Two", isOwner: true },
    ])
    .run();
  expect(await call(audio)).toBe("unavailable");
  expect(env.db.select().from(ownerVoice).all()).toHaveLength(0);
});
test("overlapping saves and cancellation leave the existing owner intact", async () => {
  const owner = env.db
    .insert(people)
    .values({ name: "Original", isOwner: true })
    .returning()
    .get();
  const call = client();
  const abort = new AbortController();
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<Response>();
  answer = () => {
    started.resolve();
    return finish.promise;
  };
  const pending = call(audio, auth, abort.signal);
  await started.promise;
  expect(await call(audio)).toBe("busy");
  abort.abort();
  finish.resolve(Response.json(good));
  expect(await pending).toBe("busy");
  expect(env.db.select().from(ownerVoice).all()).toHaveLength(0);
  answer = () => Response.json(good);
  expect(await call(audio)).toBe("ready");
  expect(env.db.select().from(people).all()).toEqual([owner]);
  const guest = env.db
    .insert(people)
    .values({ name: "Guest" })
    .returning()
    .get();
  expect(merge(env.db, guest.id, owner.id)).toBeNull();
  expect(await call()).toBe("ready");
});

test("an owner named in earlier conversations already has evidence", async () => {
  const { jobId } = await enroll("Original", good.embedding);
  env.db.update(people).set({ isOwner: true }).run();
  const rows = speakersOf(jobId);
  const call = client();
  const before = uploads;
  expect(await call()).toBe("ready");
  expect(await call(audio)).toBe("ready");
  expect(uploads).toBe(before);
  expect(speakersOf(jobId)).toEqual(rows);
  expect(env.db.select().from(ownerVoice).all()).toHaveLength(0);
});
