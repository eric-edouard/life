import { describe, expect, test } from "bun:test";
import { rm } from "node:fs/promises";

import { appendJsonl } from "../../../../core/jsonl";
import { readTasks } from "../../../../memory/ledger/read-ledger";
import { CORRECTIONS, LEDGER } from "../../../../memory/store/memory-paths";
import { Correction } from "../../../../records/correction";
import {
  conversation,
  turnFixture as fed,
  pageFixture,
  voiceServer,
  voiceStore,
} from "../../../../test-data/store-fixtures";
import { voiceDbOf } from "../../../../test-data/voice-store-test-db";
import type { StoredPress } from "../../../../voice-server/voice-server-feed";
import { apply } from "../../../../voice-server/voice-server-feed";
import { drainPendingPresses } from "../../watch";
import { hear } from "../wake/hear-wake-words";
import { boundedTurnText, hearPress } from "./hear-press";

const NOW = Date.parse("2026-10-19T10:05:00.000Z");
const FIVE_SEC_MS = 5000;
const WORD_STEP_MS = 350;
const OVERLAP_START_MS = 1900;
const OVERLAP_END_MS = 2150;
const AFTER_PRESS_START_MS = 2200;
const AFTER_PRESS_END_MS = 2450;
const TAIL_START_MS = 2500;
const TAIL_END_MS = 2900;
const CUT_DIGEST_LEN = 16;
const CUT_PREFIX_LEN = 17;
const LAST_PAGE = 4;
const NONE = null;

const uniformWords = (text: string): [number, number, number][] => {
  const parts = text.match(/\S+\s*/gu) ?? [];
  return parts.map((part, idx) => [
    idx * WORD_STEP_MS,
    (idx + 1) * WORD_STEP_MS,
    part.length,
  ]);
};

const overlapWords = (text: string): [number, number, number][] => {
  const parts = text.match(/\S+\s*/gu) ?? [];
  const starts = [
    0,
    WORD_STEP_MS,
    WORD_STEP_MS + WORD_STEP_MS,
    OVERLAP_START_MS,
    AFTER_PRESS_START_MS,
    TAIL_START_MS,
  ];
  const ends = [
    WORD_STEP_MS,
    WORD_STEP_MS + WORD_STEP_MS,
    OVERLAP_START_MS - WORD_STEP_MS,
    OVERLAP_END_MS,
    AFTER_PRESS_END_MS,
    TAIL_END_MS,
  ];
  return parts.map((part, i) => [starts[i] ?? 0, ends[i] ?? 0, part.length]);
};

const jobRow = (id: string, sourceId: string, captureEnd: string) => ({
  captureEnd,
  captureStart: "2026-10-19T10:00:00.000Z",
  endedOnSilence: false,
  firstPage: 1,
  id,
  lastPage: LAST_PAGE,
  sourceId,
  state: "transcribed" as const,
});

const seedCutCorrection = (): void => {
  appendJsonl(CORRECTIONS, Correction, [
    {
      at: "2026-10-19T10:00:04.000Z",
      cuts: [
        {
          digest: "a".repeat(CUT_DIGEST_LEN),
          from: 0,
          ref: "job-1:0",
          to: CUT_PREFIX_LEN,
        },
      ],
      kind: "deleted",
      note: "remove private prefix",
      oldHashes: [],
      refs: [],
      said: "b".repeat(CUT_DIGEST_LEN),
      schemaVersion: 1,
      shown: [],
      withSources: false,
    },
  ]);
};

const seedStore = (
  convId: string,
  jobId: string,
  sourceId: string,
  captureEnd: string,
  turns: ReturnType<typeof fed>[]
) => {
  const store = voiceStore();
  apply(
    store,
    pageFixture({
      conversations: [conversation(convId)],
      jobs: [jobRow(jobId, sourceId, captureEnd)],
      turns,
    }),
    captureEnd
  );
  return store;
};

