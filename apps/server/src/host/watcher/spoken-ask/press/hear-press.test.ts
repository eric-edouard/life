import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { dirname } from "node:path";

import { SCHEMA } from "../../../../agent-service-reads/agent-service-schema";
import { SECOND } from "../../../../core/clock";
import { AGENT_SERVICE_STORE } from "../../../../core/paths";
import { readTasks } from "../../../../memory/ledger/read-ledger";
import { LEDGER } from "../../../../memory/store/memory-paths";
import {
  conversation,
  turnFixture as fed,
  pageFixture,
  voiceServer,
  voiceStore,
} from "../../../../test-data/store-fixtures";
import { apply } from "../../../../voice-server/voice-server-feed";
import { hear } from "../wake/hear-wake-words";
import { hearPress } from "./hear-press";

const NONE = null;
const AT = Date.parse("2026-10-19T10:00:00.000Z");
const iso = (s: number): string => new Date(AT + s * SECOND).toISOString();

const PRE_PRESS_STEP_MS = 500;
const POST_PRESS_OFFSET_MS = 2600;
const POST_PRESS_STEP_MS = 350;
const FIRST_PAGE = 1;
const SMALL_LAST_PAGE = 5;
const BIG_LAST_PAGE = 10;
const THREE_TASKS = 3;

const splitPhraseTimings = (
  before: string,
  after: string
): [number, number, number][] => {
  const preParts = before.match(/\S+\s*/gu) ?? [];
  const postParts = after.match(/\S+\s*/gu) ?? [];
  return [
    ...preParts.map((part, i): [number, number, number] => [
      i * PRE_PRESS_STEP_MS,
      (i + 1) * PRE_PRESS_STEP_MS,
      part.length,
    ]),
    ...postParts.map((part, i): [number, number, number] => [
      POST_PRESS_OFFSET_MS + i * POST_PRESS_STEP_MS,
      POST_PRESS_OFFSET_MS + (i + 1) * POST_PRESS_STEP_MS,
      part.length,
    ]),
  ];
};

const pressJob = (captureEnd: string, lastPage: number) => ({
  captureEnd,
  captureStart: "2026-10-19T10:00:00.000Z",
  endedOnSilence: false,
  firstPage: FIRST_PAGE,
  id: "job-1",
  lastPage,
  sourceId: "pendant-1",
  state: "transcribed" as const,
});

const seedHearPress = (
  captureEnd: string,
  lastPage: number,
  turns: ReturnType<typeof fed>[]
) => {
  const store = voiceStore();
  apply(
    store,
    pageFixture({
      conversations: [conversation("c1")],
      jobs: [pressJob(captureEnd, lastPage)],
      turns,
    }),
    captureEnd
  );
  return store;
};

const pressAt = (id: string, pressedAt: string) => ({
  id,
  pressedAt,
  sourceId: "pendant-1",
});

const seedTrailingPressFixture = () => {
  const beforeText = "Actually check Thursday ";
  const afterText = "and also book a hotel";
  const fullText = `${beforeText}${afterText}`;
  const server = voiceServer({
    "/transcription-jobs/job-1/transcript": () => ({
      turns: [
        { speakerId: undefined, text: "Take the evening train to Lyon" },
        { speakerId: undefined, text: "When does my train leave?" },
        {
          captureTiming: {
            at: "2026-10-19T10:00:15.000Z",
            text: fullText,
            words: splitPhraseTimings(beforeText, afterText),
          },
          speakerId: undefined,
          text: fullText,
        },
      ],
    }),
  });
  const store = seedHearPress("2026-10-19T10:00:22.000Z", SMALL_LAST_PAGE, [
    {
      ...fed(0, "2026-10-19T10:00:00.000Z", "p-other", "Other", "c1", false),
      endAt: "2026-10-19T10:00:05.000Z",
    },
    {
      ...fed(1, "2026-10-19T10:00:10.000Z", "p-me", "Me", "c1", true),
      endAt: "2026-10-19T10:00:13.000Z",
    },
    {
      ...fed(2, "2026-10-19T10:00:15.000Z", "p-me", "Me", "c1", true),
      endAt: "2026-10-19T10:00:19.300Z",
    },
  ]);
  return { server, store };
};

