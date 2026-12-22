// The server's own model calls (model-calls.ts), with a fake program in place of Claude Code and Codex: what they answer
// is stored, what they can't answer waits. Nothing reaches a paid API.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";

import type {
  VoiceModelCall,
  VoiceModelOutput,
} from "@life/server/src/models/voice-model-call";
import type { Turn } from "@voice/db/schema";
import {
  conversations,
  events as eventRows,
  intelligenceRuns,
} from "@voice/db/schema";
import { eq as is } from "drizzle-orm";

import { createApp } from "../app";
import { rollingVoices } from "../intelligence/rolling";
import { services } from "../services";
import { fingerprint } from "../store/runs";
import { setSwitches, switches } from "../store/switches";
import {
  fakeAnswer,
  mapJob,
  NO_WAIT,
  OWNER_TOKEN,
  roll,
  seedTranscript,
  testConfig,
  testDb,
} from "../test-support/testing";
import { CALL_TIMEOUT_MS } from "./mac-llm";
import type { ModelCalls } from "./model-calls";
import { modelCalls } from "./model-calls";
import { macProvider } from "./providers";

const auth = {
  Authorization: `Bearer ${OWNER_TOKEN}`,
  "Content-Type": "application/json",
};

type Answer = (
  call: VoiceModelCall
) => VoiceModelOutput | Promise<VoiceModelOutput>;

let env: Awaited<ReturnType<typeof testDb>>;
let app: ReturnType<typeof createApp>;
let calls: ModelCalls;
let s: ReturnType<typeof services>;
let answer: Answer;
const asked: VoiceModelCall[] = [];
const nudged: string[] = [];

// The server as it starts: no engine held back.
function serve(run: Answer | null = (call) => answer(call)) {
  calls = modelCalls(
    env.db,
    run === null
      ? null
      : async (call) => {
          asked.push(call);
          return await run(call);
        }
  );
  s = services(testConfig("http://localhost:1"), env.db, {
    calls,
    nudge: (ready) => {
      nudged.push(ready);
      return Promise.resolve();
    },
    search: null,
  });
  app = createApp(s);
}

beforeAll(() => {
  env = testDb();
});
afterAll(() => {
  env.drop();
});
beforeEach(() => {
  env.reset();
  nudged.length = 0;
  asked.length = 0;
  answer = answerWell;
  // These tests run the call: on (off by default).
  setSwitches(env.db, { ai: true, engine: "claude", transcription: true });
  serve();
});

// Waits for `ok` to hold; the test timeout bounds it.
async function until<T>(read: () => T | Promise<T>, ok: (value: T) => boolean) {
  while (true) {
    const value = await read();
    if (ok(value)) {
      return value;
    }
    await Bun.sleep(10);
  }
}

// What `claude -p --output-format json` prints for an answer.
const claudeOutput = (text: string, tokens = [1, 1]) => ({
  status: 0,
  stderr: "",
  stdout: JSON.stringify({
    is_error: false,
    result: text,
    usage: { input_tokens: tokens[0], output_tokens: tokens[1] },
  }),
  timedOut: false,
});
// What `codex exec --json` prints, and its final answer file.
const codexOutput = (text: string, tokens = [1, 1]) => ({
  final: text,
  status: 0,
  stderr: "",
  stdout: JSON.stringify({
    type: "turn.completed",
    usage: { input_tokens: tokens[0], output_tokens: tokens[1] },
  }),
  timedOut: false,
});
const answerWell: Answer = (call) =>
  (call.engine === "codex" ? codexOutput : claudeOutput)(
    JSON.stringify(fakeAnswer()),
    [700, 80]
  );
const claudeError = (result: string) => ({
  status: 1,
  stderr: "",
  stdout: JSON.stringify({ is_error: true, result }),
  timedOut: false,
});

const turns: Turn[] = Array.from({ length: 3 }, (_, i) => ({
  end: i * 2 + 1.5,
  speakerId: `speaker_${i % 2}`,
  start: i * 2,
  text: "Some words about the plan.",
}));

