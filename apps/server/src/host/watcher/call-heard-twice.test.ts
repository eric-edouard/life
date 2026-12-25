import { expect, test } from "bun:test";

import { SECOND } from "../../core/clock";
import { loadTruth } from "../../memory/identity/read-truth";
import { readTasks } from "../../memory/ledger/read-ledger";
import { voiceUnits } from "../../memory/units/gather";
import {
  conversation,
  pageFixture,
  turnFixture,
  voiceServer,
  voiceStore,
} from "../../test-data/store-fixtures";
import { conversationsBetween } from "../../voice-server/voice-server-conversations";
import { apply } from "../../voice-server/voice-server-feed";
import { recordingsOf } from "../../voice-server/voice-server-speech";
import {
  liveConversations,
  turnsBetween,
} from "../../voice-server/voice-turns";
import { readAskForRef } from "../acts/asks";
import { hear } from "./hear-wake-words";
import { endSilentMarkedWakes } from "./marked-wake-ends";

// A call on the computer, recorded by the computer (both sides) and by the Pendant (his side and what the room let
// through). Life reads it once, whichever recording's words come first.

/** A call at `day`, `s` seconds in, its Pendant a second behind. */
const callOn = (day: string, n: number) => {
  const iso = (s: number) =>
    new Date(Date.parse(`${day}T10:00:00.000Z`) + s * SECOND).toISOString();
  const [me, ana] = [
    { id: "p-me", name: "Me" },
    { id: "p-ana", name: "Ana" },
  ];
  const page = (
    source: string,
    job: string,
    c: string,
    turns: [number, number, typeof me][]
  ) =>
    pageFixture({
      conversations: [
        conversation(c, { closed: true, endAt: iso(60), startAt: iso(0) }),
      ],
      jobs: [
        {
          captureEnd: iso(60),
          captureStart: iso(0),
          endedOnSilence: true,
          firstPage: 0,
          id: job,
          lastPage: 59,
          sourceId: source,
          state: "completed",
          ...(source.startsWith("computer:")
            ? {}
            : { wakeRange: { endAt: iso(11), startAt: iso(10) } }),
        },
      ],
      turns: turns.map(([from, to, who], i) => ({
        ...turnFixture(i, iso(from), who.id, who.name, c, who === me),
        endAt: iso(to),
        jobId: job,
      })),
    });
  return {
    computer: {
      c: `mac-${n}`,
      page: page("computer:desk", `jm-${n}`, `mac-${n}`, [
        [1, 5, ana],
        [10, 15, me],
        [20, 25, ana],
      ]),
    },
    iso,
    pendant: {
      c: `pendant-${n}`,
      page: page("pendant-1", `jp-${n}`, `pendant-${n}`, [
        [11, 16, me],
        [21, 26, ana],
      ]),
    },
  };
};

const WAKE = "Hey Life, remind me to send Ana the keys";
const words = (texts: string[]) => () => ({
  turns: texts.map((text) => ({ speakerId: null, text })),
});

for (const [n, day, first, second] of [
  [1, "2026-10-19", "pendant", "computer"],
  [2, "2026-10-20", "computer", "pendant"],
] as const) {
  test(`a call both recorded is one conversation and never wakes from the computer side, the ${first} first`, async () => {
    const server = voiceServer({
      [`/transcription-jobs/jm-${n}/transcript`]: words([
        "Can you send me the keys tomorrow?",
        WAKE,
        "Thank you",
      ]),
      [`/transcription-jobs/jp-${n}/transcript`]: words([WAKE, "Thank you"]),
    });
    const call = callOn(day, n);
    const store = voiceStore();
    const asked = () =>
      readTasks().filter((t) => JSON.stringify(t).includes(day)).length;
    const now = Date.parse(call.iso(90));
    // Computer-call turns never trigger "Hey Life"; if the Pendant arrived before the computer covered it, that one ask stands.
    const expectedAsks = first === "pendant" ? 1 : 0;
    try {
      for (const side of [first, second]) {
        apply(store, call[side].page, call.iso(62));
        await hear(store, call[side].c, "", now);
        expect(asked()).toBe(expectedAsks);
      }
      // Heard again whole, as after a restart.
      await hear(store, call.pendant.c, "", now);
      await hear(store, call.computer.c, "", now);
      expect(asked()).toBe(expectedAsks);
      if (first === "pendant") {
        endSilentMarkedWakes(store, new Map(), now + 300 * SECOND);
      }
      expect(readAskForRef(`wake:jp-${n}`)).toBeUndefined();

      expect([...liveConversations(store)]).toEqual([call.computer.c]);
      expect(
        conversationsBetween(store, call.iso(0), call.iso(60), new Map()).map(
          (c) => [c.id, c.names]
        )
      ).toEqual([[call.computer.c, ["Ana"]]]);
      expect(
        recordingsOf(store, call.iso(0), call.iso(30))?.map((r) => [
          r.conversation,
          r.turns,
        ])
      ).toEqual([[call.computer.c, 3]]);
      // One unit, so one reading, so each promise once; computer calls carry no wake marks.
      const { built } = await voiceUnits(store, new Date(0), await loadTruth());
      expect(built.map((b) => [b.unit.key, b.unit.stats.items])).toEqual([
        [call.computer.c, 3],
      ]);
      expect(built[0]?.unit.marked ?? []).toHaveLength(0);
    } finally {
      store.close();
      server.close();
    }
  });
}