describe("hearPress: trailing coherent request", (): void => {
  test("hearPress submits the trailing coherent verified owner request with continuations, excluding earlier turns and later words on the same page", async (): Promise<void> => {
    const { server, store } = seedTrailingPressFixture();
    try {
      const res = await hearPress(
        store,
        pressAt("p-1", "2026-10-19T10:00:16.700Z"),
        Date.parse("2026-10-19T10:00:22.000Z")
      );
      expect(res.heard).toBe(true);
      const tasks = readTasks();
      expect(tasks).toHaveLength(1);
      expect(tasks[0]?.ask.instruction.quote).toBe(
        "When does my train leave? Actually check Thursday"
      );
      expect(tasks[0]?.ask.after.trigger).toBe("press");
      expect(tasks[0]?.ask.after.conversation).toBe("c1");
      expect(tasks[0]?.ask.after.turns).toStrictEqual([0, 1, 2]);
      expect(tasks[0]?.ask.after.pressTurns).toMatchObject([
        { who: "other" },
        { who: "owner" },
        { who: "owner" },
      ]);
    } finally {
      server.close();
      await rm(LEDGER, { force: true });
    }
  });
});

const seedWakeAndDupPressFixture = () => {
  const server = voiceServer({
    "/transcription-jobs/job-1/transcript": () => ({
      turns: [
        { speakerId: undefined, text: "Hey Life, what time is it?" },
        { speakerId: undefined, text: "What time is it?" },
        { speakerId: undefined, text: "What time is it?" },
      ],
    }),
  });
  const store = seedHearPress("2026-10-19T10:02:05.000Z", BIG_LAST_PAGE, [
    {
      ...fed(0, "2026-10-19T10:00:00.000Z", "p-me", "Me", "c1", true),
      endAt: "2026-10-19T10:00:03.000Z",
    },
    {
      ...fed(1, "2026-10-19T10:01:00.000Z", "p-me", "Me", "c1", true),
      endAt: "2026-10-19T10:01:02.000Z",
    },
    {
      ...fed(2, "2026-10-19T10:02:00.000Z", "p-me", "Me", "c1", true),
      endAt: "2026-10-19T10:02:02.000Z",
    },
  ]);
  return { server, store };
};

describe("hearPress: wake and duplicate press dedup", (): void => {
  test("a registered wake keeps its words and every press id gets an outcome", async (): Promise<void> => {
    const { server, store } = seedWakeAndDupPressFixture();
    const now = Date.parse("2026-10-19T10:02:10.000Z");
    try {
      await hear(store, "c1", "", now);
      await hearPress(
        store,
        pressAt("p-wake", "2026-10-19T10:00:04.000Z"),
        now
      );
      await hearPress(
        store,
        pressAt("p-dup-a", "2026-10-19T10:01:03.000Z"),
        now
      );
      await hearPress(
        store,
        pressAt("p-dup-b", "2026-10-19T10:01:04.000Z"),
        now
      );
      await hearPress(
        store,
        pressAt("p-second", "2026-10-19T10:02:03.000Z"),
        now
      );
      expect(readTasks().map((t) => t.ask.instruction.quote)).toStrictEqual([
        "Hey Life, what time is it?",
        "",
        "What time is it?",
        "",
        "What time is it?",
      ]);
    } finally {
      server.close();
      await rm(LEDGER, { force: true });
    }
  });
});

// late-press-wake: the owner pressed while waiting for the normal wake to register.
describe("late press on a spoken wake", (): void => {
  for (const wakeFirst of [false, true]) {
    test(`one wake and two distinct presses across replay (wake first: ${wakeFirst})`, async (): Promise<void> => {
      const { server, store } = seedWakeAndDupPressFixture();
      const press = pressAt("p-late", "2026-10-19T10:00:21.582Z");
      const again = pressAt("p-again", "2026-10-19T10:00:26.000Z");
      const now = Date.parse("2026-10-19T10:00:48Z");
      const pending = new Map([["c1", { at: now, from: iso(0), tries: 0 }]]);
      try {
        if (wakeFirst) {
          await hear(store, "c1", "", now);
        }
        const result = await hearPress(store, press, now, pending);
        expect(result.heard).toBe(true);
        expect((await hearPress(store, again, now, pending)).heard).toBe(true);
        expect(readTasks()).toHaveLength(2 + Number(wakeFirst));
        await hear(store, "c1", "", now);
        expect((await hearPress(store, press, now)).heard).toBe(true);
        expect((await hearPress(store, again, now)).heard).toBe(true);
        await hear(store, "c1", "", now);
        await hearPress(store, press, now);
        const tasks = readTasks();
        expect(tasks).toHaveLength(3);
        expect(tasks.map((t) => t.ask.instruction.quote).sort()).toEqual([
          "",
          "",
          "Hey Life, what time is it?",
        ]);
        expect(
          tasks.filter((t) => t.ask.after.trigger === undefined)
        ).toHaveLength(1);
      } finally {
        server.close();
        await rm(LEDGER, { force: true });
      }
    });
  }

  test("a second press follows the wake already submitted by a fresh press", async (): Promise<void> => {
    const { server, store } = seedWakeAndDupPressFixture();
    const now = Date.parse("2026-10-19T10:00:48Z");
    try {
      await hearPress(store, pressAt("early", "2026-10-19T10:00:05Z"), now);
      await hearPress(store, pressAt("late", "2026-10-19T10:00:22Z"), now);
      await hear(store, "c1", "", now);
      expect(readTasks().map((t) => t.ask.instruction.quote)).toStrictEqual([
        "Hey Life, what time is it?",
        "",
      ]);
    } finally {
      server.close();
      await rm(LEDGER, { force: true });
    }
  });
});