describe("hearPress guard: partial deletion", (): void => {
  test("partially deleted timed turn never restores deleted words into an ask", async (): Promise<void> => {
    const text = "Private note 9999 remind me to call the glazier";
    const server = voiceServer({
      "/transcription-jobs/job-1/transcript": () => ({
        turns: [
          {
            captureTiming: {
              at: "2026-10-19T10:00:00.000Z",
              text,
              words: uniformWords(text),
            },
            speakerId: undefined,
            text,
          },
        ],
      }),
    });
    const store = seedStore(
      "c1",
      "job-1",
      "pendant-1",
      "2026-10-19T10:00:05.000Z",
      [
        {
          ...fed(0, "2026-10-19T10:00:00.000Z", "p-me", "Me", "c1", true),
          endAt: "2026-10-19T10:00:03.000Z",
        },
      ]
    );
    seedCutCorrection();
    try {
      const res = await hearPress(
        store,
        {
          id: "p-cut",
          pressedAt: "2026-10-19T10:00:03.500Z",
          sourceId: "pendant-1",
        },
        NOW
      );
      expect(res.heard).toBe(true);
      const tasks = readTasks();
      expect(tasks).toHaveLength(1);
      expect(tasks[0]?.ask.instruction.quote).toBe("");
      expect(tasks[0]?.ask.after.noFreshSpeech).toBe(true);
    } finally {
      server.close();
      await rm(CORRECTIONS, { force: true });
      await rm(LEDGER, { force: true });
    }
  });
});

describe("hearPress guard: word start boundary and untimed overlap", (): void => {
  test("word starting after press is excluded, overlapping final syllable is kept, and untimed overlap is declined", (): void => {
    const baseIso = "2026-10-19T10:00:00.000Z";
    const pressedMs = Date.parse("2026-10-19T10:00:02.000Z");
    const phrase = "Check my flight now Delete everything";
    const timed = boundedTurnText(
      {
        captureTiming: {
          at: baseIso,
          text: phrase,
          words: overlapWords(phrase),
        },
        speakerId: NONE,
        text: phrase,
      },
      Date.parse(baseIso),
      Date.parse("2026-10-19T10:00:03.000Z"),
      pressedMs
    );
    expect(timed.ambiguous).toBe(false);
    expect(timed.text).toBe("Check my flight now");
    const untimed = boundedTurnText(
      { speakerId: NONE, text: "Check my flight and also cancel dinner" },
      Date.parse(baseIso),
      Date.parse("2026-10-19T10:00:04.000Z"),
      pressedMs
    );
    expect(untimed.ambiguous).toBe(true);
    expect(untimed.text).toBe("");
  });
});

describe("hearPress guard: consecutive requests within 15s", (): void => {
  test("two distinct owner requests five seconds apart each produce their own ask", async (): Promise<void> => {
    const server = voiceServer({
      "/transcription-jobs/job-1/transcript": () => ({
        turns: [
          { speakerId: undefined, text: "Check my flight tomorrow" },
          { speakerId: undefined, text: "Also tell the baker I am late" },
        ],
      }),
    });
    const store = seedStore(
      "c1",
      "job-1",
      "pendant-1",
      "2026-10-19T10:00:12.000Z",
      [
        {
          ...fed(0, "2026-10-19T10:00:00.000Z", "p-me", "Me", "c1", true),
          endAt: "2026-10-19T10:00:02.000Z",
        },
        {
          ...fed(1, "2026-10-19T10:00:05.000Z", "p-me", "Me", "c1", true),
          endAt: "2026-10-19T10:00:07.000Z",
        },
      ]
    );
    try {
      await hearPress(
        store,
        {
          id: "p-first",
          pressedAt: "2026-10-19T10:00:03.000Z",
          sourceId: "pendant-1",
        },
        NOW
      );
      await hearPress(
        store,
        {
          id: "p-second",
          pressedAt: "2026-10-19T10:00:08.000Z",
          sourceId: "pendant-1",
        },
        NOW + FIVE_SEC_MS
      );
      expect(readTasks().map((t) => t.ask.instruction.quote)).toStrictEqual([
        "Check my flight tomorrow",
        "Also tell the baker I am late",
      ]);
    } finally {
      server.close();
      await rm(LEDGER, { force: true });
    }
  });
});