test("computer calls never trigger Hey Life wakes or speaker-not-identified refusals", async () => {
  const day = "2026-10-24";
  const server = voiceServer({
    "/transcription-jobs/jm-6/transcript": words([
      WAKE,
      "Hey Life, check my calendar",
    ]),
  });
  const call = callOn(day, 6);
  const store = voiceStore();
  const now = Date.parse(call.iso(600));
  try {
    apply(
      store,
      pageFixture({
        conversations: call.computer.page.conversations,
        jobs: call.computer.page.jobs,
        turns: [
          {
            ...turnFixture(
              0,
              call.iso(10),
              "p-me",
              "Me",
              call.computer.c,
              true
            ),
            endAt: call.iso(15),
            jobId: "jm-6",
          },
          {
            ...turnFixture(1, call.iso(20), null, null, call.computer.c, false),
            endAt: call.iso(25),
            jobId: "jm-6",
          },
        ],
      }),
      call.iso(62)
    );
    await hear(store, call.computer.c, "", now);
    expect(
      readTasks().filter((t) => JSON.stringify(t).includes(day))
    ).toHaveLength(0);
  } finally {
    store.close();
    server.close();
  }
});

test("what the Pendant alone heard stays: before the call, and a source with no words near it", () => {
  const call = callOn("2026-10-21", 3);
  const store = voiceStore();
  try {
    apply(store, call.computer.page, call.iso(62));
    const alone = (id: string, from: number, to: number) => ({
      ...turnFixture(0, call.iso(from), null, null, "pendant-3"),
      endAt: call.iso(to),
      jobId: id,
    });
    apply(
      store,
      pageFixture({
        conversations: [
          conversation("pendant-3", {
            endAt: call.iso(50),
            startAt: call.iso(-30),
          }),
        ],
        jobs: ["before", "quiet", "import"].map((id, i) => ({
          captureEnd: call.iso(50),
          captureStart: call.iso(-30),
          endedOnSilence: true,
          firstPage: i,
          id,
          lastPage: i,
          sourceId: id === "import" ? "import:notes" : "pendant-1",
          state: "completed",
        })),
        // Mostly before the call; 15 s after the computer's last words; an imported recording's own.
        turns: [
          alone("before", -10, 4),
          alone("quiet", 40, 45),
          alone("import", 11, 15),
        ],
      }),
      call.iso(63)
    );
    expect(turnsBetween(store, "pendant-3").map((t) => t.jobId)).toEqual([
      "before",
      "import",
      "quiet",
    ]);
  } finally {
    store.close();
  }
});

test("the owner's words stay while the computer has only the other person's near them", () => {
  const call = callOn("2026-10-22", 4);
  const store = voiceStore();
  const me = {
    basis: null,
    isNoOne: false,
    isOwner: true,
    label: null,
    personId: "p-me",
    personName: "Me",
  };
  const nobody = {
    basis: null,
    isNoOne: false,
    isOwner: false,
    label: null,
    personId: null,
    personName: null,
  };
  const mac = (speaker: typeof nobody | typeof me) => {
    const [job] = call.computer.page.jobs;
    const turnOf = (
      i: number,
      from: number,
      to: number,
      who: typeof me | typeof nobody
    ) => ({
      conversationId: call.computer.c,
      endAt: call.iso(to),
      jobId: "jm-4",
      speaker: who,
      startAt: call.iso(from),
      turnIndex: i,
    });
    return pageFixture({
      conversations: call.computer.page.conversations,
      jobs: [job],
      turns: [
        turnOf(0, 1, 5, nobody),
        turnOf(1, 6, 12, speaker),
        turnOf(2, 20, 25, nobody),
      ].filter((t) => t.turnIndex !== 1 || speaker !== nobody),
    });
  };
  try {
    apply(
      store,
      pageFixture({
        conversations: call.pendant.page.conversations,
        jobs: call.pendant.page.jobs,
        turns: [
          {
            ...turnFixture(0, call.iso(6), "p-me", "Me", "pendant-4", true),
            endAt: call.iso(12),
            jobId: "jp-4",
          },
          {
            ...turnFixture(1, call.iso(21), null, null, "pendant-4"),
            endAt: call.iso(26),
            jobId: "jp-4",
          },
        ],
      }),
      call.iso(62)
    );
    const shown = () =>
      turnsBetween(store, "pendant-4").map((t) => t.turnIndex);
    apply(store, mac(nobody), call.iso(63));
    expect(shown()).toEqual([0]);
    // The computer has them as his: once is enough.
    apply(store, mac(me), call.iso(64));
    expect(shown()).toEqual([]);
  } finally {
    store.close();
  }
});

test("an unknown voice the Pendant heard stays unless a computer's turn covers half of it", () => {
  const call = callOn("2026-10-23", 5);
  const store = voiceStore();
  const unknown = (i: number, from: number, to: number) => ({
    ...turnFixture(i, call.iso(from), null, null, "pendant-5"),
    endAt: call.iso(to),
    jobId: "jp-5",
  });
  try {
    // The computer has the caller alone, to a split second into his: his own words at 6-12 s are the Pendant's only copy.
    apply(
      store,
      pageFixture({
        ...call.computer.page,
        turns: [
          [1, 6.2],
          [20, 25],
        ].map(([from = 0, to = 0], i) => ({
          ...turnFixture(i, call.iso(from), "p-ana", "Ana", "mac-5"),
          endAt: call.iso(to),
          jobId: "jm-5",
        })),
      }),
      call.iso(62)
    );
    apply(
      store,
      pageFixture({
        ...call.pendant.page,
        turns: [unknown(0, 6, 12), unknown(1, 21, 26)],
      }),
      call.iso(63)
    );
    expect(turnsBetween(store, "pendant-5").map((t) => t.turnIndex)).toEqual([
      0,
    ]);
  } finally {
    store.close();
  }
});