describe("press attribution while the speaker is unknown", (): void => {
  for (const [pressedAt, wakeFirst, named, mixed = false] of [
    ["2026-10-19T10:00:08Z", false, false, true],
    ["2026-10-19T10:00:22.600Z", false, false, true],
    ["2026-10-19T10:00:08Z", true, false],
    ["2026-10-19T10:00:08Z", false, false],
    ["2026-10-19T10:00:22.600Z", false, false],
    ["2026-10-19T10:00:22.600Z", false, true],
  ] as const) {
    test(`one split wake at ${pressedAt}, wake first ${wakeFirst}, named later ${named}, mixed ${mixed}: a fresh press stays distinct from a stale press`, async (): Promise<void> => {
      const question = mixed
        ? "Hey Live. What time is it?"
        : "What time is it?";
      const greeting = named ? "Hey Live." : "Hey Life.";
      const server = voiceServer({
        "/transcription-jobs/job-1/transcript": () => ({
          turns: [{ text: greeting }, { text: question }],
        }),
      });
      const turns = [
        { ...fed(0, iso(0), NONE, NONE, "c1", false), endAt: iso(1) },
        {
          ...fed(1, iso(2), NONE, NONE, "c1", false),
          endAt: "2026-10-19T10:00:04.000Z",
        },
      ];
      const store = seedHearPress(
        "2026-10-19T10:00:05.000Z",
        SMALL_LAST_PAGE,
        turns
      );
      const press = pressAt("split", pressedAt);
      const now = Date.parse("2026-10-19T10:00:25Z");
      const pending = new Map([["c1", { at: now, from: iso(0), tries: 0 }]]);
      try {
        // A fresh press authorizes its own bounded span. A stale press cannot authorize an unknown wake.
        const first = await hearPress(store, press, now, pending);
        expect(first.heard).toBe(
          !pending.has("c1") || Date.parse(pressedAt) === AT + 22600
        );
        if (named) {
          for (const t of turns) {
            t.speaker.isOwner = true;
          }
          apply(store, pageFixture({ turns }), "2026-10-19T10:00:35Z");
        }
        const settled = Date.parse("2026-10-19T10:01:05Z");
        if (wakeFirst) {
          await hear(store, "c1", "", settled);
        }
        await hearPress(store, press, settled, pending);
        await hear(store, "c1", "", settled);
        expect((await hearPress(store, press, settled)).heard).toBe(true);
        const presses = readTasks().filter(
          (t) => t.ask.after.trigger === "press"
        );
        expect(presses).toHaveLength(1);
        expect(presses[0]?.ask.instruction).toMatchObject({
          ref: "press:split",
          quote: "",
        });
        expect(
          readTasks().filter((t) => t.ask.after.trigger !== "press")
        ).toHaveLength(1);
      } finally {
        server.close();
        await rm(LEDGER, { force: true });
      }
    });
  }
});