describe("hearPress guard: source isolation", (): void => {
  test("press on silent pendant never steals speech from another recording source", async (): Promise<void> => {
    const server = voiceServer({
      "/transcription-jobs/job-other/transcript": () => ({
        turns: [{ speakerId: undefined, text: "Book a flight to Oslo" }],
      }),
    });
    const store = seedStore(
      "c-other",
      "job-other",
      "mac-mic-1",
      "2026-10-19T10:00:04.000Z",
      [
        {
          ...fed(0, "2026-10-19T10:00:00.000Z", "p-me", "Me", "c-other", true),
          endAt: "2026-10-19T10:00:03.000Z",
          jobId: "job-other",
        },
      ]
    );
    try {
      const res = await hearPress(
        store,
        {
          id: "p-pendant-silent",
          pressedAt: "2026-10-19T10:00:03.500Z",
          sourceId: "pendant-1",
        },
        NOW
      );
      expect(res.heard).toBe(true);
      const tasks = readTasks();
      expect(tasks).toHaveLength(1);
      expect(tasks[0]?.ask.instruction.quote).toBe("");
      expect(tasks[0]?.ask.after.noFreshSpeech).toBe(true);
    } finally {
      server.close();
      await rm(LEDGER, { force: true });
    }
  });
});

const RETRY_BEFORE_FAIL = 4;

describe("hearPress guard: concurrent deletion during transcript fetch", (): void => {
  test("a cut appended while transcript retrieval is pending never restores deleted words", async (): Promise<void> => {
    const text = "Private note 9999 remind me to call the glazier";
    const server = voiceServer({
      "/transcription-jobs/job-1/transcript": () => {
        seedCutCorrection();
        return {
          turns: [
            {
              captureTiming: {
                at: "2026-10-19T10:00:00.000Z",
                text,
                words: uniformWords(text),
              },
              speakerId: undefined,
              text,
            },
          ],
        };
      },
    });
    const store = seedStore(
      "c1",
      "job-1",
      "pendant-1",
      "2026-10-19T10:00:05.000Z",
      [
        {
          ...fed(0, "2026-10-19T10:00:00.000Z", "p-me", "Me", "c1", true),
          endAt: "2026-10-19T10:00:03.000Z",
        },
      ]
    );
    try {
      const res = await hearPress(
        store,
        {
          id: "p-race-cut",
          pressedAt: "2026-10-19T10:00:03.500Z",
          sourceId: "pendant-1",
        },
        NOW
      );
      expect(res.heard).toBe(true);
      const tasks = readTasks();
      expect(tasks).toHaveLength(1);
      expect(tasks[0]?.ask.instruction.quote).toBe("");
      expect(tasks[0]?.ask.after.noFreshSpeech).toBe(true);
    } finally {
      server.close();
      await rm(CORRECTIONS, { force: true });
      await rm(LEDGER, { force: true });
    }
  });
});

describe("hearPress guard: ambiguous trailing speech", (): void => {
  test("an untimed trailing turn overlapping the press rejects instead of submitting an earlier owner instruction", async (): Promise<void> => {
    const server = voiceServer({
      "/transcription-jobs/job-1/transcript": () => ({
        turns: [
          { speakerId: undefined, text: "Remind me tomorrow" },
          { speakerId: undefined, text: "Actually, cancel that" },
        ],
      }),
    });
    const store = seedStore(
      "c1",
      "job-1",
      "pendant-1",
      "2026-10-19T10:00:10.000Z",
      [
        {
          ...fed(0, "2026-10-19T10:00:00.000Z", "p-me", "Me", "c1", true),
          endAt: "2026-10-19T10:00:02.000Z",
        },
        {
          ...fed(1, "2026-10-19T10:00:03.000Z", "p-me", "Me", "c1", true),
          endAt: "2026-10-19T10:00:08.000Z",
        },
      ]
    );
    try {
      const res = await hearPress(
        store,
        {
          id: "p-ambig-tail",
          pressedAt: "2026-10-19T10:00:04.000Z",
          sourceId: "pendant-1",
        },
        NOW
      );
      expect(res.heard).toBe(true);
      const tasks = readTasks();
      expect(tasks).toHaveLength(1);
      expect(tasks[0]?.ask.instruction.quote).toBe("");
      expect(tasks[0]?.ask.after.ambiguousTiming).toBe(true);
    } finally {
      server.close();
      await rm(LEDGER, { force: true });
    }
  });
});

