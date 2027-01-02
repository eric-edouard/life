import { expect, test } from "bun:test";
import { rm } from "node:fs/promises";

import { SECOND } from "../../../../core/clock";
import { wakePartsOf, wakes } from "../../../../core/wake-words";
import { readTasks } from "../../../../memory/ledger/read-ledger";
import { LEDGER } from "../../../../memory/store/memory-paths";
import {
  conversation,
  turnFixture as fed,
  pageFixture,
  voiceServer,
  voiceStore,
} from "../../../../test-data/store-fixtures";
import { voiceDbOf } from "../../../../test-data/voice-store-test-db";
import { apply } from "../../../../voice-server/voice-server-feed";
import { whose } from "../../../../voice-server/voice-turns";
import type { Turn } from "../heard-turn";
import { wakeOf } from "../heard-turn";
import { hear, spansIn, speechIn } from "./hear-wake-words";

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
  expect(
    whose({
      ...t,
      basis: "owner",
      name: "Me",
      owner: true,
      personId: "p0",
    })
  ).toBe("me");
  expect(
    whose({
      ...t,
      basis: "recognized",
      name: "Ana",
      owner: false,
      personId: NONE,
    })
  ).toBe("other");
  expect(
    whose({
      ...t,
      basis: "recognized",
      name: NONE,
      owner: false,
      personId: "p1",
    })
  ).toBe("other");
  expect(
    whose({
      ...t,
      basis: null,
      name: NONE,
      owner: false,
      personId: NONE,
    })
  ).toBe("unknown");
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

test("an ask runs over his following turns, past another speaker's words, until a 15 s pause or a new wake", (): void => {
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
    turn(140, "other", "someone else after his ask"),
  ];
  expect(spansIn(turns, "").map((a) => [a.turns, a.quote])).toStrictEqual([
    // "and a hotel" is someone else's: left out, and his "not this one" 10 s after his last turn goes on.
    [[1, 2, 3, 5], "Hey, Life. find a flight to Oslo for Friday not this one"],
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
    capture?: {
      captureEnd: string;
      captureStart: string;
      wakeRange?: { end: string; start: string };
    }
  ) => {
    voiceDbOf(store).run("delete from turns");
    voiceDbOf(store).run("delete from transcription_jobs");
    voiceDbOf(store).run("delete from conversations");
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
  // A settled wake-marked job skips the 5 s complete wait (0 ms accelerated).
  expect(
    state(true, [his], false, {
      captureEnd: "2026-10-19T10:00:06.000Z",
      captureStart: "2026-10-19T10:00:00.000Z",
      wakeRange: {
        end: "2026-10-19T10:00:02.000Z",
        start: "2026-10-19T10:00:00.000Z",
      },
    })
  ).toBe("accelerated");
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

    // A settled (endedOnSilence=true) wake-marked bare greeting must NOT be held for 60 s even though speechIn is "accelerated".
    const settledStore = voiceStore();
    apply(
      settledStore,
      pageFixture({
        conversations: [conversation("c-settled")],
        jobs: [
          {
            captureEnd: "2026-10-19T10:00:02.000Z",
            captureStart: "2026-10-19T10:00:00.000Z",
            endedOnSilence: true,
            id: "job-1",
            wakeRange: {
              end: "2026-10-19T10:00:02.000Z",
              start: "2026-10-19T10:00:00.000Z",
            },
          },
        ],
        turns: [
          {
            ...fed(
              0,
              "2026-10-19T10:00:00.000Z",
              "p-me",
              "Me",
              "c-settled",
              true
            ),
            endAt: "2026-10-19T10:00:02.000Z",
            jobId: "job-1",
          },
        ],
      }),
      "2026-10-19T10:00:03.000Z"
    );
    expect(
      speechIn(settledStore, "c-settled", "2026-10-19T10:00:00.000Z")
    ).toBe("accelerated");
    const settledBare = await hear(
      settledStore,
      "c-settled",
      "2026-10-19T10:00:00.000Z",
      Date.parse("2026-10-19T10:00:03Z")
    );
    expect(settledBare.retryAt).toBeUndefined();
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

    // A bystander between his wake and his next words is left out; his words still join (case hey-life-interjection-keeps-his-words).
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
      "Hey Life, check my flights Yeah sure one sec",
    ]);
    expect(readTasks().at(-1)?.ask.after.interjected).toBe(true);
  } finally {
    server.close();
    await rm(LEDGER, { force: true });
  }
});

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

