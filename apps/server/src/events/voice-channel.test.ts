import { afterEach, expect, setSystemTime, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HOUR, iso, MIN } from "../core/clock";
import { setSettings, settings } from "../core/settings";
import { NO_DELETIONS } from "../memory/corrections/deletions";
import { readPeople } from "../memory/people/read-people";
import { encode } from "../memory/store/page-cursor";
import { localDate } from "../memory/time/zone-store";
import { voiceUnitId } from "../memory/units/unit-ids";
import type { transcripts } from "../memory/units/unit-words";
import {
  conversation,
  pageFixture,
  turnFixture,
} from "../test-data/store-fixtures";
import { apply, Page } from "../voice-server/voice-server-feed";
import { openStore } from "../voice-server/voice-store";
import { pollChannelEvents } from "./channel-events-poll";
import { voiceChannelOf } from "./event-channels";
import { matcherOf } from "./event-match";
import { filterRefusalOf } from "./wait-filters";

// The lifelog channel (`conversation.recorded`): one event per conversation the voice server closed, matched by who was
// on it, a window, or words read on the Mac only for a filter whose other keys pass; never words in a payload.
// Made-up people, conversations and words; the watcher's store is a fresh one in a temp folder.

afterEach(() => setSystemTime());

const START = Date.parse("2026-11-20T10:00:00Z");
const PERSON = /^person:/;
const at = (min: number) => iso(START + min * MIN);

/** A watcher store, the channel over it, and how many times words were read per recording. */
function lifelog() {
  const watch = mkdtempSync(join(tmpdir(), "life-voice-"));
  const store = openStore(watch);
  const reads: string[] = [];
  const readWords: typeof transcripts = (turns) => {
    reads.push(...new Set(turns.map((t) => t.jobId)));
    return Promise.resolve(
      new Map([
        [
          "j1",
          [
            { speakerId: null, text: "the boat leaves at noon" },
            { speakerId: null, text: "fine" },
          ],
        ],
        ["j2", [{ speakerId: null, text: "lunch tomorrow?" }]],
      ])
    );
  };
  const channel = voiceChannelOf(watch, readWords);
  /** Conversation `id` from `from` to `to` minutes, its turns in recording `job`, closed or not, with Test Ana on it. */
  const said = (
    id: string,
    job: string,
    from: number,
    to: number,
    closed = true
  ) =>
    apply(
      store,
      Page.parse(
        pageFixture({
          conversations: [
            conversation(id, { closed, endAt: at(to), startAt: at(from) }),
          ],
          turns: [
            { ...turnFixture(0, at(from), null, null, id, true), jobId: job },
            {
              ...turnFixture(1, at(from + 1), null, "Test Ana", id),
              jobId: job,
            },
          ],
        })
      )
    );
  return { channel, reads, said };
}

test("one event per closed conversation, none while it is open; facts only, never words", async () => {
  setSystemTime(START + 2 * HOUR);
  const { channel, said } = lifelog();
  said("c1", "j1", 0, 10);
  said("c2", "j2", 20, 30, false);
  const people = await readPeople();
  const events = await channel.read(
    START + 2 * HOUR,
    [{ channels: ["voice"], text_matches: "boat" }],
    people
  );
  expect(events.map((x) => [x.eventId, x.ref])).toEqual([
    [`j1:0@${at(0)}..${at(10)}`, `j1:0@${at(0)}`],
  ]);
  const [e] = events;
  expect(e?.at).toBe(at(10));
  expect(Object.keys(e?.payload ?? {}).sort()).toEqual([
    "at",
    "id",
    "people",
    "source",
    "turn",
    "until",
  ]);
  expect(e?.payload.people).toEqual([expect.stringMatching(PERSON)]);
  expect(JSON.stringify(e?.payload)).not.toContain("boat");
});

