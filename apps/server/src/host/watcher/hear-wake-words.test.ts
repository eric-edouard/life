import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { dirname } from "node:path";

import { SCHEMA } from "../../agent-service-reads/agent-service-schema";
import { SECOND } from "../../core/clock";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import { AGENT_SERVICE_STORE } from "../../core/paths";
import { wakePartsOf, wakes } from "../../core/wake-words";
import { readTasks } from "../../memory/ledger/read-ledger";
import { LEDGER } from "../../memory/store/memory-paths";
import { apply, poll } from "../../sources/voice-server/voice-server-feed";
import {
  readConversations,
  whose,
} from "../../sources/voice-server/voice-turns";
import {
  conversation,
  turnFixture as fed,
  pageFixture,
  voiceServer,
  voiceStore,
} from "../../test-data/store-fixtures";
import { hearPress } from "./hear-press";
import type { Turn } from "./hear-wake-words";
import { hear, spansIn, speechIn } from "./hear-wake-words";
import { fold, resumed } from "./hearing-queue";
import type { Pending } from "./hearing-queue";

test('"hey Life" wakes Life as lifelog writes it (audit of 21 Oct), never an idiom', (): void => {
  for (const said of [
    "Hey Life, remind me",
    "Uh, hey, Life.",
    "Hey, life log, let's",
    "Hey, Live. I don't know",
    "hej life",
    "Hay Life, remind me",
  ]) {
    expect(wakes().wake.test(said)).toBe(true);
  }
  for (const said of [
    "Get a life",
    "What a life",
    "Life is long",
    "hey lifelong friend",
    "they live here",
    "a haystack life",
  ]) {
    expect(wakes().wake.test(said)).toBe(false);
  }
});

const NONE = null;
const AT = Date.parse("2026-10-19T10:00:00.000Z");
const iso = (s: number): string => new Date(AT + s * SECOND).toISOString();
/** A turn spoken at `s` s, lasting `long` s, brought by the feed 60 s after it started. */
const turn = (s: number, who: Turn["who"], text: string, long = 0): Turn => ({
  at: iso(s),
  end: iso(s + long),
  ref: `job:${s}@x`,
  seen: iso(s + 60),
  text,
  who,
});

test("a turn is his, someone else's when lifelog named anyone (by id or name), else nobody's", (): void => {
  const t = { at: "", end: NONE, jobId: "j", seen: NONE, turnIndex: 0 };
  expect(whose({ ...t, name: "Me", owner: true, personId: "p0" })).toBe("me");
  expect(whose({ ...t, name: "Ana", owner: false, personId: NONE })).toBe(
    "other"
  );
  expect(whose({ ...t, name: NONE, owner: false, personId: "p1" })).toBe(
    "other"
  );
  expect(whose({ ...t, name: NONE, owner: false, personId: NONE })).toBe(
    "unknown"
  );
});

// Phrase matching produces candidates. Only hear can authorize them.
test("exact phrases are candidates unless attributed to someone else", (): void => {
  const asks = spansIn(
    [
      turn(0, "me", "hey Life, call the bank"),
      turn(60, "unknown", "hey Life, water the plant"),
      turn(120, "other", "hey Life, buy me a car"),
    ],
    ""
  );
  expect(asks.map((a) => [a.quote, a.confidence])).toStrictEqual([
    ["hey Life, call the bank", "high"],
    ["hey Life, water the plant", "high"],
  ]);
  expect(asks[0]).toMatchObject({
    at: new Date(AT).toISOString(),
    ref: "job:0@x",
    turns: [0],
  });
});

// audit-4-hej-agent: the voice server wrote his "hey Life" as "Hej Life" (no speaker) and "Hey, live": no ask was made.
test("“Hej Life” from an unattributed voice is a candidate, from a named other none; “hey, live” is his low ask only", (): void => {
  const asks = spansIn(
    [
      turn(0, "unknown", "Hej Life test."),
      turn(60, "other", "Hej Life, buy me a car"),
      turn(120, "me", "Hé Life, rappelle-moi"),
      turn(180, "me", "Hey, live remind me to call"),
      turn(240, "unknown", "hey, live you're here"),
    ],
    ""
  );
  expect(asks.map((a) => [a.quote, a.confidence])).toStrictEqual([
    ["Hej Life test.", "high"],
    ["Hé Life, rappelle-moi", "high"],
    ["Hey, live remind me to call", "low"],
  ]);
});

test("his own “hey Live” is lifelog mishearing “hey Life”: a low ask, never someone else's, an unattributed one or a plain Live; an unattributed “hey Life” beside it is a candidate", (): void => {
  const asks = spansIn(
    [
      turn(0, "me", "Hey Live, add milk to the list"),
      turn(60, "me", "Live, can you pass me the salt?"),
      turn(65, "other", "hey Live, sure"),
      turn(70, "me", "thanks Live, live we eat"),
      turn(130, "unknown", "hey Live, call me back"),
      turn(190, "me", "hey Life, book a table"),
      turn(195, "me", "hey Live, and a taxi"),
      turn(260, "me", "hey Live, hey Life, book it"),
      turn(320, "unknown", "hey Live, hey Life, book it"),
    ],
    ""
  );
  expect(asks.map((a) => [a.turns, a.confidence])).toStrictEqual([
    [[0], "low"],
    [[5], "high"],
    [[6], "low"],
    [[7], "high"],
    [[8], "high"],
  ]);
});

test("an ask runs over his following turns until another speaker, a 15 s pause or a new wake", (): void => {
  const turns = [
    turn(0, "other", "what should we do?"),
    turn(5, "me", "Hey, Life."),
    turn(10, "me", "find a flight to Oslo"),
    turn(25, "me", "for Friday"),
    turn(30, "other", "and a hotel"),
    turn(35, "me", "not this one"),
    turn(100, "me", "hey life, remind me"),
    turn(110, "me", "to call mum"),
    turn(126, "me", "too late for the ask"),
    turn(130, "me", "hey Life, one more"),
    turn(135, "unknown", "and an unnamed turn"),
    turn(140, "other", "someone else ends his ask"),
  ];
  expect(spansIn(turns, "").map((a) => [a.turns, a.quote])).toStrictEqual([
    [[1, 2, 3], "Hey, Life. find a flight to Oslo for Friday"],
    [[6, 7], "hey life, remind me to call mum"],
    [[9, 10], "hey Life, one more and an unnamed turn"],
  ]);
  // Only wakes at or after the hearing's start: earlier ones were heard before.
  expect(
    spansIn(turns, "2026-10-19T10:01:40.000Z").map((a) => a.turns[0])
  ).toStrictEqual([6, 9]);
});

test("the pause is measured from a turn's end; the ask keeps when its last turn ended and when all of it arrived", (): void => {
  const [ask] = spansIn(
    [
      turn(0, "me", "hey Life, plan the week:", 30),
      turn(40, "me", "Monday is the dentist", 3),
      turn(70, "me", "after a long pause"),
    ],
    ""
  );
  expect(ask?.turns).toStrictEqual([0, 1]);
  expect(ask?.timing).toStrictEqual({ arrived: iso(100), ended: iso(43) });
});

