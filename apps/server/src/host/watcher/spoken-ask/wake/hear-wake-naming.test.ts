import { expect, test } from "bun:test";
import { rm } from "node:fs/promises";

import { SECOND } from "../../../../core/clock";
import { AGENT_SERVICE_ID } from "../../../../core/life-names";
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
import {
  readConversations,
  turnRef,
} from "../../../../voice-server/voice-turns";
import { resumed } from "../hearing-queue";
import { hear } from "./hear-wake-words";
import { endSilentMarkedWakes } from "./marked-wake-ends";

const NONE: null = null;
const AT = Date.parse("2026-10-19T10:00:00.000Z");
const iso = (s: number): string => new Date(AT + s * SECOND).toISOString();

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
      expect((await hear(store, "c1", from, AT + 11000)).heard).toBe(false);
      const quotes = () => readTasks().map((t) => t.ask.instruction.quote);
      expect(quotes()).toEqual([
        ...(separate ? ["Hey Life, check the list"] : []),
        "Hey Life, check the time",
      ]);
      await hear(store, "c1", from, AT + 50000);
      expect(quotes().at(-1)).toBe("");
      apply(
        store,
        pageFixture({ turns: [fed(1, iso(4), "p-me", "Me", "c1", true)] }),
        iso(51)
      );
      await hear(store, "c1", "", AT + 52000);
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
      const from = resumed(store, AT + 603000).get("c1")?.from ?? "";
      expect(from).toBe(iso(4));
      expect((await hear(store, "c1", from, AT + 603000)).heard).toBe(false);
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
        await hear(store, "c1", from, AT + 606000);
      }
      await hear(store, "c1", from, AT + 642000);
      await hear(store, "c1", from, AT + 643000);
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
        ].map((text) => ({ speakerId: null, text })),
      }),
    });
    const store = voiceStore();
    try {
      apply(
        store,
        pageFixture({
          jobs: [
            {
              captureEnd: iso(10),
              captureStart: iso(0),
              endedOnSilence: true,
              id: "job-1",
              wakeRange: { end: iso(3), start: iso(2) },
            },
          ],
          turns: [
            speaker === "unknown"
              ? fed(0, iso(0), NONE, NONE)
              : fed(0, iso(0), "me", "Me", "c1", true),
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
      await hear(store, "c1", iso(2), AT + 10_000);
      expect(readTasks()).toHaveLength(speaker === "owner" ? 1 : 0);
      await hear(store, "c1", iso(2), AT + 50_000);
      expect(readTasks()).toHaveLength(1);
      await hear(store, "c1", "", AT + 51_000);
      expect(
        readTasks().map(({ ask }) => [
          ask.instruction.quote,
          ask.after.wakeStart,
        ])
      ).toEqual([
        // The guest's "background" is left out; his "unrelated" 2 s later is still his ask.
        [
          speaker === "owner" ? "Hé Life, check Lyon non, Lille unrelated" : "",
          iso(2),
        ],
      ]);
    } finally {
      store.close();
      server.close();
      await rm(LEDGER, { force: true });
    }
  });
}

test("voice refusal asks store exact turnRefs for every turn in the refused span", async () => {
  const server = voiceServer({
    "/transcription-jobs/job-refusal/transcript": () => ({
      turns: [
        { speakerId: NONE, text: "Hey Life, check the train" },
        { speakerId: NONE, text: "to Lyon tomorrow" },
      ],
    }),
  });
  const store = voiceStore();
  try {
    apply(
      store,
      pageFixture({
        turns: [
          { ...fed(0, iso(0), NONE, NONE, "c1", false), jobId: "job-refusal" },
          { ...fed(1, iso(3), NONE, NONE, "c1", false), jobId: "job-refusal" },
        ],
      }),
      iso(10)
    );
    await hear(store, "c1", "", AT + 55_000);
    const [task] = readTasks();
    expect(task?.ask.why).toBe("speaker not identified");
    expect(task?.ask.after.confidence).toBe("low");
    expect(task?.ask.instruction.quote).toBe("");
    expect(task?.ask.after.turnRefs).toEqual([
      turnRef("job-refusal", 0, iso(0)),
      turnRef("job-refusal", 1, iso(3)),
    ]);
  } finally {
    store.close();
    server.close();
    await rm(LEDGER, { force: true });
  }
});

test("finality: owner answer (basis=owner) during the 40 s hold stays held then refuses, while automatic recognition still dispatches", async () => {
  const server = voiceServer({
    "/transcription-jobs/job-hold-owner/transcript": () => ({
      turns: [{ speakerId: NONE, text: "Hey Life, check the weather" }],
    }),
    "/transcription-jobs/job-hold-auto/transcript": () => ({
      turns: [{ speakerId: NONE, text: "Hey Life, check the time" }],
    }),
  });
  const store = voiceStore();
  try {
    apply(
      store,
      pageFixture({
        turns: [
          {
            ...fed(0, iso(0), NONE, NONE, "c-owner", false, null),
            jobId: "job-hold-owner",
          },
          {
            ...fed(0, iso(0), NONE, NONE, "c-auto", false, null),
            jobId: "job-hold-auto",
          },
        ],
      }),
      iso(5)
    );
    // Both spans are held during the 40 s window.
    expect((await hear(store, "c-owner", "", AT + 10_000)).heard).toBe(false);
    expect((await hear(store, "c-auto", "", AT + 10_000)).heard).toBe(false);
    expect(readTasks()).toHaveLength(0);

    // Owner manually assigns job-hold-owner:0 via any path (feed emits basis="owner");
    // job-hold-auto:0 is recognized automatically (feed emits basis="recognized").
    apply(
      store,
      pageFixture({
        turns: [
          {
            ...fed(0, iso(0), "p-me", "Me", "c-owner", true, "owner"),
            jobId: "job-hold-owner",
          },
          {
            ...fed(0, iso(0), "p-me", "Me", "c-auto", true, "recognized"),
            jobId: "job-hold-auto",
          },
        ],
      }),
      iso(16)
    );
    // During the hold: owner-answered span stays held (never dispatches); recognized span dispatches.
    expect((await hear(store, "c-owner", "", AT + 20_000)).heard).toBe(false);
    expect((await hear(store, "c-auto", "", AT + 20_000)).heard).toBe(true);
    expect(readTasks().map((t) => t.ask.instruction.quote)).toEqual([
      "Hey Life, check the time",
    ]);

    // After the 40 s hold expires: owner-answered span settles as a wordless voice refusal, never dispatching.
    await hear(store, "c-owner", "", AT + 50_000);
    expect(
      readTasks().map((t) => [t.ask.instruction.quote, t.ask.after.confidence])
    ).toEqual([
      ["Hey Life, check the time", "high"],
      ["", "low"],
    ]);
  } finally {
    store.close();
    server.close();
    await rm(LEDGER, { force: true });
  }
});

test("finality: automatic recognition in the same recording still dispatches when another speaker or turn has an owner answer", async () => {
  const server = voiceServer({
    "/transcription-jobs/job-mixed/transcript": () => ({
      turns: [
        { speakerId: NONE, text: "Guest talking here" },
        { speakerId: NONE, text: "Hey Life, check the train" },
        { speakerId: NONE, text: "Hey Life, owner answered turn" },
      ],
    }),
  });
  const store = voiceStore();
  try {
    apply(
      store,
      pageFixture({
        turns: [
          // Guest turn answered by owner.
          {
            ...fed(0, iso(0), "p-ana", "Ana", "c-mixed", false, "owner"),
            endAt: iso(2),
            jobId: "job-mixed",
          },
          // Owner turn recognized automatically in the same recording.
          {
            ...fed(1, iso(5), "p-me", "Me", "c-mixed", true, "recognized"),
            endAt: iso(8),
            jobId: "job-mixed",
          },
          // Later turn in the same recording assigned to owner by manual answer.
          {
            ...fed(2, iso(30), "p-me", "Me", "c-mixed", true, "owner"),
            endAt: iso(33),
            jobId: "job-mixed",
          },
        ],
      }),
      iso(35)
    );
    await hear(store, "c-mixed", "", AT + 40_000);
    // Turn 1 (recognized) dispatches immediately; turn 2 (basis=owner) stays held and never dispatches.
    expect(readTasks().map((t) => t.ask.instruction.quote)).toEqual([
      "Hey Life, check the train",
    ]);
    await hear(store, "c-mixed", "", AT + 80_000);
    expect(
      readTasks().map((t) => [t.ask.instruction.quote, t.ask.after.confidence])
    ).toEqual([
      ["Hey Life, check the train", "high"],
      ["", "low"],
    ]);
  } finally {
    store.close();
    server.close();
    await rm(LEDGER, { force: true });
  }
});

test("finality: owner correction after a voice refusal never releases or dispatches the request", async () => {
  const server = voiceServer({
    "/transcription-jobs/job-after-refusal/transcript": () => ({
      turns: [{ speakerId: NONE, text: "Hey Life, send the note" }],
    }),
  });
  const store = voiceStore();
  try {
    apply(
      store,
      pageFixture({
        turns: [
          {
            ...fed(0, iso(0), NONE, NONE, "c1", false, null),
            jobId: "job-after-refusal",
          },
        ],
      }),
      iso(5)
    );
    // Hold expires -> refusal recorded with exact turnRefs and wakeTurnRef.
    await hear(store, "c1", "", AT + 50_000);
    expect(
      readTasks().map((t) => [t.ask.instruction.quote, t.ask.after.confidence])
    ).toEqual([["", "low"]]);

    // Later owner confirms the turn.
    apply(
      store,
      pageFixture({
        turns: [
          {
            ...fed(0, iso(0), "p-me", "Me", "c1", true, "owner"),
            jobId: "job-after-refusal",
          },
        ],
      }),
      iso(181)
    );
    await hear(store, "c1", "", AT + 185_000);
    // Still only the original wordless refusal; never dispatched.
    expect(
      readTasks().map((t) => [t.ask.instruction.quote, t.ask.after.confidence])
    ).toEqual([["", "low"]]);
  } finally {
    store.close();
    server.close();
    await rm(LEDGER, { force: true });
  }
});

test("finality: owner correction after a silent marked-wake end never writes a new ask or dispatches", async () => {
  const server = voiceServer({
    "/transcription-jobs/job-after-silent/transcript": () => ({
      turns: [{ speakerId: NONE, text: "Hey Life, check the flights" }],
    }),
  });
  const store = voiceStore();
  try {
    apply(
      store,
      pageFixture({
        conversations: [conversation("c-silent")],
        jobs: [
          {
            captureEnd: iso(15),
            captureStart: iso(0),
            endedOnSilence: true,
            id: "job-after-silent",
            state: "completed",
            wakeRange: { end: iso(3), start: iso(0) },
          },
        ],
        turns: [
          {
            ...fed(0, iso(0), NONE, NONE, "c-silent", false, null),
            endAt: iso(4),
            jobId: "job-after-silent",
          },
        ],
      }),
      iso(5)
    );
    // Silent marked-wake end closes the recording once settled.
    endSilentMarkedWakes(store, new Map(), AT + 120_000);
    expect(
      readTasks().map((t) => [t.ask.instruction.ref, t.ask.after.markedWakeEnd])
    ).toEqual([["wake:job-after-silent", "voiceUnknown"]]);

    // Later the feed updates the turn to owner (even if marked recognized): finality holds in hear().
    apply(
      store,
      pageFixture({
        turns: [
          {
            ...fed(0, iso(0), "p-me", "Me", "c-silent", true, "owner"),
            endAt: iso(4),
            jobId: "job-after-silent",
          },
        ],
      }),
      iso(200)
    );
    await hear(store, "c-silent", "", AT + 205_000);
    expect(readTasks()).toHaveLength(1);
    expect(readTasks()[0]?.ask.after.markedWakeEnd).toBe("voiceUnknown");
  } finally {
    store.close();
    server.close();
    await rm(LEDGER, { force: true });
  }
});
