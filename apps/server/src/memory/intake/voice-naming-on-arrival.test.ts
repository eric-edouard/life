import { expect, test } from "bun:test";

import { VOICE_NAMING_READ } from "../../records/model-analysis-result";
import type { NamingQueueItem } from "../../voice-server/voice-server-speakers";
import { readPeople } from "../people/read-people";
import type { SpokenPart } from "../people/spoken-conversations";
import { readsOf } from "../runs/run";
import type { Built } from "../units/units";
import { unnamedTurnKey } from "../units/voice-units";
import type { Outside } from "./voice-naming-on-arrival";
import {
  isGroupDue,
  LIVE_GROUP_WORDS,
  NAMINGS_A_DAY,
  nameVoicesOnArrival,
  recentConversationsOf,
} from "./voice-naming-on-arrival";

const words = (n: number) => Array.from({ length: n }, () => "word").join(" ");

/** A part of recording `job` whose lines are each a voice label with its words. */
const partOf = (job: string, lines: [string, string][]): SpokenPart => ({
  at: "2026-11-21T01:27:00.000Z",
  chars: 0,
  day: "2026-11-21",
  keys: lines.map((_, n) =>
    unnamedTurnKey(
      `${job}:${n}@2026-11-21T01:27:0${n}.000Z`,
      lines[n]?.[0] ?? ""
    )
  ),
  lines: [],
  people: [],
  ref: "",
  units: [],
  until: "2026-11-21T01:30:00.000Z",
  voices: lines.map(([label, text]) => ({
    from: null,
    label,
    name: null,
    owner: false,
    text,
    time: "01:27",
  })),
});

const itemOf = (voices: [string, string][]): NamingQueueItem => ({
  clips: [],
  conversations: 1,
  evidence: [],
  id: "q1",
  isLikely: false,
  kind: "new_person",
  likely: [],
  name: null,
  personId: null,
  voices: voices.map(([jobId, speakerLabel]) => ({
    conversationId: "c1",
    jobId,
    speakerLabel,
  })),
  words: 0,
});

const builtUnitOf = (id: string, key: string): Built => ({
  messages: [],
  text: "",
  unit: {
    date: "2026-11-21",
    end: "2026-11-21T01:00:00.000Z",
    hash: "0000000000000001",
    id,
    key,
    people: [],
    refs: [],
    schemaVersion: 1,
    source: "voice",
    start: "2026-11-21T01:00:00.000Z",
    stats: { chars: 0, fromMe: 0, items: 0 },
    title: "Talk",
  },
});

test("a group is due once it said LIVE_GROUP_WORDS in this conversation, across its recordings, until a naming line holds one of its voices", () => {
  const parts = [
    partOf("job-1", [["speaker_1", words(LIVE_GROUP_WORDS - 50)]]),
    partOf("job-2", [["speaker_0", words(50)]]),
  ];
  const zara = itemOf([
    ["job-1", "speaker_1"],
    ["job-2", "speaker_0"],
    // A voice of an earlier meeting adds no words here.
    ["job-0", "speaker_3"],
  ]);
  expect(isGroupDue(parts, [zara], new Set())).toBe(true);
  expect(isGroupDue(parts, [zara], new Set(["job-1 speaker_1"]))).toBe(false);
  expect(isGroupDue(parts.slice(0, 1), [zara], new Set())).toBe(false);
  // A group of an earlier meeting only (its words counted elsewhere) is never due here.
  expect(isGroupDue(parts, [itemOf([["job-0", "speaker_3"]])], new Set())).toBe(
    false
  );
});

test("the watcher's voice read is cut as the night cuts it, closed only when lifelog closed every conversation in it", () => {
  const turn = (jobId: string, at: string) => ({
    at,
    basis: null,
    end: at,
    jobId,
    name: null,
    owner: false,
    personId: null,
    seen: at,
    turnIndex: 0,
  });
  const talks = recentConversationsOf({
    built: [
      builtUnitOf("u1", "c1"),
      builtUnitOf("u2", "c2"),
      builtUnitOf("u3", "c3"),
    ],
    closed: new Set(["c1", "c3"]),
    turns: new Map([
      ["u1", [turn("job-1", "2026-11-21T01:00:00.000Z")]],
      // Two minutes on: the same spoken conversation, though the voice server's is another and still open.
      ["u2", [turn("job-2", "2026-11-21T01:02:00.000Z")]],
      ["u3", [turn("job-3", "2026-11-21T03:00:00.000Z")]],
    ]),
  });
  expect(talks.map((t) => [t.turns.length, t.closed])).toEqual([
    [2, false],
    [1, true],
  ]);
  expect(talks[0]?.ref).toBe(
    "job-1:0@2026-11-21T01:00:00.000Z job-2:0@2026-11-21T01:02:00.000Z"
  );
});