test("speech is complete once its last turn is someone else's, ends a recording nobody spoke after, or lifelog settled the conversation", (): void => {
  const store = voiceStore();
  const at = "2026-10-19T10:00:00.000Z";
  const state = (
    silence: boolean | null,
    turns: ReturnType<typeof fed>[],
    closed = false,
    capture?: { captureEnd: string; captureStart: string }
  ) => {
    store.db.run("delete from turns");
    store.db.run("delete from transcription_jobs");
    store.db.run("delete from conversations");
    apply(
      store,
      pageFixture({
        conversations: [conversation("c1", { closed })],
        jobs: [{ ...capture, endedOnSilence: silence, id: "job-1" }],
        turns,
      })
    );
    return speechIn(store, "c1", at);
  };
  const his = fed(0, at, "p-me", "Me", "c1", true);
  const other = fed(1, "2026-10-19T10:00:09.000Z", "p-ana", "Ana");
  const nobody = fed(1, "2026-10-19T10:00:09.000Z", NONE, NONE);
  expect(state(true, [his])).toBe("complete");
  expect(state(false, [his])).toBe("open");
  // Regression: a short (< 1 min) wake-cut job has endedOnSilence=false but must fire immediately.
  expect(
    state(false, [his], false, {
      captureEnd: "2026-10-19T10:00:06.000Z",
      captureStart: "2026-10-19T10:00:00.000Z",
    })
  ).toBe("accelerated");
  // A long (>= 1 min) cap or mid-conversation cut still waits as open.
  expect(
    state(false, [his], false, {
      captureEnd: "2026-10-19T10:01:05.000Z",
      captureStart: "2026-10-19T10:00:00.000Z",
    })
  ).toBe("open");
  // The voice server could not tell (an older recording): unknown, so wait.
  expect(state(NONE, [his])).toBe("open");
  // Settled: nothing more will join it.
  expect(state(false, [his], true)).toBe("complete");
  expect(state(false, [his, other])).toBe("complete");
  // A turn with no speaker yet is no reason to wait: only an ask's own wake is (`hear`).
  expect(state(true, [his, nobody])).toBe("complete");
});

// Review of #3784: a short unnamed greeting, then his named words, is one ask, never "Hey Life." alone.
test("an unnamed greeting and his named words after it form one candidate", (): void => {
  expect(
    spansIn(
      [
        turn(0, "unknown", "Hey Life."),
        turn(2, "me", "remind me to call the bank"),
      ],
      ""
    ).map((a) => [a.turns, a.quote, a.confidence])
  ).toStrictEqual([[[0, 1], "Hey Life. remind me to call the bank", "high"]]);
});

test("a greeting split across adjacent turns ('Hey' then 'Life, ...') forms one candidate, unless spoken by another", (): void => {
  expect(
    spansIn(
      [
        turn(0, "unknown", "Hey"),
        turn(6, "me", "Life, what is on my calendar today?"),
      ],
      ""
    ).map((a) => [a.turns, a.quote, a.confidence])
  ).toStrictEqual([
    [[0, 1], "Hey Life, what is on my calendar today?", "high"],
  ]);
  expect(
    spansIn([turn(0, "other", "Hey"), turn(2, "me", "Life is good")], "")
  ).toStrictEqual([]);
});

test("an accelerated trailing 'Hey' waits across separate polls so 'Life, ...' in the next job wakes as one ask", async (): Promise<void> => {
  const server = voiceServer({
    "/transcription-jobs/job-1/transcript": () => ({
      turns: [{ speakerId: NONE, text: "Hey" }],
    }),
    "/transcription-jobs/job-2/transcript": () => ({
      turns: [{ speakerId: "p-me", text: "Life, remind me to call the bank" }],
    }),
  });
  const store = voiceStore();
  apply(
    store,
    pageFixture({
      conversations: [conversation("c1", { closed: false })],
      jobs: [
        {
          captureEnd: "2026-10-19T10:00:01.000Z",
          captureStart: "2026-10-19T10:00:00.000Z",
          endedOnSilence: false,
          id: "job-1",
        },
      ],
      turns: [
        {
          ...fed(0, "2026-10-19T10:00:00.000Z", NONE, NONE, "c1", false),
          endAt: "2026-10-19T10:00:01.000Z",
          jobId: "job-1",
        },
      ],
    }),
    "2026-10-19T10:00:02.000Z"
  );
  try {
    expect(
      (
        await hear(
          store,
          "c1",
          "2026-10-19T10:00:00.000Z",
          Date.parse("2026-10-19T10:00:02Z")
        )
      ).heard
    ).toBe(false);
    expect(readTasks()).toHaveLength(0);

    apply(
      store,
      pageFixture({
        conversations: [conversation("c1", { closed: false })],
        jobs: [
          {
            captureEnd: "2026-10-19T10:00:06.000Z",
            captureStart: "2026-10-19T10:00:02.000Z",
            endedOnSilence: true,
            id: "job-2",
          },
        ],
        turns: [
          {
            ...fed(0, "2026-10-19T10:00:02.000Z", "p-me", "Me", "c1", true),
            endAt: "2026-10-19T10:00:06.000Z",
            jobId: "job-2",
          },
        ],
      }),
      "2026-10-19T10:00:37.000Z"
    );
    expect(
      (
        await hear(
          store,
          "c1",
          "2026-10-19T10:00:00.000Z",
          Date.parse("2026-10-19T10:00:37Z")
        )
      ).heard
    ).toBe(false);
    expect(readTasks()).toHaveLength(0);
    apply(
      store,
      pageFixture({
        turns: [{ ...fed(0, iso(0), "p-me", "Me", "c1", true), endAt: iso(1) }],
      }),
      iso(38)
    );
    await hear(store, "c1", "", AT + 38_000);
    expect(readTasks().map((t) => t.ask.instruction.quote)).toStrictEqual([
      "Hey Life, remind me to call the bank",
    ]);
  } finally {
    server.close();
    await rm(LEDGER, { force: true });
  }
});

test("an accelerated bare greeting waits across separate polls so a question 3 s later joins the ask", async (): Promise<void> => {
  const server = voiceServer({
    "/transcription-jobs/job-1/transcript": () => ({
      turns: [{ speakerId: "p-me", text: "Hey Life." }],
    }),
    "/transcription-jobs/job-2/transcript": () => ({
      turns: [{ speakerId: "p-me", text: "remind me to call the bank" }],
    }),
  });
  const store = voiceStore();
  apply(
    store,
    pageFixture({
      conversations: [conversation("c1", { closed: false })],
      jobs: [
        {
          captureEnd: "2026-10-19T10:00:02.000Z",
          captureStart: "2026-10-19T10:00:00.000Z",
          endedOnSilence: false,
          id: "job-1",
        },
      ],
      turns: [
        {
          ...fed(0, "2026-10-19T10:00:00.000Z", "p-me", "Me", "c1", true),
          endAt: "2026-10-19T10:00:02.000Z",
          jobId: "job-1",
        },
      ],
    }),
    "2026-10-19T10:00:03.000Z"
  );
  try {
    // Poll 1 (3 s) and Poll 2 (17 s): bare greeting on accelerated cut stays held until the
    // follow-up job closes on normal 30 s silence (38 s+).
    expect(
      (
        await hear(
          store,
          "c1",
          "2026-10-19T10:00:00.000Z",
          Date.parse("2026-10-19T10:00:03Z")
        )
      ).heard
    ).toBe(false);
    expect(
      (
        await hear(
          store,
          "c1",
          "2026-10-19T10:00:00.000Z",
          Date.parse("2026-10-19T10:00:17Z")
        )
      ).heard
    ).toBe(false);
    expect(readTasks()).toHaveLength(0);

    // Poll 3 (39 s): follow-up question (5-8 s) arrives after normal 30 s silence close; keeping original `from` joins both.
    apply(
      store,
      pageFixture({
        conversations: [conversation("c1", { closed: false })],
        jobs: [
          {
            captureEnd: "2026-10-19T10:00:08.000Z",
            captureStart: "2026-10-19T10:00:05.000Z",
            endedOnSilence: true,
            id: "job-2",
          },
        ],
        turns: [
          {
            ...fed(0, "2026-10-19T10:00:05.000Z", "p-me", "Me", "c1", true),
            endAt: "2026-10-19T10:00:08.000Z",
            jobId: "job-2",
          },
        ],
      }),
      "2026-10-19T10:00:39.000Z"
    );
    expect(
      (
        await hear(
          store,
          "c1",
          "2026-10-19T10:00:00.000Z",
          Date.parse("2026-10-19T10:00:39Z")
        )
      ).heard
    ).toBe(true);
    expect(readTasks().map((t) => t.ask.instruction.quote)).toStrictEqual([
      "Hey Life. remind me to call the bank",
    ]);
  } finally {
    server.close();
    await rm(LEDGER, { force: true });
  }
});