// Each conversation a day after the one before, so their words never overlap.
let seeded = 0;
function conversation() {
  const id = randomUUID();
  const jobId = seedTranscript(env.db, turns);
  const start = Date.parse("2026-10-01T00:00:00Z") + seeded * 86_400_000;
  seeded += 1;
  env.db
    .insert(conversations)
    .values({
      captureEndedAt: new Date(start + 3_600_000),
      captureStartedAt: new Date(start),
      closedAt: new Date(start + 3_600_000),
      id,
      sourceId: "dev1",
    })
    .run();
  mapJob(env.db, jobId, [[start, start + 3_600_000]]);
  return id;
}
const summarize = (id: string) => roll(env.db, s.rolling, id);
const runsOf = (id: string) =>
  env.db.query.intelligenceRuns
    .findMany({
      where: (r, { eq }) => eq(r.conversationId, id),
    })
    .sync();
const settledRun = async (id: string, state = "valid") => {
  const run = await until(
    () => runsOf(id)[0],
    (r) => r?.state === state
  );
  if (!run) {
    throw new Error("no run");
  }
  return run;
};

const named = (name: string) =>
  env.db.select().from(eventRows).where(is(eventRows.name, name)).all();

test("a run is valid on claude-code, its tokens kept, nothing spent", async () => {
  const id = conversation();
  await summarize(id);
  const run = await settledRun(id);
  expect(run).toMatchObject({
    costUsd: 0,
    inputTokens: 700 * asked.length,
    model: "claude-sonnet-5-5",
    provider: "claude-code",
  });
  expect(asked[0]).toMatchObject({
    engine: "claude",
    maxTokens: 16_000,
    model: "claude-sonnet-5-5",
    timeoutMs: CALL_TIMEOUT_MS,
  });
  expect(typeof asked[0]?.schema).toBe("object");
  await until(
    () => nudged,
    (n) => n.includes("summary")
  );
});

test("where no program runs the calls, nothing starts; a server that can run them picks it up", async () => {
  serve(null);
  const id = conversation();
  await summarize(id);
  expect(runsOf(id)).toHaveLength(0);
  expect(calls.state()).toEqual({ able: false, reason: null });

  serve();
  await s.rolling.drain();
  expect((await settledRun(id)).provider).toBe("claude-code");
  expect(runsOf(id)).toHaveLength(1);
});

test("switches: AI off, a run waits and goes once AI is back on; transcription back on nudges the phone", async () => {
  const put = async (body: Record<string, boolean>) =>
    await (
      await app.request("/switches", {
        body: JSON.stringify(body),
        headers: auth,
        method: "PUT",
      })
    ).json();
  const off = {
    ai: false,
    engine: "claude",
    heyLife: false,
    heyLifeTranscriber: "local",
    openAppAfterMinutes: 15,
    transcriber: "local",
    transcription: false,
  };
  expect(await put({ ai: false, transcription: false })).toEqual(off);
  const changes = await (
    await app.request("/changes", { headers: auth })
  ).json();
  expect(changes.switches).toEqual({
    ...off,
    heyLifeModelSha: null,
    heyLifeThreshold: 0.94,
  });

  const id = conversation();
  await summarize(id);
  expect(runsOf(id)).toHaveLength(0);
  expect(await put({ ai: true })).toEqual({ ...off, ai: true });
  expect((await settledRun(id)).provider).toBe("claude-code");

  expect(nudged).not.toContain("resumed");
  await put({ transcription: true });
  expect(nudged).toContain("resumed");
});

test("a valid run on an older prompt version is left alone: the archive is never re-run", async () => {
  const older = conversation();
  env.db
    .update(conversations)
    .set({ turnsFp: fingerprint(env.db, older) })
    .where(is(conversations.id, older))
    .run();
  env.db
    .insert(intelligenceRuns)
    .values({
      conversationId: older,
      model: "gpt-6-luna",
      promptVersion: 4,
      provider: "openai",
      result: {},
      state: "valid",
      turns: [],
    })
    .run();
  const id = conversation();
  await summarize(id);
  await settledRun(id);
  expect(runsOf(older).map((r) => r.provider)).toEqual(["openai"]);
});

