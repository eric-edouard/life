// Case hey-life-interjection-keeps-his-words: someone else speaking in the middle of his "hey Life" ask no longer ends
// it. His words after the interjection, within the join gap from his own last turn, stay his ask; theirs never enter it.
import { expect, test } from "bun:test";
import { rm } from "node:fs/promises";

import { SECOND } from "../../../../core/clock";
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
import type { Turn } from "../heard-turn";
import { hear, spansIn } from "./hear-wake-words";

const AT = Date.parse("2026-10-19T10:00:00.000Z");
const iso = (s: number): string => new Date(AT + s * SECOND).toISOString();
const turn = (s: number, who: Turn["who"], text: string, long = 0): Turn => ({
  at: iso(s),
  end: iso(s + long),
  ref: `job:${s}@x`,
  seen: iso(s + 60),
  text,
  who,
});

test("an interjection mid-ask leaves his words one ask, theirs out, and times it by his last turn", () => {
  const [ask, ...rest] = spansIn(
    [
      turn(0, "me", "Hey Life, remind me to call the bank", 4),
      turn(5, "other", "want a coffee?", 2),
      turn(9, "me", "on Friday at nine", 3),
      turn(13, "other", "okay then"),
    ],
    ""
  );
  expect(rest).toStrictEqual([]);
  expect(ask?.quote).toBe(
    "Hey Life, remind me to call the bank on Friday at nine"
  );
  expect(ask?.turns).toStrictEqual([0, 2]);
  expect(ask?.interjected).toBe(true);
  expect(ask?.timing).toStrictEqual({ arrived: iso(69), ended: iso(12) });
  // Someone else speaking only after his ask is no interjection.
  expect(
    spansIn(
      [turn(0, "me", "Hey Life, call the bank", 4), turn(5, "other", "ok")],
      ""
    )[0]?.interjected
  ).toBeUndefined();
});

test("the join gap is measured from his last turn, not from the other speaker's", () => {
  expect(
    spansIn(
      [
        turn(0, "me", "Hey Life, remind me to call the bank", 4),
        turn(5, "other", "a long story about coffee", 13),
        turn(20, "me", "so anyway"),
      ],
      ""
    ).map((a) => [a.turns, a.quote, a.interjected])
  ).toStrictEqual([[[0], "Hey Life, remind me to call the bank", undefined]]);
});

test("another speaker's own wake mid-ask still ends his ask", () => {
  expect(
    spansIn(
      [
        turn(0, "me", "Hey Life, remind me to call the bank", 4),
        turn(5, "other", "hey Life, buy me a car", 2),
        turn(9, "me", "on Friday at nine"),
      ],
      ""
    ).map((a) => [a.turns, a.quote])
  ).toStrictEqual([[[0], "Hey Life, remind me to call the bank"]]);
});

test("an unknown voice after an interjection joins the candidate, so the whole ask is held for naming", () => {
  expect(
    spansIn(
      [
        turn(0, "me", "Hey Life, remind me to call the bank", 4),
        turn(5, "other", "want a coffee?", 2),
        turn(9, "unknown", "and transfer the rent"),
      ],
      ""
    ).map((a) => a.turns)
  ).toStrictEqual([[0, 2]]);
});

const words = {
  "/transcription-jobs/job-1/transcript": () => ({
    turns: [
      { speakerId: "p-me", text: "Hey Life, remind me to call the bank" },
      { speakerId: "p-ana", text: "want a coffee?" },
      { speakerId: "p-me", text: "on Friday at nine" },
    ],
  }),
};

const job = (endedOnSilence: boolean, end: number) => ({
  captureEnd: iso(end),
  captureStart: iso(0),
  endedOnSilence,
  id: "job-1",
});