describe("watch drainPendingPresses: terminal failure visibility", (): void => {
  test("repeated transcript failures stay retryable until the final attempt records a visible failure before retiring", async (): Promise<void> => {
    const server = voiceServer({});
    const store = seedStore(
      "c1",
      "job-1",
      "pendant-1",
      "2026-10-19T10:00:05.000Z",
      [
        {
          ...fed(0, "2026-10-19T10:00:00.000Z", "p-me", "Me", "c1", true),
          endAt: "2026-10-19T10:00:03.000Z",
        },
      ]
    );
    const pending = new Map<string, { press: StoredPress; tries: number }>();
    const incoming: StoredPress[] = [
      {
        id: "p-fail-5",
        pressedAt: "2026-10-19T10:00:03.500Z",
        readyAt: "2026-10-19T10:00:04.000Z",
        sourceId: "pendant-1",
      },
    ];
    try {
      const drainRetries = async (attempt: number): Promise<void> => {
        if (attempt < RETRY_BEFORE_FAIL) {
          await drainPendingPresses(
            store,
            pending,
            attempt === 0 ? incoming : [],
            NONE
          );
          await drainRetries(attempt + 1);
        }
      };
      await drainRetries(0);
      expect(pending.has("p-fail-5")).toBe(true);
      expect(readTasks()).toHaveLength(0);
      await drainPendingPresses(store, pending, [], NONE);
      expect(pending.has("p-fail-5")).toBe(false);
      const tasks = readTasks();
      expect(tasks).toHaveLength(1);
      expect(tasks[0]?.ask.after.trigger).toBe("press");
      expect(tasks[0]?.ask.after.transcriptUnavailable).toBe(true);
    } finally {
      server.close();
      await rm(LEDGER, { force: true });
    }
  });
});

const EDIT_TURN = 3;
const registerThenContinue = async (
  isOwner: boolean,
  [end, start, finish, , correction, covered]: readonly [
    string,
    string,
    string,
    string,
    boolean,
    boolean?,
  ]
): Promise<ReturnType<typeof seedStore>> => {
  const speech = (
    index: number,
    from: string,
    to: string
  ): ReturnType<typeof fed> => ({
    ...fed(index, `2026-10-19T10:${from}.000Z`, NONE, NONE, "c1", isOwner),
    endAt: `2026-10-19T10:${to}.000Z`,
  });
  const previous = speech(1, "00:12", end);
  const initial = [speech(0, "00:00", "00:04")];
  if (covered === true) {
    initial.push(previous);
  }
  const store = seedStore(
    "c1",
    "job-1",
    "pendant-1",
    "2026-10-19T10:00:25.000Z",
    initial
  );

  await hear(store, "c1", "", Date.parse("2026-10-19T10:01:10Z"));
  apply(
    store,
    pageFixture({
      jobs: [jobRow("job-1", "pendant-1", "2026-10-19T10:01:35.000Z")],
      turns: [
        ...(covered === true ? [] : [previous]),
        speech(2, start, finish),
        ...(correction === true ? [speech(EDIT_TURN, "01:16", "01:20")] : []),
      ],
    }),
    "2026-10-19T10:01:35.000Z"
  );
  return store;
};