test("continuing after a 2 s pause on a fast-cut wake fires continuation asks within 15 s and stops on >15 s gap or bystander", async (): Promise<void> => {
  const server = voiceServer({
    "/transcription-jobs/job-1/transcript": () => ({
      turns: [
        { speakerId: "p-me", text: "Hey Life, I want to review the launch" },
      ],
    }),
    "/transcription-jobs/job-2/transcript": () => ({
      turns: [
        { speakerId: "p-me", text: "specifically the landing page copy" },
      ],
    }),
    "/transcription-jobs/job-3/transcript": () => ({
      turns: [{ speakerId: "p-me", text: "and also check the pricing table" }],
    }),
    "/transcription-jobs/job-4/transcript": () => ({
      turns: [{ speakerId: "p-me", text: "what is for dinner tonight" }],
    }),
    "/transcription-jobs/job-5/transcript": () => ({
      turns: [
        { speakerId: "p-me", text: "Hey Life, check my flights" },
        { speakerId: "p-other", text: "Hey, got a second?" },
        { speakerId: "p-me", text: "Yeah sure one sec" },
      ],
    }),
  });
  const store = voiceStore();
  // Poll 1: accelerated wake cut fires immediately on job-1 (0-10 s).
  apply(
    store,
    pageFixture({
      conversations: [conversation("c1", { closed: false })],
      jobs: [
        {
          captureEnd: "2026-10-19T10:00:10.000Z",
          captureStart: "2026-10-19T10:00:00.000Z",
          endedOnSilence: false,
          id: "job-1",
        },
      ],
      turns: [
        {
          ...fed(0, "2026-10-19T10:00:00.000Z", "p-me", "Me", "c1", true),
          endAt: "2026-10-19T10:00:10.000Z",
          jobId: "job-1",
        },
      ],
    }),
    "2026-10-19T10:00:13.000Z"
  );
  try {
    expect(
      (
        await hear(
          store,
          "c1",
          "2026-10-19T10:00:00.000Z",
          Date.parse("2026-10-19T10:00:13Z")
        )
      ).heard
    ).toBe(true);
    expect(readTasks()).toHaveLength(1);

    // Poll 2: job-2 arrives 3 s later (<= 15 s) with no second "Hey Life" -> continuation ask.
    apply(
      store,
      pageFixture({
        conversations: [conversation("c1", { closed: false })],
        jobs: [
          {
            captureEnd: "2026-10-19T10:00:20.000Z",
            captureStart: "2026-10-19T10:00:13.000Z",
            endedOnSilence: false,
            id: "job-2",
          },
        ],
        turns: [
          {
            ...fed(0, "2026-10-19T10:00:13.000Z", "p-me", "Me", "c1", true),
            endAt: "2026-10-19T10:00:20.000Z",
            jobId: "job-2",
          },
        ],
      }),
      "2026-10-19T10:00:25.000Z"
    );
    expect(
      (
        await hear(
          store,
          "c1",
          "2026-10-19T10:00:13.000Z",
          Date.parse("2026-10-19T10:00:25Z")
        )
      ).marked
    ).toBe(true);

    // Poll 3: job-3 arrives 4 s after job-2 -> chains another continuation ask.
    apply(
      store,
      pageFixture({
        conversations: [conversation("c1", { closed: false })],
        jobs: [
          {
            captureEnd: "2026-10-19T10:00:30.000Z",
            captureStart: "2026-10-19T10:00:24.000Z",
            endedOnSilence: true,
            id: "job-3",
          },
        ],
        turns: [
          {
            ...fed(0, "2026-10-19T10:00:24.000Z", "p-me", "Me", "c1", true),
            endAt: "2026-10-19T10:00:30.000Z",
            jobId: "job-3",
          },
        ],
      }),
      "2026-10-19T10:01:01.000Z"
    );
    await hear(
      store,
      "c1",
      "2026-10-19T10:00:24.000Z",
      Date.parse("2026-10-19T10:01:01Z")
    );

    // Poll 4: job-4 arrives 16 s after job-3 (> 15 s) -> NOT a continuation.
    apply(
      store,
      pageFixture({
        conversations: [conversation("c1", { closed: false })],
        jobs: [
          {
            captureEnd: "2026-10-19T10:00:50.000Z",
            captureStart: "2026-10-19T10:00:46.000Z",
            endedOnSilence: true,
            id: "job-4",
          },
        ],
        turns: [
          {
            ...fed(0, "2026-10-19T10:00:46.000Z", "p-me", "Me", "c1", true),
            endAt: "2026-10-19T10:00:50.000Z",
            jobId: "job-4",
          },
        ],
      }),
      "2026-10-19T10:01:21.000Z"
    );
    await hear(
      store,
      "c1",
      "2026-10-19T10:00:46.000Z",
      Date.parse("2026-10-19T10:01:21Z")
    );

    expect(
      readTasks().map((t) => ({
        quote: t.ask.instruction.quote,
        trigger: t.ask.after.trigger,
      }))
    ).toStrictEqual([
      {
        quote: "Hey Life, I want to review the launch",
        trigger: undefined,
      },
      {
        quote: "specifically the landing page copy",
        trigger: "continuation",
      },
      {
        quote: "and also check the pricing table",
        trigger: "continuation",
      },
    ]);

    // Bystander between wake and owner's reply blocks continuation.
    apply(
      store,
      pageFixture({
        conversations: [conversation("c2", { closed: false })],
        jobs: [
          {
            captureEnd: "2026-10-19T10:05:10.000Z",
            captureStart: "2026-10-19T10:05:00.000Z",
            endedOnSilence: true,
            id: "job-5",
          },
        ],
        turns: [
          {
            ...fed(0, "2026-10-19T10:05:00.000Z", "p-me", "Me", "c2", true),
            endAt: "2026-10-19T10:05:03.000Z",
            jobId: "job-5",
          },
          {
            ...fed(
              1,
              "2026-10-19T10:05:04.000Z",
              "p-other",
              "Other",
              "c2",
              false
            ),
            endAt: "2026-10-19T10:05:06.000Z",
            jobId: "job-5",
          },
          {
            ...fed(2, "2026-10-19T10:05:07.000Z", "p-me", "Me", "c2", true),
            endAt: "2026-10-19T10:05:10.000Z",
            jobId: "job-5",
          },
        ],
      }),
      "2026-10-19T10:05:40.000Z"
    );
    await hear(
      store,
      "c2",
      "2026-10-19T10:05:00.000Z",
      Date.parse("2026-10-19T10:05:40Z")
    );
    await hear(
      store,
      "c2",
      "2026-10-19T10:05:07.000Z",
      Date.parse("2026-10-19T10:05:45Z")
    );
    expect(readTasks().map((t) => t.ask.instruction.quote)).toStrictEqual([
      "Hey Life, I want to review the launch",
      "specifically the landing page copy",
      "and also check the pricing table",
      "Hey Life, check my flights",
    ]);
  } finally {
    server.close();
    await rm(LEDGER, { force: true });
  }
});