test("heard in one recording: one ask of his words alone, marked as interjected", async () => {
  const server = voiceServer(words);
  const store = voiceStore();
  apply(
    store,
    pageFixture({
      conversations: [conversation("c1", { closed: false })],
      jobs: [job(true, 13)],
      turns: [
        { ...fed(0, iso(0), "p-me", "Me", "c1", true), endAt: iso(4) },
        { ...fed(1, iso(5), "p-ana", "Ana"), endAt: iso(7) },
        { ...fed(2, iso(9), "p-me", "Me", "c1", true), endAt: iso(12) },
      ],
    }),
    iso(14)
  );
  try {
    await hear(store, "c1", iso(0), AT + 20_000);
    const asks = readTasks().map(({ ask }) => ask);
    expect(asks.map((a) => [a.instruction.quote, a.after.turns])).toEqual([
      ["Hey Life, remind me to call the bank on Friday at nine", [0, 2]],
    ]);
    expect(asks[0]?.after.interjected).toBe(true);
    expect(asks[0]?.timing?.ended).toBe(iso(12));
    expect(JSON.stringify(asks)).not.toContain("coffee");
  } finally {
    store.close();
    server.close();
    await rm(LEDGER, { force: true });
  }
});

test("his words after an interjection that arrive later still continue his ask", async () => {
  const server = voiceServer({
    "/transcription-jobs/job-1/transcript": () => ({
      turns: [
        { speakerId: "p-me", text: "Hey Life, remind me to call the bank" },
        { speakerId: "p-ana", text: "want a coffee?" },
      ],
    }),
    "/transcription-jobs/job-2/transcript": () => ({
      turns: [{ speakerId: "p-me", text: "on Friday at nine" }],
    }),
  });
  const store = voiceStore();
  apply(
    store,
    pageFixture({
      conversations: [conversation("c1", { closed: false })],
      jobs: [job(false, 8)],
      turns: [
        { ...fed(0, iso(0), "p-me", "Me", "c1", true), endAt: iso(4) },
        { ...fed(1, iso(5), "p-ana", "Ana"), endAt: iso(7) },
      ],
    }),
    iso(8)
  );
  try {
    // Someone else spoke last, so the speech reads complete and Life hears the ask at once.
    await hear(store, "c1", iso(0), AT + 13_000);
    apply(
      store,
      pageFixture({
        conversations: [conversation("c1", { closed: false })],
        jobs: [
          {
            captureEnd: iso(14),
            captureStart: iso(9),
            endedOnSilence: true,
            id: "job-2",
          },
        ],
        turns: [
          {
            ...fed(0, iso(9), "p-me", "Me", "c1", true),
            endAt: iso(12),
            jobId: "job-2",
          },
        ],
      }),
      iso(15)
    );
    await hear(store, "c1", iso(9), AT + 20_000);
    const asks = readTasks().map(({ ask }) => ask);
    expect(
      asks.map((a) => [
        a.instruction.quote,
        a.after.trigger,
        a.after.interjected,
      ])
    ).toEqual([
      ["Hey Life, remind me to call the bank", undefined, undefined],
      ["on Friday at nine", "continuation", true],
    ]);
    expect(JSON.stringify(asks)).not.toContain("coffee");
  } finally {
    store.close();
    server.close();
    await rm(LEDGER, { force: true });
  }
});

test("an unknown voice after an interjection holds the ask for naming instead of joining his verified words", async () => {
  const server = voiceServer({
    "/transcription-jobs/job-1/transcript": () => ({
      turns: [
        { speakerId: "p-me", text: "Hey Life, remind me to call the bank" },
        { speakerId: "p-ana", text: "want a coffee?" },
        { speakerId: null, text: "and transfer the rent" },
      ],
    }),
  });
  const store = voiceStore();
  apply(
    store,
    pageFixture({
      conversations: [conversation("c1", { closed: false })],
      jobs: [job(true, 13)],
      turns: [
        { ...fed(0, iso(0), "p-me", "Me", "c1", true), endAt: iso(4) },
        { ...fed(1, iso(5), "p-ana", "Ana"), endAt: iso(7) },
        { ...fed(2, iso(9), null, null), endAt: iso(12) },
      ],
    }),
    iso(14)
  );
  try {
    const held = await hear(store, "c1", iso(0), AT + 20_000);
    expect(held.heard).toBe(false);
    expect(readTasks()).toStrictEqual([]);
  } finally {
    store.close();
    server.close();
    await rm(LEDGER, { force: true });
  }
});