test("hey-life-auto-send: two recordings written down before one hearing make one span that keeps each turn's start and words, so a send that took only the first can leave the rest asked", async (): Promise<void> => {
  const server = voiceServer({
    "/transcription-jobs/job-a/transcript": () => ({
      turns: [{ speakerId: "p-me", text: "Hey Life, add test oat milk" }],
    }),
    "/transcription-jobs/job-b/transcript": () => ({
      turns: [{ speakerId: "p-me", text: "and test bread" }],
    }),
  });
  const store = voiceStore();
  // His speech ended at 4 s (his phone sent its words then); he spoke on at 7 s. Both jobs are in before the hearing.
  apply(
    store,
    pageFixture({
      conversations: [conversation("c1", { closed: false })],
      jobs: [
        {
          captureEnd: "2026-10-19T10:00:05.000Z",
          captureStart: "2026-10-19T10:00:00.000Z",
          endedOnSilence: false,
          id: "job-a",
        },
        {
          captureEnd: "2026-10-19T10:00:10.000Z",
          captureStart: "2026-10-19T10:00:07.000Z",
          endedOnSilence: true,
          id: "job-b",
        },
      ],
      turns: [
        {
          ...fed(0, "2026-10-19T10:00:00.000Z", "p-me", "Me", "c1", true),
          endAt: "2026-10-19T10:00:04.000Z",
          jobId: "job-a",
        },
        {
          ...fed(0, "2026-10-19T10:00:07.000Z", "p-me", "Me", "c1", true),
          endAt: "2026-10-19T10:00:10.000Z",
          jobId: "job-b",
        },
      ],
    }),
    "2026-10-19T10:00:20.000Z"
  );
  try {
    await hear(
      store,
      "c1",
      "2026-10-19T10:00:00.000Z",
      Date.parse("2026-10-19T10:00:20Z")
    );
    const asks = readTasks();
    expect(asks).toHaveLength(1);
    expect(asks[0]?.ask.after.turnsSaid).toStrictEqual([
      { at: "2026-10-19T10:00:00.000Z", quote: "Hey Life, add test oat milk" },
      { at: "2026-10-19T10:00:07.000Z", quote: "and test bread" },
    ]);
  } finally {
    server.close();
    await rm(LEDGER, { force: true });
  }
});

test("wakeOf promotes a misheard wake on an owner turn overlapping a wake mark, and keeps unmarked or non-owner turns gated", () => {
  const wake = {
    end: "2026-10-19T10:00:01.500Z",
    start: "2026-10-19T10:00:00.000Z",
  };
  const base = {
    at: "2026-10-19T10:00:00.200Z",
    end: "2026-10-19T10:00:04.000Z",
    ref: "job-1:0:2026-10-19T10:00:00.200Z",
    seen: "2026-10-19T10:00:05.000Z",
    text: "Hey live, add test oat milk",
  };
  expect(wakeOf({ ...base, wake, who: "me" })).toBe("high");
  expect(wakeOf({ ...base, wake: null, who: "me" })).toBe("low");
  expect(wakeOf({ ...base, wake, who: "unknown" })).toBeUndefined();
  expect(wakeOf({ ...base, wake, who: "other" })).toBeUndefined();
});