// The pass itself, with every outside read and call injected: made-up recording job-1, one voice group in its queue.
const AT = "2026-11-21T01:00:00.000Z";
const turn = {
  at: AT,
  basis: null,
  end: AT,
  jobId: "job-1",
  name: null,
  owner: false,
  personId: null,
  seen: AT,
  turnIndex: 0,
};
const voiceRead = (
  isClosed: boolean
): Parameters<typeof nameVoicesOnArrival>[0] => ({
  built: [builtUnitOf("u1", "c1")],
  closed: new Set(isClosed ? ["c1"] : []),
  turns: new Map([["u1", [turn]]]),
});

const stubVoiceNamingEnd = (calls: number, stored: number) => ({
  calls,
  failed: 0,
  model: "stub",
  ms: 0,
  run: "stub",
  stored,
});

const stubAsked: Awaited<ReturnType<Outside["work"]>>["asked"][number] = {
  at: AT,
  call: {
    checked: () => ({ invalid: 0, value: { speakers: [] } }),
    firstAt: AT,
    input: {
      calls: [],
      day: "2026-11-21",
      lines: [],
      messages: [],
      people: [],
      voices: [],
    },
    keys: [],
    readAt: new Date(AT),
    reads: readsOf([]),
    starts: [0],
  },
  queued: true,
  read: VOICE_NAMING_READ,
};

/** The pass with a group of `count` words, the day's calls so far `today`; `made` counts the model's calls. */
function pass(
  voice: Parameters<typeof nameVoicesOnArrival>[0],
  count: number,
  examined: Set<string>,
  { today = 0 }: { today?: number } = {}
) {
  const made: { calls: number; requested: string[] } = {
    calls: 0,
    requested: [],
  };
  const outside: Partial<Outside> = {
    callsToday: () => Promise.resolve(today),
    isModelProviderReachable: () => Promise.resolve(true),
    queue: (jobs?: Set<string>): Promise<NamingQueueItem[]> => {
      made.requested.push(...(jobs ?? []));
      return Promise.resolve([itemOf([["job-1", "speaker_1"]])]);
    },
    spoken: () =>
      Promise.resolve([partOf("job-1", [["speaker_1", words(count)]])]),
    voiceNaming: () => {
      made.calls += 1;
      return Promise.resolve(stubVoiceNamingEnd(1, 1));
    },
    work: () =>
      Promise.resolve({ asked: [stubAsked], counts: { calls: 1, parts: 1 } }),
  };
  return {
    made,
    run: async () =>
      nameVoicesOnArrival(
        voice,
        await readPeople(),
        examined,
        { shownClipsOf: (item) => item },
        "unused",
        outside
      ),
  };
}

test("a closed conversation is asked once, however many passes see it", async () => {
  const examined = new Set<string>();
  const first = pass(voiceRead(true), 10, examined);
  expect(await first.run()).toBe(1);
  expect(first.made.requested).toStrictEqual(["job-1"]);
  expect(examined.size).toBe(1);
  const again = pass(voiceRead(true), 10, examined);
  expect(await again.run()).toBe(0);
  expect(again.made.calls).toBe(0);
  expect(again.made.requested).toStrictEqual([]);
});

test("a conversation still open makes no call under LIVE_GROUP_WORDS, and one at it", async () => {
  const short = pass(voiceRead(false), LIVE_GROUP_WORDS - 1, new Set());
  expect(await short.run()).toBe(0);
  expect(short.made.calls).toBe(0);
  const long = pass(voiceRead(false), LIVE_GROUP_WORDS, new Set());
  expect(await long.run()).toBe(1);
  expect(long.made.calls).toBe(1);
});

test("at the day's cap no call is made, and the conversation stays unexamined for the next pass", async () => {
  const examined = new Set<string>();
  const capped = pass(voiceRead(true), 10, examined, { today: NAMINGS_A_DAY });
  expect(await capped.run()).toBe(0);
  expect(capped.made.calls).toBe(0);
  expect(examined.size).toBe(0);
});

test("an open conversation whose work returns no calls (already read) is marked examined and does not re-poll on subsequent passes", async () => {
  const examined = new Set<string>();
  let workCalls = 0;
  const voice = voiceRead(false);
  const outside: Partial<Outside> = {
    callsToday: () => Promise.resolve(0),
    isModelProviderReachable: () => Promise.resolve(true),
    queue: () => Promise.resolve([itemOf([["job-1", "speaker_1"]])]),
    spoken: () =>
      Promise.resolve([
        partOf("job-1", [["speaker_1", words(LIVE_GROUP_WORDS)]]),
      ]),
    voiceNaming: () => Promise.resolve(stubVoiceNamingEnd(0, 0)),
    work: () => {
      workCalls += 1;
      return Promise.resolve({
        asked: [],
        counts: { calls: 0, parts: 1 },
      });
    },
  };
  const people = await readPeople();
  expect(
    await nameVoicesOnArrival(
      voice,
      people,
      examined,
      { shownClipsOf: (item) => item },
      "unused",
      outside
    )
  ).toBe(0);
  expect(workCalls).toBe(1);
  expect(examined.size).toBe(1);
  expect(
    await nameVoicesOnArrival(
      voice,
      people,
      examined,
      { shownClipsOf: (item) => item },
      "unused",
      outside
    )
  ).toBe(0);
  expect(workCalls).toBe(1);
});