describe("hearPress after a registered wake", (): void => {
  for (const owner of [true, false]) {
    for (const sequence of [
      ["01:25", "01:28", "01:32", "01:34", false],
      ["01:11", "01:13", "01:17", "01:19", false],
      ["01:00", "01:08", "01:12", "01:27", true],
      ["00:20", "00:28", "00:32", "00:34", false, true],
    ] as const) {
      const pressed = sequence[3];
      const correction = sequence[4];
      const covered = sequence[5];
      test(`new speech gets its own request at ${pressed}, owner: ${owner}`, async (): Promise<void> => {
        const wake = "Hey Life, check my train.";
        const context = "Other talk.";
        const next = "Remind me to call the bank.";
        const edit = "Actually make it tomorrow.";
        const server = voiceServer({
          "/transcription-jobs/job-1/transcript": () => ({
            turns: [
              { text: wake },
              { text: context },
              { text: next },
              { text: edit },
            ],
          }),
        });
        try {
          const store = await registerThenContinue(owner, sequence);
          const press = {
            id: "new",
            sourceId: "pendant-1",
            pressedAt: `2026-10-19T10:${pressed}Z`,
          };
          await hearPress(store, press, Date.parse("2026-10-19T10:02:20Z"));
          await hear(store, "c1", "", Date.parse("2026-10-19T10:02:21Z"));
          const asks = readTasks().map((t) => t.ask);
          expect(asks.map((a) => a.instruction.quote)).toStrictEqual([
            owner ? (covered ? `${wake} ${context}` : wake) : "",
            // No pause or speaker change separates the uncovered context from the request.
            owner
              ? [
                  ...(covered ? [] : [context]),
                  next,
                  ...(correction ? [edit] : []),
                ].join(" ")
              : "",
          ]);
          expect(asks[0]?.after.confidence).toBe(owner ? "high" : "low");
          expect(asks[1]?.after.confidence).toBe(owner ? "high" : "low");
          expect(JSON.stringify(asks[1]?.after.pressTurns)).toContain(next);
        } finally {
          server.close();
          await rm(LEDGER, { force: true });
        }
      });
    }
  }
});

describe("retry after writing a press ask", (): void => {
  for (const isOwner of [true, false]) {
    test(`a mid-turn press survives an interrupted handled mark, owner: ${isOwner}`, async (): Promise<void> => {
      const wake = "Hey Life, check my train.";
      const text = "Find a seat near the window.";
      const at = "2026-10-19T10:00:02.000Z";
      const server = voiceServer({
        "/transcription-jobs/job-1/transcript": () => ({
          turns: [
            { text: wake },
            { captureTiming: { at, text, words: uniformWords(text) }, text },
          ],
        }),
      });
      const store = seedStore(
        "c1",
        "job-1",
        "pendant-1",
        "2026-10-19T10:00:05.000Z",
        [
          {
            ...fed(0, "2026-10-19T10:00:00.000Z", NONE, NONE, "c1", isOwner),
            endAt: "2026-10-19T10:00:01.000Z",
          },
          {
            ...fed(1, at, NONE, NONE, "c1", isOwner),
            endAt: "2026-10-19T10:00:04.100Z",
          },
        ]
      );
      const press = {
        id: "interrupted",
        pressedAt: "2026-10-19T10:00:03.000Z",
        readyAt: "2026-10-19T10:00:05.000Z",
        sourceId: "pendant-1",
      };
      const pending = new Map<string, { press: StoredPress; tries: number }>();
      try {
        voiceDbOf(store)
          .run(`create temp trigger interrupt_mark before insert on button_presses
          when new.id = 'interrupted' begin select raise(abort, 'interrupted mark'); end`);
        const second = {
          ...press,
          id: "next",
          pressedAt: "2026-10-19T10:00:04.500Z",
        };
        await drainPendingPresses(store, pending, [press, second], NONE);
        expect(pending.has(second.id)).toBe(true);
        expect(pending.get(press.id)?.tries).toBe(1);
        expect(readTasks()).toHaveLength(1);
        voiceDbOf(store).run("drop trigger interrupt_mark");
        await drainPendingPresses(store, pending, [], NONE);
        expect(pending.size).toBe(0);
        expect(readTasks().map((t) => t.ask.instruction.quote)).toStrictEqual([
          isOwner ? `${wake} Find a seat` : "",
          isOwner ? "near the window." : "",
        ]);
      } finally {
        server.close();
        await rm(LEDGER, { force: true });
      }
    });
  }
});