test("wake-marked phonetic greeting near-miss starts immediately on recording arrival without matching casual phrases or splitting continuations", async (): Promise<void> => {
  // Repro of the stuck recording fallback: on-device wake detector marked the span and speaker ID confirmed the owner,
  // but batch transcription heard a phonetic near-miss of "Hey" ("day life ..." / "okay life ...").
  const lastWordAt = "2026-10-19T10:00:01.840Z";
  const arrivedAt = "2026-10-19T10:00:09.840Z"; // +8.0 s after last word
  const server = voiceServer({
    "/transcription-jobs/job-day-life/transcript": () => ({
      turns: [{ speakerId: "p-me", text: "day life let's start a call" }],
    }),
    "/transcription-jobs/job-casual-life/transcript": () => ({
      turns: [{ speakerId: "p-me", text: "my life is busy today" }],
    }),
    "/transcription-jobs/job-other-day-life/transcript": () => ({
      turns: [{ speakerId: "p-ana", text: "day life let's start a call" }],
    }),
    "/transcription-jobs/job-bare-day-life/transcript": () => ({
      turns: [{ speakerId: "p-me", text: "day life." }],
    }),
    "/transcription-jobs/job-cont-real-life/transcript": () => ({
      turns: [
        { speakerId: "p-me", text: "Hey Life, summarize my notes" },
        { speakerId: "p-me", text: "real life examples first" },
      ],
    }),
  });
  const store = voiceStore();
  apply(
    store,
    pageFixture({
      conversations: [
        conversation("c-day", { closed: false }),
        conversation("c-casual", { closed: false }),
        conversation("c-other", { closed: false }),
        conversation("c-bare", { closed: false }),
        conversation("c-cont", { closed: false }),
      ],
      jobs: [
        {
          captureEnd: "2026-10-19T10:00:02.300Z",
          captureStart: "2026-10-19T09:59:59.000Z",
          endedOnSilence: false,
          id: "job-day-life",
          wakeRange: {
            end: "2026-10-19T10:00:01.500Z",
            start: "2026-10-19T10:00:00.000Z",
          },
        },
        {
          captureEnd: "2026-10-19T10:01:02.300Z",
          captureStart: "2026-10-19T10:00:59.000Z",
          endedOnSilence: false,
          id: "job-casual-life",
          wakeRange: {
            end: "2026-10-19T10:01:01.500Z",
            start: "2026-10-19T10:01:00.000Z",
          },
        },
        {
          captureEnd: "2026-10-19T10:02:02.300Z",
          captureStart: "2026-10-19T10:01:59.000Z",
          endedOnSilence: false,
          id: "job-other-day-life",
          wakeRange: {
            end: "2026-10-19T10:02:01.500Z",
            start: "2026-10-19T10:02:00.000Z",
          },
        },
        {
          captureEnd: "2026-10-19T10:03:02.300Z",
          captureStart: "2026-10-19T10:02:59.000Z",
          endedOnSilence: false,
          id: "job-bare-day-life",
          wakeRange: {
            end: "2026-10-19T10:03:01.500Z",
            start: "2026-10-19T10:03:00.000Z",
          },
        },
        {
          captureEnd: "2026-10-19T10:04:08.000Z",
          captureStart: "2026-10-19T10:03:59.000Z",
          endedOnSilence: true,
          id: "job-cont-real-life",
          wakeRange: {
            end: "2026-10-19T10:04:01.500Z",
            start: "2026-10-19T10:04:00.000Z",
          },
        },
      ],
      turns: [
        {
          ...fed(0, "2026-10-19T10:00:00.000Z", "p-me", "Me", "c-day", true),
          endAt: lastWordAt,
          jobId: "job-day-life",
        },
        {
          ...fed(0, "2026-10-19T10:01:00.000Z", "p-me", "Me", "c-casual", true),
          endAt: "2026-10-19T10:01:02.000Z",
          jobId: "job-casual-life",
        },
        {
          ...fed(
            0,
            "2026-10-19T10:02:00.000Z",
            "p-ana",
            "Ana",
            "c-other",
            false
          ),
          endAt: "2026-10-19T10:02:02.000Z",
          jobId: "job-other-day-life",
        },
        {
          ...fed(0, "2026-10-19T10:03:00.000Z", "p-me", "Me", "c-bare", true),
          endAt: "2026-10-19T10:03:01.200Z",
          jobId: "job-bare-day-life",
        },
        {
          ...fed(0, "2026-10-19T10:04:00.000Z", "p-me", "Me", "c-cont", true),
          endAt: "2026-10-19T10:04:03.000Z",
          jobId: "job-cont-real-life",
        },
        {
          ...fed(1, "2026-10-19T10:04:04.000Z", "p-me", "Me", "c-cont", true),
          endAt: "2026-10-19T10:04:07.000Z",
          jobId: "job-cont-real-life",
        },
      ],
    }),
    arrivedAt
  );
  try {
    const now = Date.parse(arrivedAt);
    await hear(store, "c-day", "2026-10-19T10:00:00.000Z", now);
    await hear(store, "c-casual", "2026-10-19T10:01:00.000Z", now);
    await hear(store, "c-other", "2026-10-19T10:02:00.000Z", now);
    const bare = await hear(
      store,
      "c-bare",
      "2026-10-19T10:03:00.000Z",
      Date.parse("2026-10-19T10:03:09.000Z")
    );
    await hear(
      store,
      "c-cont",
      "2026-10-19T10:04:00.000Z",
      Date.parse("2026-10-19T10:04:15.000Z")
    );

    const tasks = readTasks();
    // "day life let's start a call" starts immediately on arrival (8.0 s from last word, not dropped).
    const dayAsk = tasks.find((t) => t.ask.after.conversation === "c-day");
    expect(dayAsk?.ask.instruction.quote).toBe("day life let's start a call");
    expect(dayAsk?.ask.after.wakeStart).toBe("2026-10-19T10:00:00.000Z");
    expect(Date.parse(dayAsk?.ask.at ?? "") - Date.parse(lastWordAt)).toBe(
      8000
    );
    // Casual "my life is busy today" and bystander "day life ..." never start.
    expect(
      tasks.find((t) => t.ask.after.conversation === "c-casual")
    ).toBeUndefined();
    expect(
      tasks.find((t) => t.ask.after.conversation === "c-other")
    ).toBeUndefined();
    // Bare "day life." waits as a bare greeting rather than firing empty.
    expect(bare.heard).toBe(false);
    expect(
      tasks.find((t) => t.ask.after.conversation === "c-bare")
    ).toBeUndefined();
    // Mid-ask continuation "real life examples first" stays joined into one span.
    const contAsks = tasks.filter((t) => t.ask.after.conversation === "c-cont");
    expect(contAsks).toHaveLength(1);
    expect(contAsks[0]?.ask.instruction.quote).toBe(
      "Hey Life, summarize my notes real life examples first"
    );
  } finally {
    server.close();
    await rm(LEDGER, { force: true });
  }
});