test("an unattributed misheard wake ('Hey Live') within 15 s of a prior wake never becomes a high-confidence continuation", async (): Promise<void> => {
  const server = voiceServer({
    "/transcription-jobs/job-1/transcript": () => ({
      turns: [{ speakerId: "p-me", text: "Hey Life, check my calendar" }],
    }),
    "/transcription-jobs/job-2/transcript": () => ({
      turns: [{ speakerId: NONE, text: "Hey Live, buy milk" }],
    }),
  });
  const store = voiceStore();
  apply(
    store,
    pageFixture({
      conversations: [conversation("c1", { closed: false })],
      jobs: [
        {
          captureEnd: "2026-10-19T10:00:05.000Z",
          captureStart: "2026-10-19T10:00:00.000Z",
          endedOnSilence: false,
          id: "job-1",
        },
      ],
      turns: [
        {
          ...fed(0, "2026-10-19T10:00:00.000Z", "p-me", "Me", "c1", true),
          endAt: "2026-10-19T10:00:05.000Z",
          jobId: "job-1",
        },
      ],
    }),
    "2026-10-19T10:00:08.000Z"
  );
  try {
    await hear(
      store,
      "c1",
      "2026-10-19T10:00:00.000Z",
      Date.parse("2026-10-19T10:00:08Z")
    );
    expect(readTasks()).toHaveLength(1);

    apply(
      store,
      pageFixture({
        conversations: [conversation("c1", { closed: false })],
        jobs: [
          {
            captureEnd: "2026-10-19T10:00:12.000Z",
            captureStart: "2026-10-19T10:00:08.000Z",
            endedOnSilence: true,
            id: "job-2",
          },
        ],
        turns: [
          {
            ...fed(0, "2026-10-19T10:00:08.000Z", NONE, NONE, "c1", false),
            endAt: "2026-10-19T10:00:12.000Z",
            jobId: "job-2",
          },
        ],
      }),
      "2026-10-19T10:00:15.000Z"
    );
    // Must hold for naming wait instead of firing as a high-confidence continuation.
    expect(
      (
        await hear(
          store,
          "c1",
          "2026-10-19T10:00:08.000Z",
          Date.parse("2026-10-19T10:00:15Z")
        )
      ).heard
    ).toBe(false);
    expect(readTasks()).toHaveLength(1);
  } finally {
    server.close();
    await rm(LEDGER, { force: true });
  }
});

test("a late speaker update moving from back to an already-asked wake still asks uncovered continuation turns even with shifted indices", async (): Promise<void> => {
  const server = voiceServer({
    "/transcription-jobs/job-0/transcript": () => ({
      turns: [{ speakerId: "p-other", text: "Earlier chatter" }],
    }),
    "/transcription-jobs/job-1/transcript": () => ({
      turns: [{ speakerId: "p-me", text: "Hey Life, review the launch" }],
    }),
    "/transcription-jobs/job-2/transcript": () => ({
      turns: [{ speakerId: "p-me", text: "specifically the landing page" }],
    }),
  });
  const store = voiceStore();
  // Poll 1: owner wake on job-1 fires at once.
  apply(
    store,
    pageFixture({
      conversations: [conversation("c1", { closed: false })],
      jobs: [
        {
          captureEnd: "2026-10-19T10:00:10.000Z",
          captureStart: "2026-10-19T10:00:00.000Z",
          endedOnSilence: false,
          id: "job-1",
        },
      ],
      turns: [
        {
          ...fed(0, "2026-10-19T10:00:00.000Z", "p-me", "Me", "c1", true),
          endAt: "2026-10-19T10:00:10.000Z",
          jobId: "job-1",
        },
      ],
    }),
    "2026-10-19T10:00:12.000Z"
  );
  try {
    await hear(
      store,
      "c1",
      "2026-10-19T10:00:00.000Z",
      Date.parse("2026-10-19T10:00:12Z")
    );
    expect(readTasks()).toHaveLength(1);

    // Poll 2: earlier turn inserted (shifting indices), late speaker update names job-1 as owner (from = job-1.at), and job-2 arrives.
    apply(
      store,
      pageFixture({
        conversations: [conversation("c1", { closed: false })],
        jobs: [
          {
            captureEnd: "2026-10-19T09:59:55.000Z",
            captureStart: "2026-10-19T09:59:50.000Z",
            endedOnSilence: true,
            id: "job-0",
          },
          {
            captureEnd: "2026-10-19T10:00:10.000Z",
            captureStart: "2026-10-19T10:00:00.000Z",
            endedOnSilence: false,
            id: "job-1",
          },
          {
            captureEnd: "2026-10-19T10:00:20.000Z",
            captureStart: "2026-10-19T10:00:13.000Z",
            endedOnSilence: true,
            id: "job-2",
          },
        ],
        turns: [
          {
            ...fed(
              0,
              "2026-10-19T09:59:50.000Z",
              "p-other",
              "Other",
              "c1",
              false
            ),
            endAt: "2026-10-19T09:59:55.000Z",
            jobId: "job-0",
          },
          {
            ...fed(0, "2026-10-19T10:00:00.000Z", "p-me", "Me", "c1", true),
            endAt: "2026-10-19T10:00:10.000Z",
            jobId: "job-1",
          },
          {
            ...fed(0, "2026-10-19T10:00:13.000Z", "p-me", "Me", "c1", true),
            endAt: "2026-10-19T10:00:20.000Z",
            jobId: "job-2",
          },
        ],
      }),
      "2026-10-19T10:00:51.000Z"
    );
    await hear(
      store,
      "c1",
      "2026-10-19T10:00:00.000Z",
      Date.parse("2026-10-19T10:00:51Z")
    );
    expect(
      readTasks().map((t) => ({
        quote: t.ask.instruction.quote,
        trigger: t.ask.after.trigger,
      }))
    ).toStrictEqual([
      { quote: "Hey Life, review the launch", trigger: undefined },
      { quote: "specifically the landing page", trigger: "continuation" },
    ]);
  } finally {
    server.close();
    await rm(LEDGER, { force: true });
  }
});