describe("press without a wake", (): void => {
  for (const isOwner of [true, false]) {
    test(`press four seconds later gets its own entry without reusing the correction, owner: ${isOwner}`, async (): Promise<void> => {
      const request = "Remind me to call the bank.";
      const edit = "Actually make it tomorrow.";
      const server = voiceServer({
        "/transcription-jobs/job-1/transcript": () => ({
          turns: [{ text: request }, { text: edit }],
        }),
      });
      const store = seedStore(
        "c1",
        "job-1",
        "pendant-1",
        "2026-10-19T10:00:05.000Z",
        [
          fed(0, "2026-10-19T10:00:00.000Z", NONE, NONE, "c1", isOwner),
          fed(1, "2026-10-19T10:00:03.000Z", NONE, NONE, "c1", isOwner),
        ]
      );
      try {
        await hearPress(
          store,
          {
            id: "edit",
            pressedAt: "2026-10-19T10:00:04.000Z",
            sourceId: "pendant-1",
          },
          NOW
        );
        await hearPress(
          store,
          {
            id: "repeat",
            pressedAt: "2026-10-19T10:00:08.000Z",
            sourceId: "pendant-1",
          },
          NOW
        );
        const asks = readTasks();
        expect(asks.map((t) => t.ask.instruction.quote)).toEqual([
          isOwner ? `${request} ${edit}` : "",
          "",
        ]);
        expect(asks.map((t) => t.ask.instruction.ref)).toEqual([
          "press:edit",
          "press:repeat",
        ]);
        expect(asks[0]?.ask.after.confidence).toBe(isOwner ? "high" : "low");
      } finally {
        server.close();
        await rm(LEDGER, { force: true });
      }
    });
  }
});

const pressOf = (id: string, pressedAt: string) => ({
  id,
  pressedAt,
  sourceId: "pendant-1",
});