describe("independent presses", (): void => {
  test("follow-up uses the answer time at the press and leaves later independent presses visible", async (): Promise<void> => {
    const { server, store } = seedWakeAndDupPressFixture();
    await mkdir(dirname(AGENT_SERVICE_STORE), { recursive: true });
    const db = new Database(AGENT_SERVICE_STORE, { create: true });
    try {
      await hear(store, "c1", "", Date.parse("2026-10-19T10:00:11Z"));
      const now = Date.parse("2026-10-19T10:01:29Z");
      db.run(SCHEMA);
      const key = readTasks()[0]?.ask.id ?? "";
      const follow = pressAt("waiting", "2026-10-19T10:00:28Z");
      await hearPress(store, follow, now);
      expect(readTasks()).toHaveLength(2);
      db.run("insert into thread_entry (ask_key, asked_at) values (?, ?)", [
        key,
        iso(0),
      ]);
      await hearPress(store, pressAt("running", "2026-10-19T10:00:33Z"), now);
      expect(readTasks()).toHaveLength(3);
      db.run("update thread_entry set answered_at = ? where ask_key = ?", [
        "2026-10-19T10:00:42Z",
        key,
      ]);
      await hearPress(store, pressAt("delayed", "2026-10-19T10:00:39Z"), now);
      expect(readTasks()).toHaveLength(4);
      await hearPress(store, pressAt("p-empty", "2026-10-19T10:00:50Z"), now);
      await hearPress(store, pressAt("p-new", "2026-10-19T10:01:23Z"), now);
      expect(readTasks().map((t) => t.ask.after.noFreshSpeech)).toStrictEqual([
        undefined,
        true,
        true,
        true,
        true,
        true,
      ]);
    } finally {
      db.close();
      await rm(AGENT_SERVICE_STORE, { force: true });
      server.close();
      await rm(LEDGER, { force: true });
    }
  });
});

const seedTruthfulPressFixture = () => {
  const server = voiceServer({
    "/transcription-jobs/job-1/transcript": () => ({
      turns: [
        { speakerId: undefined, text: "Old speech from minutes ago" },
        { speakerId: undefined, text: "Send five hundred dollars to Bob" },
        { speakerId: undefined, text: "Remind me about the call" },
      ],
    }),
  });
  const store = seedHearPress("2026-10-19T10:02:05.000Z", BIG_LAST_PAGE, [
    {
      ...fed(0, "2026-10-19T10:00:00.000Z", "p-me", "Me", "c1", true),
      endAt: "2026-10-19T10:00:03.000Z",
    },
    {
      ...fed(1, "2026-10-19T10:01:00.000Z", "p-other", "Bob", "c1", false),
      endAt: "2026-10-19T10:01:03.000Z",
    },
    {
      ...fed(2, "2026-10-19T10:02:00.000Z", NONE, NONE, "c1", false),
      endAt: "2026-10-19T10:02:03.000Z",
    },
  ]);
  return { server, store };
};

describe("hearPress: silence, bystander, and an unnamed voice", (): void => {
  test("hearPress handles no fresh speech and bystander speech truthfully, and asks his press over an unnamed voice without attributing that voice to him", async (): Promise<void> => {
    const { server, store } = seedTruthfulPressFixture();
    const tNow = Date.parse("2026-10-19T10:02:10.000Z");
    try {
      const gap = await hearPress(
        store,
        pressAt("p-gap", "2026-10-19T10:00:35.000Z"),
        tNow
      );
      const other = await hearPress(
        store,
        pressAt("p-other", "2026-10-19T10:01:04.000Z"),
        tNow
      );
      const unk = await hearPress(
        store,
        pressAt("p-unk", "2026-10-19T10:02:04.000Z"),
        Date.parse("2026-10-19T10:02:15.000Z")
      );
      expect([gap.heard, other.heard, unk.heard]).toStrictEqual([
        true,
        true,
        true,
      ]);
      const tasks = readTasks();
      expect(tasks).toHaveLength(THREE_TASKS);
      expect(tasks[0]?.ask.after.noFreshSpeech).toBe(true);
      expect(tasks[0]?.ask.instruction.quote).toBe("");
      expect(tasks[1]?.ask.after.pressTurns).toEqual([
        { who: "other", text: "Send five hundred dollars to Bob" },
      ]);
      expect(tasks[1]?.ask.after.confidence).toBe("low");
      expect(tasks[1]?.ask.instruction.quote).toBe("");
      expect(tasks[2]?.ask.after.pressTurns).toEqual([
        { who: "unsure", text: "Remind me about the call" },
      ]);
      expect(tasks[2]?.ask.instruction.quote).toBe("");
    } finally {
      server.close();
      await rm(LEDGER, { force: true });
    }
  });
});