test("reassigning an unattributed continuation to another speaker via feed poll leaves it unmarked and preserves unrelated marks", async (): Promise<void> => {
  let pageNum = 0;
  const server = voiceServer({
    "/changes": () => {
      pageNum += 1;
      if (pageNum === 1) {
        return pageFixture({
          conversations: [conversation("c1", { closed: false })],
          cursor: "1",
          jobs: [
            {
              captureEnd: "2026-10-19T10:00:10.000Z",
              captureStart: "2026-10-19T10:00:00.000Z",
              endedOnSilence: false,
              id: "job-1",
            },
            {
              captureEnd: "2026-10-19T10:00:45.000Z",
              captureStart: "2026-10-19T10:00:40.000Z",
              endedOnSilence: true,
              id: "job-other",
            },
          ],
          turns: [
            {
              ...fed(0, "2026-10-19T10:00:00.000Z", NONE, NONE, "c1", false),
              endAt: "2026-10-19T10:00:10.000Z",
              jobId: "job-1",
            },
            {
              ...fed(0, "2026-10-19T10:00:40.000Z", "p-me", "Me", "c1", true),
              endAt: "2026-10-19T10:00:45.000Z",
              jobId: "job-other",
            },
          ],
        });
      }
      if (pageNum === 2) {
        // Poll 2 brings an unattributed continuation turn 3 s after job-1.
        return pageFixture({
          conversations: [conversation("c1", { closed: false })],
          cursor: "2",
          jobs: [
            {
              captureEnd: "2026-10-19T10:00:18.000Z",
              captureStart: "2026-10-19T10:00:13.000Z",
              endedOnSilence: true,
              id: "job-2",
            },
          ],
          turns: [
            {
              ...fed(0, "2026-10-19T10:00:13.000Z", NONE, NONE, "c1", false),
              endAt: "2026-10-19T10:00:18.000Z",
              jobId: "job-2",
            },
          ],
        });
      }
      // Poll 3 names job-1:0 as owner AND reassigns job-2:0 to another speaker in the same page.
      return pageFixture({
        conversations: [conversation("c1", { closed: false })],
        cursor: "3",
        jobs: [
          {
            captureEnd: "2026-10-19T10:00:10.000Z",
            captureStart: "2026-10-19T10:00:00.000Z",
            endedOnSilence: false,
            id: "job-1",
          },
          {
            captureEnd: "2026-10-19T10:00:18.000Z",
            captureStart: "2026-10-19T10:00:13.000Z",
            endedOnSilence: true,
            id: "job-2",
          },
        ],
        turns: [
          {
            ...fed(0, "2026-10-19T10:00:00.000Z", "p-me", "Me", "c1", true),
            endAt: "2026-10-19T10:00:10.000Z",
            jobId: "job-1",
          },
          {
            ...fed(
              0,
              "2026-10-19T10:00:13.000Z",
              "p-other",
              "Other",
              "c1",
              false
            ),
            endAt: "2026-10-19T10:00:18.000Z",
            jobId: "job-2",
          },
        ],
      });
    },
    "/transcription-jobs/job-1/transcript": () => ({
      turns: [{ speakerId: "p-me", text: "Hey Life, review the launch" }],
    }),
    "/transcription-jobs/job-2/transcript": () => ({
      turns: [{ speakerId: NONE, text: "also check the banner" }],
    }),
    "/transcription-jobs/job-other/transcript": () => ({
      turns: [{ speakerId: "p-me", text: "Hey OtherAgent, status" }],
    }),
  });
  const store = voiceStore();
  try {
    await poll(store, 0);
    // Preserve an unrelated pre-existing mark for another agent.
    store.db.run(
      "insert or replace into marks (job_id, turn_index, refs) values (?, ?, ?)",
      ["job-other", 0, JSON.stringify(["job-other:0"])]
    );
    await hear(
      store,
      "c1",
      "2026-10-19T10:00:00.000Z",
      Date.parse("2026-10-19T10:00:11Z")
    );
    // Poll 2 brings job-2 as an unattributed continuation and holds it.
    await poll(store, 0);
    await hear(
      store,
      "c1",
      "2026-10-19T10:00:13.000Z",
      Date.parse("2026-10-19T10:00:19Z")
    );
    const marksOf = () =>
      store.db
        .query<{ job_id: string; turn_index: number }, []>(
          "select job_id, turn_index from marks order by job_id"
        )
        .all()
        .map((r) => `${r.job_id}:${r.turn_index}`);
    expect(marksOf()).toStrictEqual(["job-other:0"]);

    // Poll 3 reassigns job-2:0 to another speaker AND names earlier job-1:0 as owner in one page.
    // fold() keeps earliest from (job-1:0), and hear() still excludes job-2:0 while preserving job-other:0.
    const third = await poll(store, 0);
    const pending: Pending = new Map();
    fold(pending, third.owner, Date.parse("2026-10-19T10:00:50Z"));
    const foldedFrom = pending.get("c1")?.from ?? "";
    expect(foldedFrom).toBe("2026-10-19T10:00:00.000Z");
    await hear(store, "c1", foldedFrom, Date.parse("2026-10-19T10:00:50Z"));
    expect(marksOf()).toStrictEqual(["job-1:0", "job-other:0"]);
  } finally {
    server.close();
    await rm(LEDGER, { force: true });
  }
});