test("words are read only for a filter whose other keys pass, once per conversation, and only tested", async () => {
  setSystemTime(START + 2 * HOUR);
  const { channel, reads, said } = lifelog();
  said("c1", "j1", 0, 10);
  const people = await readPeople();
  const read = (f: Record<string, unknown>) =>
    channel.read(START + 2 * HOUR, [{ channels: ["voice"], ...f }], people);
  // Its window is after the conversation: no words read.
  await read({ after: at(60), text_matches: "boat" });
  expect(reads).toEqual([]);
  // A person and no words: none read either.
  await read({ person: "Test Ana" });
  expect(reads).toEqual([]);
  const [e] = await read({ text_matches: "boat" });
  await read({ text_matches: "boat" });
  expect(reads).toEqual(["j1"]);
  const filter = { channels: ["voice"] };
  expect(
    matcherOf(
      { ...filter, text_matches: "boat" },
      people
    )?.(e?.matchable ?? { channel: "voice" })
  ).toBe(true);
  expect(
    matcherOf(
      { ...filter, text_matches: "lunch" },
      people
    )?.(e?.matchable ?? { channel: "voice" })
  ).toBe(false);
  expect(
    matcherOf(
      { ...filter, person: "Test Ana" },
      people
    )?.(e?.matchable ?? { channel: "voice" })
  ).toBe(true);
});

test("a line he deletes while its words are being read is not matched on them", async () => {
  setSystemTime(START + 2 * HOUR);
  const { channel, reads, said } = lifelog();
  said("c1", "j1", 0, 10);
  // His deletion lands once the fetch began: only what is hidden after the read counts.
  const gone = { ...NO_DELETIONS, refs: new Set(["j1:0"]) };
  const people = await readPeople();
  const filter = { channels: ["voice"], text_matches: "boat" };
  const [e] = await channel.read(START + 2 * HOUR, [filter], people, () =>
    reads.length ? gone : NO_DELETIONS
  );
  expect(
    matcherOf(filter, people)?.(e?.matchable ?? { channel: "voice" })
  ).toBe(false);
});

test("a bare filter on voice is refused as too wide; a person, words or a window narrow it; a window must run forward", () => {
  const channels = [voiceChannelOf()];
  const lists = { known: ["voice"], on: ["voice"] };
  const refusal = (f: Record<string, unknown>) =>
    filterRefusalOf({ channels: ["voice"], ...f }, lists, channels);
  expect(refusal({})).toContain("too wide");
  expect(refusal({ person: "Test Ana" })).toBeNull();
  expect(refusal({ text_matches: "boat" })).toBeNull();
  expect(refusal({ before: at(60) })).toBeNull();
  expect(refusal({ chat: "Test Ana", person: "x" })).toContain("`chat`");
  expect(refusal({ after: at(60), before: at(0) })).toContain(
    "`after` must come before `before`"
  );
});

test("conversation.recorded on the connector: a closed conversation with the words named comes once, and again each time its end moves", async () => {
  setSystemTime(START);
  const before = settings();
  setSettings({ ...before, sources: [...before.sources, "voice"] });
  try {
    const { channel, said } = lifelog();
    const poll = async (cursor: string | null) =>
      await pollChannelEvents(
        {
          arguments: { text_matches: "boat" },
          cursor,
          name: "conversation.recorded",
        },
        () => NO_DELETIONS,
        [channel]
      );
    await expect(
      pollChannelEvents(
        {
          arguments: {},
          cursor: null,
          name: "conversation.recorded",
        },
        () => NO_DELETIONS,
        [channel]
      )
    ).rejects.toThrow("too wide");
    const first = await poll(null);
    setSystemTime(START + HOUR);
    said("c1", "j1", 10, 20);
    const second = await poll(first.cursor);
    expect(second.events).toMatchObject([{ data: { turn: `j1:0@${at(10)}` } }]);
    expect(JSON.stringify(second.events)).not.toContain("boat");
    const third = await poll(second.cursor);
    expect(third.events).toEqual([]);
    // More of it came, so it is open again: nothing until it closes, then the same one, longer.
    said("c1", "j1", 10, 30, false);
    const open = await poll(third.cursor);
    expect(open.events).toEqual([]);
    said("c1", "j1", 10, 30);
    const grown = await poll(open.cursor);
    expect(grown.events).toMatchObject([
      { data: { turn: `j1:0@${at(10)}`, until: at(30) } },
    ]);
    // Its end moves without it opening again.
    said("c1", "j1", 10, 40);
    const longer = await poll(grown.cursor);
    expect(longer.events).toMatchObject([{ data: { until: at(40) } }]);
    expect((await poll(longer.cursor)).events).toEqual([]);
    // Heard before ids held the end: its bare turn is remembered.
    const old = encode({ seen: { [`j1:0@${at(10)}`]: at(20) }, since: START });
    expect((await poll(old)).events).toEqual([]);
  } finally {
    setSettings(before);
  }
});