describe("a press beside a wake of another shape", (): void => {
  for (const wakeFirst of [true, false]) {
    test(`a split wake and a press ask its words once, wake first: ${wakeFirst}`, async (): Promise<void> => {
      const server = voiceServer({
        "/transcription-jobs/job-1/transcript": () => ({
          turns: [{ text: "Hey." }, { text: "Life, send Ana the plan." }],
        }),
      });
      const store = seedStore(
        "c1",
        "job-1",
        "pendant-1",
        "2026-10-19T10:00:05.000Z",
        [
          {
            ...fed(0, "2026-10-19T10:00:00.000Z", NONE, NONE, "c1", true),
            endAt: "2026-10-19T10:00:01.000Z",
          },
          {
            ...fed(1, "2026-10-19T10:00:01.500Z", NONE, NONE, "c1", true),
            endAt: "2026-10-19T10:00:04.000Z",
          },
        ]
      );
      const press = () =>
        hearPress(store, pressOf("split", "2026-10-19T10:00:05.000Z"), NOW);
      try {
        if (wakeFirst) await hear(store, "c1", "", NOW);
        await press();
        await hear(store, "c1", "", NOW);
        await press();
        const quotes = readTasks().map((t) => t.ask.instruction.quote);
        expect(quotes.filter((q) => q.includes("send Ana"))).toHaveLength(1);
        expect(quotes).toHaveLength(wakeFirst ? 2 : 1);
      } finally {
        server.close();
        await rm(LEDGER, { force: true });
      }
    });
  }

  for (const next of ["Hey Life, what time is it?", "and then we left."]) {
    test(`a press mid-turn takes only the words before it, then: ${next}`, async (): Promise<void> => {
      const before = "Send Ana the plan. ";
      const text = `${before}${next}`;
      const server = voiceServer({
        "/transcription-jobs/job-1/transcript": () => ({
          turns: [
            {
              captureTiming: {
                at: "2026-10-19T10:00:00.000Z",
                text,
                words: uniformWords(text),
              },
              text,
            },
          ],
        }),
      });
      const store = seedStore(
        "c1",
        "job-1",
        "pendant-1",
        "2026-10-19T10:00:06.000Z",
        [
          {
            ...fed(0, "2026-10-19T10:00:00.000Z", NONE, NONE, "c1", true),
            endAt: "2026-10-19T10:00:04.000Z",
          },
        ]
      );
      try {
        // Four words of 350 ms end at 1.4 s, where the fifth starts.
        await hearPress(store, pressOf("mid", "2026-10-19T10:00:01.390Z"), NOW);
        await hear(store, "c1", "", NOW);
        await hear(store, "c1", "", NOW);
        expect(readTasks().map((t) => t.ask.instruction.quote)).toStrictEqual([
          before.trim(),
          ...(next.startsWith("Hey Life") ? [next] : []),
        ]);
      } finally {
        server.close();
        await rm(LEDGER, { force: true });
      }
    });
  }

  test("a refused wake leaves its words to the press", async (): Promise<void> => {
    const text = "Hey Life, send Ana the plan.";
    const server = voiceServer({
      "/transcription-jobs/job-1/transcript": () => ({ turns: [{ text }] }),
    });
    const store = seedStore(
      "c1",
      "job-1",
      "pendant-1",
      "2026-10-19T10:00:05.000Z",
      [
        {
          ...fed(0, "2026-10-19T10:00:00.000Z", NONE, NONE, "c1", false),
          endAt: "2026-10-19T10:00:04.000Z",
        },
      ]
    );
    try {
      await hear(store, "c1", "", NOW);
      await hearPress(store, pressOf("retry", "2026-10-19T10:00:05.000Z"), NOW);
      const asks = readTasks().map((t) => t.ask);
      expect(asks.map((a) => a.instruction.quote)).toStrictEqual(["", ""]);
      expect(asks[1]?.after.pressTurns).toMatchObject([
        { text, who: "unsure" },
      ]);
    } finally {
      server.close();
      await rm(LEDGER, { force: true });
    }
  });

  test("a second press never repeats a wake's words from before the first press", async (): Promise<void> => {
    const turns = [
      { text: "Hey Life, send Ana the plan." },
      { text: "And copy Ben." },
      { text: "Also book a table." },
    ];
    const server = voiceServer({
      "/transcription-jobs/job-1/transcript": () => ({ turns }),
    });
    const at = (s: number) => `2026-10-19T10:00:0${s}.000Z`;
    const seed = (n: number) =>
      [
        [0, 2],
        [3, 5],
        [7, 8],
      ]
        .slice(0, n)
        .map(([from = 0, to = 0], i) => ({
          ...fed(i, at(from), NONE, NONE, "c1", true),
          endAt: at(to),
        }));
    const store = seedStore("c1", "job-1", "pendant-1", at(5), seed(2));
    try {
      await hear(store, "c1", "", NOW);
      await hearPress(store, pressOf("first", at(2)), NOW);
      apply(store, pageFixture({ turns: seed(3) }), at(9));
      await hearPress(store, pressOf("second", at(9)), NOW);
      expect(readTasks().map((t) => t.ask.instruction.quote)).toStrictEqual([
        "Hey Life, send Ana the plan. And copy Ben.",
        "",
        "Also book a table.",
      ]);
    } finally {
      server.close();
      await rm(LEDGER, { force: true });
    }
  });

  for (const wakeFirst of [true, false]) {
    test(`the same words recorded by two sources are asked once, wake first: ${wakeFirst}`, async (): Promise<void> => {
      const text = "Hey Life, send Ana the plan.";
      const server = voiceServer({
        "/transcription-jobs/job-1/transcript": () => ({ turns: [{ text }] }),
        "/transcription-jobs/job-mac/transcript": () => ({ turns: [{ text }] }),
      });
      const end = "2026-10-19T10:00:05.000Z";
      const store = voiceStore();
      apply(
        store,
        pageFixture({
          conversations: [conversation("c1"), conversation("c-mac")],
          jobs: [
            jobRow("job-1", "pendant-1", end),
            jobRow("job-mac", "mac-1", end),
          ],
          turns: [
            {
              ...fed(0, "2026-10-19T10:00:00.000Z", NONE, NONE, "c1", true),
              endAt: "2026-10-19T10:00:04.000Z",
            },
            {
              ...fed(0, "2026-10-19T10:00:00.300Z", NONE, NONE, "c-mac", true),
              endAt: "2026-10-19T10:00:03.800Z",
              jobId: "job-mac",
            },
          ],
        }),
        end
      );
      try {
        if (wakeFirst) await hear(store, "c-mac", "", NOW);
        await hearPress(store, pressOf("twin", end), NOW);
        await hear(store, "c-mac", "", NOW);
        await hear(store, "c1", "", NOW);
        expect(
          readTasks()
            .map((t) => t.ask.instruction.quote)
            .filter(Boolean)
        ).toStrictEqual([text]);
      } finally {
        server.close();
        await rm(LEDGER, { force: true });
      }
    });
  }

  test("a wake after the press is still asked once the words before it changed", async (): Promise<void> => {
    const before = "Send Ana the plan. ";
    const wake = "Hey Life, what time is it?";
    let text = `${before}${wake}`;
    const server = voiceServer({
      "/transcription-jobs/job-1/transcript": () => ({
        turns: [
          {
            captureTiming: {
              at: "2026-10-19T10:00:00.000Z",
              text,
              words: uniformWords(text),
            },
            text,
          },
        ],
      }),
    });
    const store = seedStore(
      "c1",
      "job-1",
      "pendant-1",
      "2026-10-19T10:00:06.000Z",
      [
        {
          ...fed(0, "2026-10-19T10:00:00.000Z", NONE, NONE, "c1", true),
          endAt: "2026-10-19T10:00:04.000Z",
        },
      ]
    );
    try {
      await hearPress(store, pressOf("cut", "2026-10-19T10:00:01.390Z"), NOW);
      text = `Send the plan. ${wake}`;
      await hear(store, "c1", "", NOW);
      expect(readTasks().map((t) => t.ask.instruction.quote)).toStrictEqual([
        before.trim(),
        wake,
      ]);
    } finally {
      server.close();
      await rm(LEDGER, { force: true });
    }
  });

  /** The pendant's turns, then the computer's of the same speech, each `[from s, to s, text]`. */
  const recordedTwice = (
    pendant: readonly [number, number, string][],
    mac: readonly [number, number, string][]
  ) => {
    const end = "2026-10-19T10:00:09.000Z";
    const iso = (s: number) =>
      new Date(Date.parse("2026-10-19T10:00:00.000Z") + s * 1000).toISOString();
    const words = (of: typeof mac) => () => ({
      turns: of.map((t) => ({ text: t[2] })),
    });
    const server = voiceServer({
      "/transcription-jobs/job-1/transcript": words(pendant),
      "/transcription-jobs/job-mac/transcript": words(mac),
    });
    const turnsOf = (of: typeof mac, conversationId: string, jobId: string) =>
      of.map(([from, to], i) => ({
        ...fed(i, iso(from), NONE, NONE, conversationId, true),
        endAt: iso(to),
        jobId,
      }));
    const store = voiceStore();
    apply(
      store,
      pageFixture({
        conversations: [conversation("c1"), conversation("c-mac")],
        jobs: [
          jobRow("job-1", "pendant-1", end),
          jobRow("job-mac", "mac-1", end),
        ],
        turns: [
          ...turnsOf(pendant, "c1", "job-1"),
          ...turnsOf(mac, "c-mac", "job-mac"),
        ],
      }),
      end
    );
    return { server, store };
  };
  const quotesOf = () =>
    readTasks()
      .map((t) => t.ask.instruction.quote)
      .filter((q) => q !== "");

  test("a request of two turns the computer asked is not asked again by the press", async (): Promise<void> => {
    const { server, store } = recordedTwice(
      [
        [0, 2, "Hey Life, I'm hungry."],
        [5, 7.1, "Book the table."],
      ],
      [
        [0, 2, "Hey Life, I'm hungry."],
        [5, 7, "Book the table."],
      ]
    );
    try {
      await hear(store, "c-mac", "", NOW);
      await hearPress(store, pressOf("two", "2026-10-19T10:00:08.000Z"), NOW);
      expect(quotesOf()).toStrictEqual([
        "Hey Life, I'm hungry. Book the table.",
      ]);
    } finally {
      server.close();
      await rm(LEDGER, { force: true });
    }
  });

  test("a wake only the computer heard, just after a press, is asked", async (): Promise<void> => {
    const { server, store } = recordedTwice(
      [[0, 4, "Send Ana the plan."]],
      [
        [0.2, 3.9, "Send Ana the plan."],
        [5, 7, "Hey Life, what time is it?"],
      ]
    );
    try {
      await hearPress(store, pressOf("near", "2026-10-19T10:00:04.500Z"), NOW);
      await hear(store, "c-mac", "", NOW);
      expect(quotesOf()).toStrictEqual([
        "Send Ana the plan.",
        "Hey Life, what time is it?",
      ]);
    } finally {
      server.close();
      await rm(LEDGER, { force: true });
    }
  });
});