test("a wake-marked verified owner turn starting with 'Life' wakes even when overlapping speech swallowed 'Hey', without false triggers or duplicates", async (): Promise<void> => {
  const server = voiceServer({
    "/transcription-jobs/job-overlap/transcript": () => ({
      turns: [
        { speakerId: "p-other", text: "Hey voilà ce que je te disais" },
        {
          speakerId: "p-me",
          text: "Life, how's the weather today in Toulouse?",
        },
        { speakerId: "p-me", text: "Life is great when the sun is out." },
      ],
    }),
    "/transcription-jobs/job-split/transcript": () => ({
      turns: [
        { speakerId: "p-me", text: "Hey" },
        { speakerId: "p-me", text: "Life, remind me to call the bank" },
      ],
    }),
    "/transcription-jobs/job-late/transcript": () => ({
      turns: [{ speakerId: NONE, text: "Life, check my flights" }],
    }),
    "/transcription-jobs/job-cont/transcript": () => ({
      turns: [{ speakerId: "p-me", text: "for tomorrow morning" }],
    }),
  });
  const store = voiceStore();
  // 1. Overlapping speaker swallowed "Hey"; owner's turn starts with "Life, ..." overlapping wakeRange.
  //    A later turn "Life is great..." 10 s after wakeRange must NOT wake.
  apply(
    store,
    pageFixture({
      conversations: [conversation("c-overlap", { closed: false })],
      jobs: [
        {
          captureEnd: "2026-10-19T10:00:30.000Z",
          captureStart: "2026-10-19T10:00:00.000Z",
          endedOnSilence: true,
          id: "job-overlap",
          wakeRange: {
            end: "2026-10-19T10:00:11.200Z",
            start: "2026-10-19T10:00:09.800Z",
          },
        },
      ],
      turns: [
        {
          ...fed(
            0,
            "2026-10-19T10:00:05.000Z",
            "p-other",
            "Other",
            "c-overlap",
            false
          ),
          endAt: "2026-10-19T10:00:10.000Z",
          jobId: "job-overlap",
        },
        {
          ...fed(
            1,
            "2026-10-19T10:00:10.100Z",
            "p-me",
            "Me",
            "c-overlap",
            true
          ),
          endAt: "2026-10-19T10:00:12.500Z",
          jobId: "job-overlap",
        },
        {
          ...fed(
            2,
            "2026-10-19T10:00:29.000Z",
            "p-me",
            "Me",
            "c-overlap",
            true
          ),
          endAt: "2026-10-19T10:00:31.000Z",
          jobId: "job-overlap",
        },
      ],
    }),
    "2026-10-19T10:01:02.000Z"
  );
  // 2. Adjacent split greeting ("Hey" + "Life, ...") with wakeRange must still emit exactly ONE ask.
  apply(
    store,
    pageFixture({
      conversations: [conversation("c-split", { closed: false })],
      jobs: [
        {
          captureEnd: "2026-10-19T10:02:06.000Z",
          captureStart: "2026-10-19T10:02:00.000Z",
          endedOnSilence: true,
          id: "job-split",
          wakeRange: {
            end: "2026-10-19T10:02:02.500Z",
            start: "2026-10-19T10:02:00.500Z",
          },
        },
      ],
      turns: [
        {
          ...fed(0, "2026-10-19T10:02:00.000Z", "p-me", "Me", "c-split", true),
          endAt: "2026-10-19T10:02:01.000Z",
          jobId: "job-split",
        },
        {
          ...fed(1, "2026-10-19T10:02:01.200Z", "p-me", "Me", "c-split", true),
          endAt: "2026-10-19T10:02:06.000Z",
          jobId: "job-split",
        },
      ],
    }),
    "2026-10-19T10:02:37.000Z"
  );
  // 3. Unattributed "Life, ..." does NOT wake until late attribution names the owner, and then supports continuation.
  apply(
    store,
    pageFixture({
      conversations: [conversation("c-late", { closed: false })],
      jobs: [
        {
          captureEnd: "2026-10-19T10:04:05.000Z",
          captureStart: "2026-10-19T10:04:00.000Z",
          endedOnSilence: false,
          id: "job-late",
          wakeRange: {
            end: "2026-10-19T10:04:01.500Z",
            start: "2026-10-19T10:04:00.000Z",
          },
        },
      ],
      turns: [
        {
          ...fed(0, "2026-10-19T10:04:00.000Z", NONE, NONE, "c-late", false),
          endAt: "2026-10-19T10:04:05.000Z",
          jobId: "job-late",
        },
      ],
    }),
    "2026-10-19T10:04:08.000Z"
  );
  try {
    await hear(
      store,
      "c-overlap",
      "2026-10-19T10:00:05.000Z",
      Date.parse("2026-10-19T10:01:02Z")
    );
    await hear(
      store,
      "c-split",
      "2026-10-19T10:02:00.000Z",
      Date.parse("2026-10-19T10:02:37Z")
    );
    await hear(
      store,
      "c-late",
      "2026-10-19T10:04:00.000Z",
      Date.parse("2026-10-19T10:04:08Z")
    );
    expect(readTasks().map((t) => t.ask.instruction.quote)).toStrictEqual([
      "Life, how's the weather today in Toulouse?",
      "Hey Life, remind me to call the bank",
    ]);
    // Both overlapping wake-marked asks carry their own mark's start (the phone's key for its ask's state); a later
    // "Hey Life" 20 s outside wakeRange must NOT.
    expect(readTasks().map((t) => t.ask.after.wakeStart)).toStrictEqual([
      "2026-10-19T10:00:09.800Z",
      "2026-10-19T10:02:00.500Z",
    ]);
    const lateWakeServer = voiceServer({
      "/transcription-jobs/job-far-wake/transcript": () => ({
        turns: [
          { speakerId: "p-me", text: "talking about something else" },
          { speakerId: "p-me", text: "Hey Life, check my mail" },
        ],
      }),
    });
    try {
      apply(
        store,
        pageFixture({
          conversations: [conversation("c-far", { closed: false })],
          jobs: [
            {
              captureEnd: "2026-10-19T10:03:25.000Z",
              captureStart: "2026-10-19T10:03:00.000Z",
              endedOnSilence: true,
              id: "job-far-wake",
              wakeRange: {
                end: "2026-10-19T10:03:02.000Z",
                start: "2026-10-19T10:03:00.500Z",
              },
            },
          ],
          turns: [
            {
              ...fed(
                0,
                "2026-10-19T10:03:00.000Z",
                "p-me",
                "Me",
                "c-far",
                true
              ),
              endAt: "2026-10-19T10:03:05.000Z",
              jobId: "job-far-wake",
            },
            {
              ...fed(
                1,
                "2026-10-19T10:03:20.000Z",
                "p-me",
                "Me",
                "c-far",
                true
              ),
              endAt: "2026-10-19T10:03:25.000Z",
              jobId: "job-far-wake",
            },
          ],
        }),
        "2026-10-19T10:03:56.000Z"
      );
      await hear(
        store,
        "c-far",
        "2026-10-19T10:03:00.000Z",
        Date.parse("2026-10-19T10:03:56Z")
      );
      expect(readTasks().at(-1)?.ask.instruction.quote).toBe(
        "Hey Life, check my mail"
      );
      expect(readTasks().at(-1)?.ask.after.wakeStart).toBeUndefined();
    } finally {
      lateWakeServer.close();
    }

    // Late attribution names job-late as owner, and job-cont arrives 3 s later.
    apply(
      store,
      pageFixture({
        conversations: [conversation("c-late", { closed: false })],
        jobs: [
          {
            captureEnd: "2026-10-19T10:04:12.000Z",
            captureStart: "2026-10-19T10:04:08.000Z",
            endedOnSilence: true,
            id: "job-cont",
          },
        ],
        turns: [
          {
            ...fed(0, "2026-10-19T10:04:00.000Z", "p-me", "Me", "c-late", true),
            endAt: "2026-10-19T10:04:05.000Z",
            jobId: "job-late",
          },
          {
            ...fed(0, "2026-10-19T10:04:08.000Z", "p-me", "Me", "c-late", true),
            endAt: "2026-10-19T10:04:12.000Z",
            jobId: "job-cont",
          },
        ],
      }),
      "2026-10-19T10:04:43.000Z"
    );
    await hear(
      store,
      "c-late",
      "2026-10-19T10:04:00.000Z",
      Date.parse("2026-10-19T10:04:43Z")
    );
    expect(readTasks().map((t) => t.ask.instruction.quote)).toStrictEqual([
      "Life, how's the weather today in Toulouse?",
      "Hey Life, remind me to call the bank",
      "Hey Life, check my mail",
      "Life, check my flights for tomorrow morning",
    ]);

    // 4. An accelerated cut holding only a wake-marked "Life." waits for the question instead of dispatching empty.
    const bareServer = voiceServer({
      "/transcription-jobs/job-bare-life/transcript": () => ({
        turns: [{ speakerId: "p-me", text: "Life." }],
      }),
      "/transcription-jobs/job-bare-q/transcript": () => ({
        turns: [{ speakerId: "p-me", text: "what is on my calendar?" }],
      }),
    });
    try {
      apply(
        store,
        pageFixture({
          conversations: [conversation("c-bare-life", { closed: false })],
          jobs: [
            {
              captureEnd: "2026-10-19T10:06:02.000Z",
              captureStart: "2026-10-19T10:06:00.000Z",
              endedOnSilence: false,
              id: "job-bare-life",
              wakeRange: {
                end: "2026-10-19T10:06:01.500Z",
                start: "2026-10-19T10:06:00.000Z",
              },
            },
          ],
          turns: [
            {
              ...fed(
                0,
                "2026-10-19T10:06:00.000Z",
                "p-me",
                "Me",
                "c-bare-life",
                true
              ),
              endAt: "2026-10-19T10:06:02.000Z",
              jobId: "job-bare-life",
            },
          ],
        }),
        "2026-10-19T10:06:05.000Z"
      );
      expect(
        (
          await hear(
            store,
            "c-bare-life",
            "2026-10-19T10:06:00.000Z",
            Date.parse("2026-10-19T10:06:05Z")
          )
        ).heard
      ).toBe(false);
      expect(readTasks()).toHaveLength(4);

      apply(
        store,
        pageFixture({
          conversations: [conversation("c-bare-life", { closed: false })],
          jobs: [
            {
              captureEnd: "2026-10-19T10:06:08.000Z",
              captureStart: "2026-10-19T10:06:05.000Z",
              endedOnSilence: true,
              id: "job-bare-q",
            },
          ],
          turns: [
            {
              ...fed(
                0,
                "2026-10-19T10:06:05.000Z",
                "p-me",
                "Me",
                "c-bare-life",
                true
              ),
              endAt: "2026-10-19T10:06:08.000Z",
              jobId: "job-bare-q",
            },
          ],
        }),
        "2026-10-19T10:06:39.000Z"
      );
      expect(
        (
          await hear(
            store,
            "c-bare-life",
            "2026-10-19T10:06:00.000Z",
            Date.parse("2026-10-19T10:06:39Z")
          )
        ).heard
      ).toBe(true);
      expect(readTasks().at(-1)?.ask.instruction.quote).toBe(
        "Life. what is on my calendar?"
      );
    } finally {
      bareServer.close();
    }
  } finally {
    server.close();
    await rm(LEDGER, { force: true });
  }
});

