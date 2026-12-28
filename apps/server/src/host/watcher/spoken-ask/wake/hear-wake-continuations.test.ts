import { expect, test } from "bun:test";
import { rm } from "node:fs/promises";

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
import { apply, poll } from "../../../../voice-server/voice-server-feed";
import { fold } from "../hearing-queue";
import type { Pending } from "../hearing-queue";
import { hear } from "./hear-wake-words";

const NONE: null = null;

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
    voiceDbOf(store).run(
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
      voiceDbOf(store)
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

test("multi-hop verified continuation chain across jobs inherits rootWakeStart (including refused continuations) distinct from wakeStart", async (): Promise<void> => {
  const wakeStart = "2026-10-19T10:10:00.500Z";
  const server = voiceServer({
    "/transcription-jobs/job-chain-1/transcript": () => ({
      turns: [{ speakerId: "p-me", text: "Hey Life, check my flights" }],
    }),
    "/transcription-jobs/job-chain-2/transcript": () => ({
      turns: [{ speakerId: "p-me", text: "also check the hotel" }],
    }),
    "/transcription-jobs/job-chain-3/transcript": () => ({
      turns: [{ speakerId: NONE, text: "and book a taxi" }],
    }),
  });
  const store = voiceStore();
  try {
    // Job 1: wake-marked root ask.
    apply(
      store,
      pageFixture({
        conversations: [conversation("c-chain", { closed: false })],
        jobs: [
          {
            captureEnd: "2026-10-19T10:10:03.000Z",
            captureStart: "2026-10-19T10:10:00.000Z",
            endedOnSilence: false,
            id: "job-chain-1",
            wakeRange: { end: "2026-10-19T10:10:01.500Z", start: wakeStart },
          },
        ],
        turns: [
          {
            ...fed(
              0,
              "2026-10-19T10:10:00.500Z",
              "p-me",
              "Me",
              "c-chain",
              true
            ),
            endAt: "2026-10-19T10:10:03.000Z",
            jobId: "job-chain-1",
          },
        ],
      }),
      "2026-10-19T10:10:04.000Z"
    );
    await hear(
      store,
      "c-chain",
      "2026-10-19T10:10:00.000Z",
      Date.parse("2026-10-19T10:10:04.000Z")
    );
    // Job 2: verified continuation in a second job.
    apply(
      store,
      pageFixture({
        conversations: [conversation("c-chain", { closed: false })],
        jobs: [
          {
            captureEnd: "2026-10-19T10:10:08.000Z",
            captureStart: "2026-10-19T10:10:05.000Z",
            endedOnSilence: false,
            id: "job-chain-2",
          },
        ],
        turns: [
          {
            ...fed(
              0,
              "2026-10-19T10:10:05.000Z",
              "p-me",
              "Me",
              "c-chain",
              true
            ),
            endAt: "2026-10-19T10:10:08.000Z",
            jobId: "job-chain-2",
          },
        ],
      }),
      "2026-10-19T10:10:09.000Z"
    );
    await hear(
      store,
      "c-chain",
      "2026-10-19T10:10:05.000Z",
      Date.parse("2026-10-19T10:10:09.000Z")
    );
    // Job 3: second-hop continuation whose speaker stays unidentified past NAMING_MS (refused continuation).
    apply(
      store,
      pageFixture({
        conversations: [conversation("c-chain", { closed: false })],
        jobs: [
          {
            captureEnd: "2026-10-19T10:10:12.000Z",
            captureStart: "2026-10-19T10:10:10.000Z",
            endedOnSilence: true,
            id: "job-chain-3",
          },
        ],
        turns: [
          {
            ...fed(0, "2026-10-19T10:10:10.000Z", NONE, NONE, "c-chain", false),
            endAt: "2026-10-19T10:10:12.000Z",
            jobId: "job-chain-3",
          },
        ],
      }),
      "2026-10-19T10:10:13.000Z"
    );
    await hear(
      store,
      "c-chain",
      "2026-10-19T10:10:10.000Z",
      Date.parse("2026-10-19T10:11:30.000Z")
    );
    const tasks = readTasks().map((t) => ({
      confidence: t.ask.after.confidence,
      quote: t.ask.instruction.quote,
      rootWakeStart: t.ask.after.rootWakeStart,
      speechEnd: t.ask.timing?.ended,
      speechStart: t.ask.instruction.at,
      trigger: t.ask.after.trigger,
      wakeStart: t.ask.after.wakeStart,
    }));
    expect(tasks).toStrictEqual([
      {
        confidence: "high",
        quote: "Hey Life, check my flights",
        rootWakeStart: undefined,
        speechEnd: "2026-10-19T10:10:03.000Z",
        speechStart: "2026-10-19T10:10:00.500Z",
        trigger: undefined,
        wakeStart,
      },
      {
        confidence: "high",
        quote: "also check the hotel",
        rootWakeStart: wakeStart,
        speechEnd: "2026-10-19T10:10:08.000Z",
        speechStart: "2026-10-19T10:10:05.000Z",
        trigger: "continuation",
        wakeStart: undefined,
      },
      {
        confidence: "low",
        quote: "",
        rootWakeStart: wakeStart,
        speechEnd: "2026-10-19T10:10:12.000Z",
        speechStart: "2026-10-19T10:10:10.000Z",
        trigger: "continuation",
        wakeStart: undefined,
      },
    ]);
  } finally {
    server.close();
    await rm(LEDGER, { force: true });
  }
});

/**
 * "Hey Life, dim the hall" (0 to 3 s), and what is said after it, each `[start, end, words, who]` a recording of its
 * own; `end` is where his phone heard the request end. Hears each recording as it comes, or all at once.
 */
async function heardAfter(
  after: [number, number, string, "me" | "other"][],
  {
    closed = true,
    end = 3,
    isAtOnce = false,
  }: { closed?: boolean; end?: number; isAtOnce?: boolean } = {}
): Promise<string[]> {
  const at = (s: number) =>
    new Date(Date.parse("2026-10-19T10:00:00Z") + s * 1000).toISOString();
  const said = [[0, 3, "Hey Life, dim the hall", "me"] as const, ...after].map(
    ([start, until, text, who], i) => ({
      id: `job-${i}`,
      start,
      text,
      until,
      who,
    })
  );
  const server = voiceServer(
    Object.fromEntries(
      said.map((j) => [
        `/transcription-jobs/${j.id}/transcript`,
        () => ({ turns: [{ speakerId: `p-${j.who}`, text: j.text }] }),
      ])
    )
  );
  const store = voiceStore();
  try {
    for (const [i, j] of said.entries()) {
      apply(
        store,
        pageFixture({
          conversations: [conversation("c1", { closed: false })],
          jobs: [
            {
              captureEnd: at(j.until),
              captureStart: at(j.start),
              endedOnSilence: false,
              id: j.id,
              wakeRange:
                i === 0
                  ? { closed, end: at(1), speechEnd: at(end), start: at(0) }
                  : NONE,
            },
          ],
          turns: [
            {
              ...fed(0, at(j.start), `p-${j.who}`, j.who, "c1", j.who === "me"),
              endAt: at(j.until),
              jobId: j.id,
            },
          ],
        }),
        at(j.until + 1)
      );
      if (!isAtOnce || i === said.length - 1) {
        await hear(
          store,
          "c1",
          at(isAtOnce ? 0 : j.start),
          Date.parse(at(j.until + 1))
        );
      }
    }
    // A late speaker update or a restart hears the conversation again, from any of its recordings.
    for (const j of said) {
      await hear(store, "c1", at(j.start), Date.parse(at(60)));
    }
    return readTasks().map((t) => t.ask.instruction.quote);
  } finally {
    server.close();
    await rm(LEDGER, { force: true });
  }
}

test("nothing said after a closed request joins it, by him or by someone else; without `closed` it still does", async () => {
  const dinner: [number, number, string, "me" | "other"][] = [
    [5, 7, "Are you coming to dinner?", "me"],
    [8, 9, "Yes, at eight.", "other"],
    [10, 12, "Great, see you there.", "me"],
  ];
  const only = ["Hey Life, dim the hall"];
  expect(await heardAfter(dinner)).toEqual(only);
  expect(await heardAfter(dinner, { isAtOnce: true })).toEqual(only);
  // The same talk after a quiet end, as today.
  expect((await heardAfter(dinner, { closed: false })).join(" ")).toContain(
    "dinner"
  );
  expect(await heardAfter(dinner, { closed: false, isAtOnce: true })).toEqual([
    "Hey Life, dim the hall Are you coming to dinner? Great, see you there.",
  ]);
});

test("the rest of a request said before its close joins whole, and a new wake after it is its own ask", async () => {
  const rest: [number, number, string, "me" | "other"][] = [
    [5, 8, "and the kitchen too", "me"],
    [9, 11, "Are you coming to dinner?", "me"],
  ];
  // His request ended inside the second recording: it counts whole.
  expect(await heardAfter(rest, { end: 6, isAtOnce: true })).toEqual([
    "Hey Life, dim the hall and the kitchen too",
  ]);
  expect(
    await heardAfter([[5, 8, "Hey Life, call Ana", "me"]], { isAtOnce: true })
  ).toEqual(["Hey Life, dim the hall", "Hey Life, call Ana"]);
});