test("deleted voice conversations emit no event; partial deletions report only surviving turns, people and span while keeping original endAt in eventId", async () => {
  setSystemTime(START + 2 * HOUR);
  const { channel, said } = lifelog();
  said("c1", "j1", 0, 10);
  const people = await readPeople();

  // Whole conversation deleted by its conversation-day unit id: emits no event.
  const wholeDeleted = {
    ...NO_DELETIONS,
    refs: new Set([voiceUnitId("c1", localDate(at(0)))]),
  };
  expect(
    await channel.read(
      START + 2 * HOUR,
      [{ channels: ["voice"], person: "Test Ana" }],
      people,
      () => wholeDeleted
    )
  ).toEqual([]);

  // Turn 1 (Test Ana) deleted, turn 0 (owner) survives: reports surviving turn/span, drops Test Ana, keeps original c.endAt in eventId.
  const turn1Deleted = { ...NO_DELETIONS, refs: new Set(["j1:1"]) };
  const [partial] = await channel.read(
    START + 2 * HOUR,
    [{ channels: ["voice"], text_matches: "boat" }],
    people,
    () => turn1Deleted
  );
  expect(partial).toMatchObject({
    at: at(0),
    eventId: `j1:0@${at(0)}..${at(10)}`,
    payload: {
      at: at(0),
      id: "c1",
      people: [],
      turn: `j1:0@${at(0)}`,
      until: at(0),
    },
    ref: `j1:0@${at(0)}`,
  });
});

test("cached text_matches words never leak after a unit_ deletion hides a turn", async () => {
  const day2Start = START + 24 * HOUR;
  setSystemTime(day2Start + 2 * HOUR);
  const watch = mkdtempSync(join(tmpdir(), "life-voice-cache-"));
  const store = openStore(watch);
  const reads: string[] = [];
  const readWords: typeof transcripts = (turns) => {
    reads.push(...new Set(turns.map((t) => t.jobId)));
    return Promise.resolve(
      new Map([
        [
          "j1",
          [
            { speakerId: null, text: "secret boat" },
            { speakerId: null, text: "surviving word" },
          ],
        ],
      ])
    );
  };
  const channel = voiceChannelOf(watch, readWords);
  apply(
    store,
    Page.parse(
      pageFixture({
        conversations: [
          conversation("c-span", {
            closed: true,
            endAt: iso(day2Start + 5 * MIN),
            startAt: at(0),
          }),
        ],
        turns: [
          { ...turnFixture(0, at(0), null, null, "c-span", true), jobId: "j1" },
          {
            ...turnFixture(1, iso(day2Start + MIN), null, "Test Ana", "c-span"),
            jobId: "j1",
          },
        ],
      })
    )
  );
  const people = await readPeople();
  const filter = { channels: ["voice"], text_matches: "secret boat" };
  // First read caches both turns' words.
  const [before] = await channel.read(
    day2Start + 2 * HOUR,
    [filter],
    people,
    () => NO_DELETIONS
  );
  expect(reads).toEqual(["j1"]);
  expect(
    matcherOf(filter, people)?.(before?.matchable ?? { channel: "voice" })
  ).toBe(true);

  // Day-1 unit is deleted after caching: turn 0 is hidden, turn 1 survives, cache is reused without leaking turn 0's words.
  const day1UnitDeleted = {
    ...NO_DELETIONS,
    refs: new Set([voiceUnitId("c-span", localDate(at(0)))]),
  };
  const [after] = await channel.read(
    day2Start + 2 * HOUR,
    [filter],
    people,
    () => day1UnitDeleted
  );
  expect(reads).toEqual(["j1"]);
  expect(after?.ref).toBe(`j1:1@${iso(day2Start + MIN)}`);
  expect(after?.eventId).toBe(
    `j1:1@${iso(day2Start + MIN)}..${iso(day2Start + 5 * MIN)}`
  );
  expect(
    matcherOf(filter, people)?.(after?.matchable ?? { channel: "voice" })
  ).toBe(false);
  expect(after?.matchable.text).toBe("surviving word");
});