test("an unknown wake waits independently of a verified mishearing, then expires without words", async (): Promise<void> => {
  const server = voiceServer({
    "/transcription-jobs/job-1/transcript": () => ({
      turns: [
        { speakerId: NONE, text: "hey Life, water the plant" },
        { speakerId: NONE, text: "hey Live, call the bank" },
      ],
    }),
  });
  const store = voiceStore();
  apply(
    store,
    pageFixture({
      turns: [
        fed(0, "2026-10-19T10:00:00.000Z", NONE, NONE),
        fed(1, "2026-10-19T10:00:20.000Z", "p-me", "Me", "c1", true),
      ],
    }),
    "2026-10-19T10:00:30.000Z"
  );
  try {
    expect(
      (await hear(store, "c1", "", Date.parse("2026-10-19T10:00:31Z"))).heard
    ).toBe(false);
    expect(readTasks()).toHaveLength(1);
    await hear(store, "c1", "", AT + 70_000);
    expect(
      readTasks().map((t) => [t.ask.instruction.quote, t.ask.after.confidence])
    ).toStrictEqual([
      ["hey Live, call the bank", "low"],
      ["", "low"],
    ]);
  } finally {
    server.close();
    await rm(LEDGER, { force: true });
  }
});

test("his misheard wake with no speaker yet waits for lifelog to name him", async (): Promise<void> => {
  const server = voiceServer({
    "/transcription-jobs/job-1/transcript": () => ({
      turns: [{ speakerId: NONE, text: "hey Live, buy milk" }],
    }),
  });
  const store = voiceStore();
  const at = "2026-10-19T10:00:00.000Z";
  apply(
    store,
    pageFixture({ turns: [fed(0, at, NONE, NONE)] }),
    "2026-10-19T10:00:30.000Z"
  );
  const quotes = (): string[] =>
    readTasks().map((t) => t.ask.instruction.quote);
  try {
    expect(
      (await hear(store, "c1", "", Date.parse("2026-10-19T10:00:50Z"))).heard
    ).toBe(false);
    expect(quotes()).toStrictEqual([]);
    apply(
      store,
      pageFixture({ turns: [fed(0, at, "p-me", "Me", "c1", true)] }),
      "2026-10-19T10:00:55.000Z"
    );
    expect(
      (await hear(store, "c1", "", Date.parse("2026-10-19T10:01:00Z"))).heard
    ).toBe(true);
    expect(quotes()).toStrictEqual(["hey Live, buy milk"]);
  } finally {
    server.close();
    await rm(LEDGER, { force: true });
  }
});

test("a failed word fetch throws, so the watcher hears it again: never read as silence", async (): Promise<void> => {
  const server = voiceServer({});
  const store = voiceStore();
  apply(
    store,
    pageFixture({
      turns: [fed(0, "2026-10-19T10:00:00.000Z", NONE, NONE, "c1", true)],
    })
  );
  await expect(hear(store, "c1", "")).rejects.toThrow("404");
  server.close();
});

test("his ask heard in a conversation is also marked, its whole span; heard again from later, the earlier mark stays", async (): Promise<void> => {
  const server = voiceServer({
    "/transcription-jobs/job-1/transcript": () => ({
      turns: [
        { speakerId: NONE, text: "hey Life, the stones are for Nina" },
        { speakerId: NONE, text: "and the vote is Sunday" },
        { speakerId: NONE, text: "ok" },
      ],
    }),
  });
  const store = voiceStore();
  apply(
    store,
    pageFixture({
      conversations: [conversation("c1")],
      turns: [
        fed(0, "2026-10-19T10:00:00.000Z", "p-me", "Me", "c1", true),
        fed(1, "2026-10-19T10:00:05.000Z", "p-me", "Me", "c1", true),
        fed(2, "2026-10-19T10:00:10.000Z", "p-ana", "Ana"),
      ],
    }),
    "2026-10-19T10:00:30.000Z"
  );
  const marked = () =>
    readConversations(store, new Date("2026-10-01"))[0]?.turns[0]?.marks;
  try {
    expect(
      (await hear(store, "c1", "", Date.parse("2026-10-19T10:05:00Z"))).marked
    ).toBe(true);
    expect(marked()).toStrictEqual([
      "job-1:0@2026-10-19T10:00:00.000Z",
      "job-1:1@2026-10-19T10:00:05.000Z",
    ]);
    await hear(
      store,
      "c1",
      "2026-10-19T10:00:10.000Z",
      Date.parse("2026-10-19T10:06:00Z")
    );
    expect(marked()).toHaveLength(2);
    // The same span is his one ask.
    expect(readTasks().map((t) => t.ask.instruction.quote)).toStrictEqual([
      "hey Life, the stones are for Nina and the vote is Sunday",
    ]);
  } finally {
    server.close();
    await rm(LEDGER, { force: true });
  }
});

