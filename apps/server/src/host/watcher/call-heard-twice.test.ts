import { expect, test } from "bun:test";

import { SECOND } from "../../core/clock";
import { readTasks } from "../../memory/ledger/read-ledger";
import { voiceUnits } from "../../memory/units/gather";
import { loadTruth } from "../../memory/identity/read-truth";
import { conversationsBetween } from "../../sources/voice-server/voice-server-conversations";
import { apply } from "../../sources/voice-server/voice-server-feed";
import { recordingsOf } from "../../sources/voice-server/voice-server-speech";
import { liveConversations } from "../../sources/voice-server/voice-turns";
import {
  conversation,
  pageFixture,
  turnFixture,
  voiceServer,
  voiceStore,
} from "../../test-data/store-fixtures";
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
  test(`a call both recorded is one conversation and one ask, the ${first} first`, async () => {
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
    const asked = () => readTasks().filter((t) => JSON.stringify(t).includes(day)).length;
    const now = Date.parse(call.iso(90));
    try {
      for (const side of [first, second]) {
        apply(store, call[side].page, call.iso(62));
        await hear(store, call[side].c, "", now);
        expect(asked()).toBe(1);
      }
      // Heard again whole, as after a restart.
      await hear(store, call.pendant.c, "", now);
      await hear(store, call.computer.c, "", now);
      expect(asked()).toBe(1);
      // His phone marked the Pendant's wake: the computer's ask of the same words answers it, no refusal beside it.
      endSilentMarkedWakes(store, new Map(), now + 300 * SECOND);
      expect(readAskForRef(`wake:jp-${n}`)).toBeUndefined();

      expect([...liveConversations(store)]).toEqual([call.computer.c]);
      expect(
        conversationsBetween(
          store,
          call.iso(0),
          call.iso(60),
          new Map()
        ).map((c) => [c.id, c.names])
      ).toEqual([[call.computer.c, ["Ana"]]]);
      expect(
        recordingsOf(store, call.iso(0), call.iso(30))?.map((r) => [
          r.conversation,
          r.turns,
        ])
      ).toEqual([[call.computer.c, 3]]);
      // One unit, so one reading, so each promise once; it holds the wake whichever recording was asked.
      const { built } = await voiceUnits(
        store,
        new Date(0),
        await loadTruth()
      );
      expect(built.map((b) => [b.unit.key, b.unit.stats.items])).toEqual([
        [call.computer.c, 3],
      ]);
      expect(built[0]?.unit.marked).toHaveLength(1);
    } finally {
      store.db.close();
      server.close();
    }
  });
}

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
    expect(
      store.db
        .query<{ job_id: string }, []>(
          "select job_id from heard_turns where conversation_id = 'pendant-3' order by start_at"
        )
        .all()
        .map((t) => t.job_id)
    ).toEqual(["before", "import", "quiet"]);
  } finally {
    store.db.close();
  }
});