const LATER = {
  "a missing program or sign-in": {
    output: { canRetryLater: true, unrun: "Claude Code isn't installed." },
    reason: "auth",
  },
  "a signed-out program": {
    output: claudeError("Invalid API key · Please run /login"),
    reason: "auth",
  },
  "the plan's limit": {
    output: claudeError("You've hit your limit · resets 5pm"),
    reason: "limit",
  },
} as const;
for (const [what, { output, reason }] of Object.entries(LATER)) {
  test(`${what} leaves the run waiting, the feed says why, and the run resumes once it passed`, async () => {
    answer = () => output;
    const id = conversation();
    await summarize(id);
    await settledRun(id, "waiting");
    const feed = await (
      await app.request("/changes", { headers: auth })
    ).json();
    expect(feed.mac.llm).toEqual({ able: false, reason });
    // Held back: the next conversation asks nothing. The other engine is free.
    const [before, other] = [asked.length, conversation()];
    await summarize(other);
    expect(runsOf(other)).toHaveLength(0);
    expect(asked).toHaveLength(before);
    expect(calls.able("codex")).toBe(true);

    answer = answerWell;
    serve();
    await s.rolling.drain();
    await settledRun(id);
    expect(runsOf(id)).toHaveLength(1);
  });
}

test("a run that breaks fails its call at once and holds nothing back", async () => {
  answer = () => ({ canRetryLater: false, unrun: "it broke" });
  const id = conversation();
  await roll(
    env.db,
    rollingVoices(env.db, {
      mac: macProvider(calls, () => !switches().ai),
      retries: NO_WAIT,
    }),
    id
  );
  await settledRun(id, "failed");
  expect(named("mac.llm_error")[0]?.fields).toMatchObject({ reason: "failed" });
  expect(calls.able()).toBe(true);
});

test("Codex uses medium reasoning and stamps every call; a switch doesn't rerun valid work", async () => {
  const engine = async (to: string) =>
    await (
      await app.request("/switches", {
        body: JSON.stringify({ engine: to }),
        headers: auth,
        method: "PUT",
      })
    ).json();
  expect(await engine("codex")).toMatchObject({ ai: true, engine: "codex" });
  const id = conversation();
  await summarize(id);
  const run = await settledRun(id);
  const stamp = {
    model: "gpt-6.1-sol",
    provider: "codex",
    reasoningEffort: "medium",
  };
  expect(run).toMatchObject({ costUsd: 0, ...stamp });
  expect(run.raw.length).toBeGreaterThan(0);
  for (const call of run.raw) {
    expect(call).toMatchObject(stamp);
  }
  for (const call of asked) {
    expect(call).toMatchObject({
      effort: "medium",
      engine: "codex",
      model: "gpt-6.1-sol",
    });
  }
  await engine("claude");
  await summarize(id);
  expect(runsOf(id)).toHaveLength(1);
});

test("an engine changed while a run is under way keeps that run on its model", async () => {
  answer = (call) => {
    setSwitches(env.db, { engine: "codex" });
    return answerWell(call);
  };
  const id = conversation();
  await summarize(id);
  const run = await settledRun(id);
  expect(switches().engine).toBe("codex");
  expect(run.provider).toBe("claude-code");
  expect(new Set(asked.map((call) => call.engine))).toEqual(
    new Set(["claude"])
  );
});

const ask = (prompt: string) =>
  calls
    .llm({
      engine: "claude",
      maxTokens: 10,
      model: "claude-sonnet-5-5",
      prompt,
      schema: {},
      system: "",
    })
    .then(
      (reply) => reply.text,
      (error: unknown) => (error instanceof Error ? error.name : String(error))
    );

test("4 calls run at once, the rest wait; a timeout fails only its own call", async () => {
  const ends = new Map<string, (output: VoiceModelOutput) => void>();
  answer = (call) =>
    new Promise((resolve) => {
      ends.set(call.prompt, resolve);
    });
  const replies = Promise.all(["a", "b", "c", "d", "e", "slow"].map(ask));
  await until(
    () => asked.length,
    (n) => n === 4
  );
  await Bun.sleep(20);
  expect(asked).toHaveLength(4);
  for (const prompt of ["a", "b", "c", "d"]) {
    ends.get(prompt)?.(claudeOutput(prompt));
  }
  await until(
    () => asked.length,
    (n) => n === 6
  );
  ends.get("e")?.(claudeOutput("e"));
  ends.get("slow")?.({ ...claudeOutput(""), timedOut: true });
  expect(await replies).toEqual(["a", "b", "c", "d", "e", "Error"]);
  expect(calls.able()).toBe(true);
});

test("a limit met while others wait their turn stops them before they are asked", async () => {
  answer = () => claudeError("usage limit reached");
  expect(await Promise.all(["a", "b", "c", "d", "e", "f"].map(ask))).toEqual(
    Array.from({ length: 6 }, () => "MacGone")
  );
  expect(asked).toHaveLength(4);
});