test('"hey Life" heard is one ask of the agent service, from the conversation it was said in', async (): Promise<void> => {
  const server = voiceServer({
    "/transcription-jobs/job-1/transcript": () => ({
      turns: [{ speakerId: NONE, text: "hey Life, book the test dentist" }],
    }),
  });
  const store = voiceStore();
  apply(
    store,
    pageFixture({
      conversations: [conversation("c1")],
      turns: [fed(0, "2026-10-19T10:00:00.000Z", "p-me", "Me", "c1", true)],
    }),
    "2026-10-19T10:00:30.000Z"
  );
  try {
    await hear(store, "c1", "", Date.parse("2026-10-19T10:05:00Z"));
    expect(
      readTasks().map((t) => [t.ask.after.agent, t.ask.after.conversation])
    ).toStrictEqual([[AGENT_SERVICE_ID, "c1"]]);
  } finally {
    server.close();
    await rm(LEDGER, { force: true });
  }
});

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
      expect(tasks[0]?.ask.after.turns).toStrictEqual([1, 2]);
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
  test("hearPress deduplicates simultaneous spoken wake and duplicate press, while allowing two distinct identical asks", async (): Promise<void> => {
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
        "What time is it?",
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
    test(`one request across both routes and replay (wake first: ${wakeFirst})`, async (): Promise<void> => {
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
        expect(result.heard).toBe(wakeFirst);
        expect((await hearPress(store, again, now, pending)).heard).toBe(
          wakeFirst
        );
        expect(readTasks()).toHaveLength(Number(wakeFirst));
        await hear(store, "c1", "", now);
        expect((await hearPress(store, press, now)).heard).toBe(true);
        expect((await hearPress(store, again, now)).heard).toBe(true);
        await hear(store, "c1", "", now);
        await hearPress(store, press, now);
        const tasks = readTasks();
        expect(tasks).toHaveLength(1);
        expect(tasks[0]?.ask.instruction.quote).toBe(
          "Hey Life, what time is it?"
        );
        expect(tasks[0]?.ask.after.trigger).toBeUndefined();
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
        if (named) {
          expect(first.heard).toBe(false);
          expect(readTasks()).toHaveLength(0);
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
        expect(readTasks().map((t) => t.ask.after.confidence)).toStrictEqual([
          named || Date.parse(pressedAt) === AT + 22_600 ? "low" : "high",
        ]);
        expect(readTasks()[0]?.ask.instruction.quote).toBe(
          !named && Date.parse(pressedAt) === AT + 22_600
            ? ""
            : `${greeting} ${question}`
        );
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
      expect(readTasks()).toHaveLength(1);
      db.run("insert into thread_entry (ask_key, asked_at) values (?, ?)", [
        key,
        iso(0),
      ]);
      await hearPress(store, pressAt("running", "2026-10-19T10:00:33Z"), now);
      expect(readTasks()).toHaveLength(1);
      db.run("update thread_entry set answered_at = ? where ask_key = ?", [
        "2026-10-19T10:00:42Z",
        key,
      ]);
      await hearPress(store, pressAt("delayed", "2026-10-19T10:00:39Z"), now);
      expect(readTasks()).toHaveLength(1);
      await hearPress(store, pressAt("p-empty", "2026-10-19T10:00:50Z"), now);
      await hearPress(store, pressAt("p-new", "2026-10-19T10:01:23Z"), now);
      expect(readTasks().map((t) => t.ask.after.noFreshSpeech)).toStrictEqual([
        undefined,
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
  test("hearPress handles no fresh speech and bystander speech truthfully, and asks his press over an unnamed voice at once, high", async (): Promise<void> => {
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
      expect(tasks[1]?.ask.after.bystanderSpeech).toBe(true);
      expect(tasks[1]?.ask.after.confidence).toBe("low");
      expect(tasks[1]?.ask.instruction.quote).toBe("");
      expect(tasks[2]?.ask.after.confidence).toBe("high");
      expect(tasks[2]?.ask.instruction.quote).toBe("Remind me about the call");
    } finally {
      server.close();
      await rm(LEDGER, { force: true });
    }
  });
});

for (const separate of [false, true]) {
  test(`unverified follow-up never becomes owner words (separate poll: ${separate})`, async () => {
    const server = voiceServer({
      "/transcription-jobs/job-1/transcript": () => ({
        turns: [
          { text: "Hey Life, check the list" },
          { text: "send it" },
          { text: "Hey Life, check the time" },
        ],
      }),
    });
    const store = voiceStore();
    const owner = fed(0, iso(0), "p-me", "Me", "c1", true);
    try {
      if (separate) {
        apply(store, pageFixture({ turns: [owner] }), iso(1));
        await hear(store, "c1", "", AT + 1000);
      }
      apply(
        store,
        pageFixture({
          turns: [
            owner,
            fed(1, iso(4), NONE, NONE),
            fed(2, iso(8), "p-me", "Me", "c1", true),
          ],
        }),
        iso(10)
      );
      const from = separate ? iso(4) : "";
      expect((await hear(store, "c1", from, AT + 11_000)).heard).toBe(false);
      const quotes = () => readTasks().map((t) => t.ask.instruction.quote);
      expect(quotes()).toEqual([
        ...(separate ? ["Hey Life, check the list"] : []),
        "Hey Life, check the time",
      ]);
      await hear(store, "c1", from, AT + 50_000);
      expect(quotes().at(-1)).toBe("");
      apply(
        store,
        pageFixture({ turns: [fed(1, iso(4), "p-me", "Me", "c1", true)] }),
        iso(51)
      );
      await hear(store, "c1", "", AT + 52_000);
      expect(quotes().join(" ")).not.toContain("send it");
    } finally {
      server.close();
      await rm(LEDGER, { force: true });
    }
  });
}

for (const [bundled, speaker] of [
  [false, "unknown"],
  [true, "unknown"],
  [true, "owner"],
  [true, "guest"],
] as const) {
  test(`restart at an already heard continuation still checks its new tail (bundled: ${bundled}, ${speaker})`, async () => {
    const server = voiceServer({
      "/transcription-jobs/job-1/transcript": () => ({
        turns: [
          { text: "Hey Life, check the list" },
          { text: "for today" },
          { text: "send it" },
        ],
      }),
    });
    const store = voiceStore();
    try {
      apply(
        store,
        pageFixture({ turns: [fed(0, iso(0), "p-me", "Me", "c1", true)] }),
        iso(1)
      );
      if (!bundled) await hear(store, "c1", "", AT + 1000);
      apply(
        store,
        pageFixture({ turns: [fed(1, iso(4), "p-me", "Me", "c1", true)] }),
        iso(6)
      );
      await hear(store, "c1", bundled ? "" : iso(4), AT + 6000);
      apply(
        store,
        pageFixture({ turns: [fed(2, iso(8), NONE, NONE)] }),
        iso(602)
      );
      const from = resumed(store, AT + 603_000).get("c1")?.from ?? "";
      expect(from).toBe(iso(4));
      expect((await hear(store, "c1", from, AT + 603_000)).heard).toBe(false);
      if (speaker !== "unknown") {
        apply(
          store,
          pageFixture({
            turns: [
              fed(2, iso(8), speaker, speaker, "c1", speaker === "owner"),
            ],
          }),
          iso(605)
        );
        await hear(store, "c1", from, AT + 606_000);
      }
      await hear(store, "c1", from, AT + 642_000);
      await hear(store, "c1", from, AT + 643_000);
      expect(
        readTasks().map((t) => [
          t.ask.instruction.quote,
          t.ask.after.confidence,
        ])
      ).toEqual([
        ...(bundled
          ? [["Hey Life, check the list for today", "high"]]
          : [
              ["Hey Life, check the list", "high"],
              ["for today", "high"],
            ]),
        ...(speaker === "guest"
          ? []
          : [speaker === "owner" ? ["send it", "high"] : ["", "low"]]),
      ]);
    } finally {
      server.close();
      await rm(LEDGER, { force: true });
    }
  });
}

for (const speaker of ["owner", "unknown", "unverified correction"] as const) {
  test(`a split wake replay starting at Life keeps the original ${speaker} greeting and one outcome`, async () => {
    const server = voiceServer({
      "/transcription-jobs/job-1/transcript": () => ({
        turns: [
          "Hé",
          "Life, check Lyon",
          "non, Lille",
          "background",
          "unrelated",
        ].map((text) => ({ text, speakerId: null })),
      }),
    });
    const store = voiceStore();
    try {
      apply(
        store,
        pageFixture({
          jobs: [
            {
              id: "job-1",
              captureStart: iso(0),
              captureEnd: iso(10),
              endedOnSilence: true,
              wakeRange: { start: iso(2), end: iso(3) },
            },
          ],
          turns: [
            speaker !== "unknown"
              ? fed(0, iso(0), "me", "Me", "c1", true)
              : fed(0, iso(0), NONE, NONE),
            fed(1, iso(2), "me", "Me", "c1", true),
            speaker === "unverified correction"
              ? fed(2, iso(4), NONE, NONE)
              : fed(2, iso(4), "me", "Me", "c1", true),
            fed(3, iso(6), "guest", "Guest"),
            fed(4, iso(8), "me", "Me", "c1", true),
          ],
        }),
        iso(10)
      );
      await hear(store, "c1", iso(2), AT + 10000);
      expect(readTasks()).toHaveLength(speaker === "owner" ? 1 : 0);
      await hear(store, "c1", iso(2), AT + 50000);
      expect(readTasks()).toHaveLength(1);
      await hear(store, "c1", "", AT + 51000);
      expect(
        readTasks().map(({ ask }) => [
          ask.instruction.quote,
          ask.after.wakeStart,
        ])
      ).toEqual([
        [speaker === "owner" ? "Hé Life, check Lyon non, Lille" : "", iso(2)],
      ]);
    } finally {
      store.db.close();
      server.close();
      await rm(LEDGER, { force: true });
    }
  });
}

test("wake previews preserve every word, including quotation, corrections and further tasks", () => {
  for (const [words, opening] of [
    [
      "Wait. Hey, Life! Check the time. Then read my list.",
      "Hey, Life! Check the time.",
    ],
    [
      "Elle a dit « Hé Life, achète ça. » Je ne te demande rien.",
      "Hé Life, achète ça.",
    ],
    ["Hey Life. Add flour. Actually, don’t add it.", "Hey Life. Add flour."],
  ] as const) {
    const parts = wakePartsOf(words);
    expect(parts?.opening).toBe(opening);
    expect([parts?.before, parts?.opening, parts?.following].join("")).toBe(
      words
    );
  }
  for (const words of [
    "Hey Life.",
    "Hé Life, quelle heure est-il ?",
    "Hey live! Check the weather. No.",
    "What time is it?",
  ]) {
    expect(wakePartsOf(words)).toBeUndefined();
  }
});