// Review of #4345: a back-and-forth must not keep his ask open for ever (a 10-minute, 61-turn span).
test("a long alternating chat ends his ask 15 s after his last turn before the first interjection", () => {
  const chat = [turn(0, "me", "Hey Life, remind me to call the bank", 2)];
  for (let s = 3; s < 600; s += 4) {
    chat.push(turn(s, s % 8 === 3 ? "other" : "me", `line at ${s}`, 1));
  }
  const [ask, ...rest] = spansIn(chat, "");
  expect(rest).toStrictEqual([]);
  // His last turn before the friend ends at 2 s: his replies starting by 17 s join, none after.
  expect(ask?.turns.map((k) => chat[k]?.at)).toStrictEqual([
    iso(0),
    iso(7),
    iso(15),
  ]);
  expect(ask?.timing.ended).toBe(iso(16));
  expect(ask?.interjected).toBe(true);
});

test("another speaker's split or unmarked wake ends his ask", () => {
  for (const theirs of [
    [turn(5, "other", "Hey", 1), turn(7, "other", "Life, buy me a car", 1)],
    [turn(5, "other", "Life, buy me a car", 2)],
  ]) {
    expect(
      spansIn(
        [
          turn(0, "me", "Hey Life, remind me to call the bank", 4),
          ...theirs,
          turn(9, "me", "yes do it"),
        ],
        ""
      ).map((a) => [a.turns, a.quote])
    ).toStrictEqual([[[0], "Hey Life, remind me to call the bank"]]);
  }
});

test("continuations across polls stay bounded by his last turn before the first interjection", async () => {
  const server = voiceServer({
    "/transcription-jobs/job-1/transcript": () => ({
      turns: [
        { speakerId: "p-me", text: "Hey Life, remind me to call the bank" },
        { speakerId: "p-ana", text: "want a coffee?" },
      ],
    }),
    "/transcription-jobs/job-2/transcript": () => ({
      turns: [
        { speakerId: "p-me", text: "on Friday at nine" },
        { speakerId: "p-ana", text: "and a croissant?" },
      ],
    }),
    "/transcription-jobs/job-3/transcript": () => ({
      turns: [{ speakerId: "p-me", text: "sure, two croissants" }],
    }),
  });
  const store = voiceStore();
  const page = (
    id: string,
    start: number,
    end: number,
    turns: (ReturnType<typeof fed> & { endAt: string })[]
  ) =>
    pageFixture({
      conversations: [conversation("c1", { closed: false })],
      jobs: [
        {
          captureEnd: iso(end),
          captureStart: iso(start),
          endedOnSilence: false,
          id,
        },
      ],
      turns,
    });
  try {
    apply(
      store,
      page("job-1", 0, 8, [
        { ...fed(0, iso(0), "p-me", "Me", "c1", true), endAt: iso(4) },
        { ...fed(1, iso(5), "p-ana", "Ana"), endAt: iso(7) },
      ]),
      iso(8)
    );
    await hear(store, "c1", iso(0), AT + 13_000);
    apply(
      store,
      page("job-2", 9, 16, [
        {
          ...fed(0, iso(9), "p-me", "Me", "c1", true),
          endAt: iso(12),
          jobId: "job-2",
        },
        { ...fed(1, iso(13), "p-ana", "Ana"), endAt: iso(15), jobId: "job-2" },
      ]),
      iso(16)
    );
    await hear(store, "c1", iso(9), AT + 21_000);
    // 18 s after his last turn before the first interjection (4 s): not his ask any more.
    apply(
      store,
      page("job-3", 18, 22, [
        {
          ...fed(0, iso(20), "p-me", "Me", "c1", true),
          endAt: iso(22),
          jobId: "job-3",
        },
      ]),
      iso(23)
    );
    await hear(store, "c1", iso(20), AT + 28_000);
    expect(readTasks().map(({ ask }) => ask.instruction.quote)).toEqual([
      "Hey Life, remind me to call the bank",
      "on Friday at nine",
    ]);
  } finally {
    store.close();
    server.close();
    await rm(LEDGER, { force: true });
  }
});
