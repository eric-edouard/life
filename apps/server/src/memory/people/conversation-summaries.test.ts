import { afterAll, beforeAll, describe, expect, it, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { daysBefore, HOUR, MIN } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { OWNER_DATA_DIR } from "../../core/paths";
import { setSettings, settings } from "../../core/settings";
import { stamp } from "../../models/llm";
import { Correction } from "../../records/correction";
import { Unit } from "../../records/unit";
import { unit } from "../../test-data/record-fixtures";
import {
  conversation,
  pageFixture,
  turnFixture,
  voiceServer,
} from "../../test-data/store-fixtures";
import { voiceDbOf } from "../../test-data/voice-store-test-db";
import { apply } from "../../voice-server/voice-server-feed";
import { openStore, storeFiles } from "../../voice-server/voice-store";
import { turnRef } from "../../voice-server/voice-turns";
import { cutOf, shownKeyOf } from "../corrections/deletions";
import { preserveComputerCallTwinDeletions } from "../delete-from-memory";
import { withMemoryStoreRead } from "../index/memory-store";
import { CORRECTIONS, UNITS } from "../store/memory-paths";
import { dayStart, time } from "../time/zone-store";
import { voiceUnitId } from "../units/unit-ids";
import { turnRefOf } from "../units/voice-units";
import {
  conversationSummaryPart,
  currentSummaries,
  maxWordsOf,
  readConversationSummaryWork,
  readSummaryValidationStamp,
  summaryLine,
} from "./conversation-summaries";
import { conversationSummaries } from "./conversation-summaries-writer";
import { READS, readReplies } from "./read-replies";
import { storeReply } from "./store-reply";

// Made-up conversations: turns of 1,000 characters, him then another voice, a minute apart. A conversation is `job-<n>`.
const NOW = new Date("2026-10-20T10:00:00.000Z");
const SEEN = "2026-10-19T10:00:00.000Z";
const people = {
  nameOf: (s: string) => s.replace("person:", ""),
  resolve: (name: string) => `person:${name}`,
  truth: { people: [] },
};

let dir = "";
let n = 0;
let server: ReturnType<typeof voiceServer> | undefined;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "summaries-"));
});
afterAll(async () => {
  server?.close();
  await rm(dir, { force: true, recursive: true });
});

const voiceOf = (t: number, screen?: number) => {
  if (t === screen) {
    return "speaker_9";
  }
  return t % 2 ? "speaker_1" : "speaker_0";
};

interface Scene {
  open: () => ReturnType<typeof openStore>;
  where: string;
}
/** A fresh store and trial folder holding `talks`: for each conversation, how many turns, on which day, and who the other voice is. */
const sceneOf = (
  talks: {
    day: number;
    exact?: Record<number, string>;
    name?: string;
    /** A screen voice's turn, with a long silence after it. */
    screen?: number;
    turns: number;
  }[],
  texts: (job: string, turn: number) => string = (job, t) =>
    `${job} remark number ${t} here`
): Scene => {
  n += 1;
  const store = join(dir, `store-${n}`);
  const where = join(dir, `trial-${n}`);
  const jobs = new Map<string, string[]>();
  const withScreen = talks.findIndex((t) => t.screen !== undefined);
  const screen = talks[withScreen]?.screen;
  const screenJob = `job-${n}-${withScreen}`;
  const turns = talks.flatMap((talk, c) =>
    Array.from({ length: talk.turns }, (_, t) => {
      const job = `job-${n}-${c}`;
      const list = jobs.get(job) ?? [];
      list.push(talk.exact?.[t] ?? `${texts(job, t)} ${"w".repeat(1000)}`);
      jobs.set(job, list);
      const at = new Date(
        Date.parse("2026-10-10T10:00:00.000Z") +
          talk.day * 86_400_000 +
          (t + (talk.screen !== undefined && t > talk.screen ? 3 : 0)) * MIN
      ).toISOString();
      return {
        ...turnFixture(
          t,
          at,
          t % 2 && typeof talk.name === "string" && talk.name !== ""
            ? "p1"
            : null,
          t % 2 ? (talk.name ?? null) : null,
          "c1",
          t % 2 === 0
        ),
        jobId: job,
      };
    })
  );
  server?.close();
  server = voiceServer({
    "/conversations/c1": () => ({
      latestRun: {
        result: {
          speakerIdentities: [
            {
              jobId: screenJob,
              kind: "media",
              speakerLabel: "speaker_9",
              withOwner: false,
            },
          ],
        },
      },
    }),
    ...Object.fromEntries(
      [...jobs].map(([job, list]) => [
        `/transcription-jobs/${job}/transcript`,
        () => ({
          turns: list.map((text, t) => ({
            speakerId: voiceOf(t, screen),
            text,
          })),
        }),
      ])
    ),
  });
  const open = () => openStore(store);
  const s = open();
  // These are new arrivals to a caught-up feed, not a historical replay.
  voiceDbOf(s).run("update feed_state set refolding = 0 where id = 1");
  apply(s, pageFixture({ conversations: [conversation("c1")], turns }), SEEN);
  s.close();
  return { open, where };
};

let asked: Record<string, unknown>[] = [];
const stepOf = (
  reply: (input: Record<string, unknown>) => unknown
): NonNullable<Parameters<typeof conversationSummaries>[3]> => ({
  ask: (o) => {
    const input =
      typeof o.input === "object" && o.input !== null
        ? Object.fromEntries(Object.entries(o.input))
        : {};
    asked.push(input);
    return Promise.resolve(reply(input));
  },
  attempt: (work) => work().catch(() => undefined),
  dir: join(dir, "run"),
  end: (counts) => ({
    calls: 0,
    failed: 0,
    model: "test",
    ms: 0,
    run: "r1",
    ...counts,
  }),
  keeps: () => false,
  llm: { engine: "codex", model: "test" },
  madeBy: (prompt: string) =>
    stamp({ engine: "codex", model: "test" }, prompt, "r1"),
  run: "r1",
});
const SAID = {
  doubts: ["V1 may be the plumber"],
  quotes: [{ line: 3, quote: "remark number 3 here" }],
  subjects: [{ label: "The quote", line: 1 }],
  summary: "They agreed the quote.",
};
const run = async (
  s: Scene,
  reply: (i: Record<string, unknown>) => unknown,
  cap?: number
) => {
  asked = [];
  const found = await readConversationSummaryWork(
    NOW,
    people,
    {},
    s.where,
    s.open
  );
  const done = await conversationSummaries(
    found,
    cap,
    s.where,
    stepOf(reply),
    s.open
  );
  return { done, found };
};

test("the size asked for grows with the part: 300, 400 and 2000 words at 15k, 30k and 150k characters", () => {
  expect([15_000, 30_000, 150_000].map(maxWordsOf)).toEqual([300, 400, 2000]);
});

test("a long conversation is asked once, stored as given and shown; asking again asks nothing", async () => {
  const s = sceneOf([{ day: 0, name: "Dana", turns: 20 }]);
  const first = await run(s, () => SAID);
  expect(first.found.counts).toEqual({ conversations: 1, parts: 1 });
  expect(asked).toHaveLength(1);
  expect(asked[0]?.words).toBe(300);
  expect(asked[0]?.people).toEqual(["Dana"]);
  expect(readReplies(s.where).flat()).toHaveLength(1);
  const [held] = await currentSummaries(s.open, s.where);
  if (!held) {
    throw new Error("expected summary");
  }
  expect(held.speakers.map((v) => v.name)).toEqual(["Dana"]);
  expect(summaryLine(held)).toBe(
    `- 2026-10-10 ${time(held.at)} The quote: They agreed the quote. (\`fetch person:me/conversation/${held.ref}\`)`
  );
  const again = await run(s, () => SAID);
  expect(again.found.counts.parts).toBe(0);
  expect(asked).toHaveLength(0);
});

test("a short conversation is found (the voice naming reads it) but never summarised or counted", async () => {
  const s = sceneOf([{ day: 0, name: "Dana", turns: 10 }]);
  const { done, found } = await run(s, () => SAID);
  expect(found.parts).toHaveLength(1);
  expect(found.counts).toEqual({ conversations: 0, parts: 0 });
  expect(done.calls).toBe(0);
});

test("a part waits for the one before it and is given its summary; a failed call stores nothing and is not asked again that night", async () => {
  const s = sceneOf([{ day: 0, turns: 160 }]);
  const found = await readConversationSummaryWork(
    NOW,
    people,
    {},
    s.where,
    s.open
  );
  expect(found.parts[0]).toHaveLength(2);
  const { done } = await run(s, (i) => ({
    ...SAID,
    summary:
      typeof i.previous === "string" && i.previous !== ""
        ? "Second."
        : "First.",
  }));
  expect(done).toMatchObject({ calls: 2, stored: 2 });
  expect(asked.map((a) => a.previous)).toEqual([undefined, "First."]);
  const failing = sceneOf([{ day: 0, turns: 20 }]);
  const lost = await run(failing, () => {
    throw new Error("no answer");
  });
  expect(lost.done).toMatchObject({ calls: 1, stored: 0 });
  expect(asked).toHaveLength(1);
  expect(readReplies(failing.where).flat()).toHaveLength(0);
});

test("a voice given another name makes the part pending again and hides the old summary", async () => {
  const s = sceneOf([{ day: 0, name: "Dana", turns: 20 }]);
  await run(s, () => SAID);
  expect(await currentSummaries(s.open, s.where)).toHaveLength(1);
  const store = s.open();
  const [first] = voiceDbOf(store)
    .query<{ job_id: string }, []>("select job_id from turns limit 1")
    .all();
  voiceDbOf(store).run(
    "update turns set person_id = 'p2' where job_id = ? and turn_index = 1",
    [first?.job_id ?? ""]
  );
  store.close();
  expect(await currentSummaries(s.open, s.where)).toEqual([]);
  const found = await readConversationSummaryWork(
    NOW,
    people,
    {},
    s.where,
    s.open
  );
  expect(found.counts.parts).toBe(1);
  await Bun.sleep(5);
  await run(s, () => ({ ...SAID, summary: "Redone." }));
  expect(
    (await currentSummaries(s.open, s.where)).map((h) => h.summary)
  ).toEqual(["Redone."]);
});

/** Gives the voice of turn 1 to `person` (p1 is Dana). */
const giveVoiceTo = (s: Scene, person: string) => {
  const store = s.open();
  voiceDbOf(store).run("update turns set person_id = ? where turn_index = 1", [
    person,
  ]);
  store.close();
};
const shown = async (s: Scene) =>
  (await currentSummaries(s.open, s.where)).map((h) => h.summary);
const pending = async (s: Scene) =>
  (await readConversationSummaryWork(NOW, people, {}, s.where, s.open)).counts
    .parts;

test("a voice renamed and renamed back shows its first summary again with no new call", async () => {
  const s = sceneOf([{ day: 0, name: "Dana", turns: 20 }]);
  await run(s, () => ({ ...SAID, summary: "First." }));
  giveVoiceTo(s, "p2");
  expect([await shown(s), await pending(s)]).toEqual([[], 1]);
  giveVoiceTo(s, "p1");
  expect([await shown(s), await pending(s)]).toEqual([["First."], 0]);
  await run(s, () => SAID);
  expect(asked).toHaveLength(0);
});

test("renamed, summarised again, then renamed back: the first line shows and the second is ignored", async () => {
  const s = sceneOf([{ day: 0, name: "Dana", turns: 20 }]);
  await run(s, () => ({ ...SAID, summary: "First." }));
  giveVoiceTo(s, "p2");
  await Bun.sleep(5);
  await run(s, () => ({ ...SAID, summary: "Second." }));
  expect(await shown(s)).toEqual(["Second."]);
  giveVoiceTo(s, "p1");
  expect([await shown(s), await pending(s)]).toEqual([["First."], 0]);
});

test("a part's next is the following part of the same conversation, never another conversation", async () => {
  const two = sceneOf([
    { day: 0, turns: 20 },
    { day: 1, turns: 20 },
  ]);
  await run(two, () => SAID);
  const held = await currentSummaries(two.open, two.where);
  expect(held).toHaveLength(2);
  expect(held.map((h) => h.next)).toEqual([undefined, undefined]);
  const long = sceneOf([{ day: 0, turns: 160 }]);
  await run(long, () => SAID);
  const [first, second] = await currentSummaries(long.open, long.where);
  expect(first?.next).toBe(second?.ref);
  expect(second?.next).toBeUndefined();
  // A turn left out of the lines (a screen voice) at the cut hides nothing.
  const cut = sceneOf([{ day: 0, screen: 81, turns: 160 }]);
  await run(cut, () => SAID);
  const [one, other] = await currentSummaries(cut.open, cut.where);
  expect(other).toBeDefined();
  expect(one?.keys).toHaveLength(81);
  expect(one?.next).toBe(other?.ref);
});

test("the cap bounds a night's calls, newest conversation first", async () => {
  const s = sceneOf([
    { day: 0, turns: 20 },
    { day: 1, turns: 20 },
    { day: 2, turns: 20 },
  ]);
  const { done } = await run(s, () => SAID, 2);
  expect(done).toMatchObject({ calls: 2, stored: 2 });
  const days = (await currentSummaries(s.open, s.where)).map((h) =>
    h.at.slice(0, 10)
  );
  expect(days).toEqual(["2026-10-11", "2026-10-12"]);
});

test("a conversation lifelog brought in over a week ago is not examined, unless `from` goes back to it", async () => {
  const s = sceneOf([{ day: 0, turns: 20 }]);
  const late = new Date("2026-11-30T10:00:00.000Z");
  const quiet = await readConversationSummaryWork(
    late,
    people,
    {},
    s.where,
    s.open
  );
  expect(quiet.parts).toEqual([]);
  const from = await readConversationSummaryWork(
    late,
    people,
    { from: "2026-10-01" },
    s.where,
    s.open
  );
  expect(from.parts).toHaveLength(1);
});

test("summary input and quote reread agree on benign speech and split secrets", async () => {
  const quote = "Can you pin the map for me?";
  const s = sceneOf([
    {
      day: 0,
      name: "Dana",
      turns: 20,
      exact: { 3: quote, 4: "Password:", 5: "The bus uses a token." },
    },
  ]);
  await run(s, () => ({
    ...SAID,
    quotes: [
      { line: 3, quote },
      { line: 5, quote: "The bus uses a token." },
    ],
  }));
  const input = JSON.stringify(asked);
  expect(input).toContain(quote);
  expect(input).not.toContain("The bus uses a token.");
  const [held] = await currentSummaries(s.open, s.where);
  const lines = await conversationSummaryPart(held?.ref ?? "", s.open, s.where);
  const text = (lines ?? []).join("\n");
  expect(text).toContain(quote);
  expect(text).not.toContain("The bus uses a token.");
});

test("the read part shows the subjects whose line exists and the quotes found on their line, and drops the others", async () => {
  const s = sceneOf([{ day: 0, name: "Dana", turns: 20 }]);
  await run(s, () => ({
    ...SAID,
    quotes: [
      { line: 3, quote: "remark number 3 here" },
      { line: 4, quote: "remark number 3 here" },
      { line: 3, quote: "never said" },
    ],
    subjects: [
      { label: "The quote", line: 1 },
      { label: "Past the end", line: 99 },
    ],
  }));
  const [held] = await currentSummaries(s.open, s.where);
  const lines = await conversationSummaryPart(held?.ref ?? "", s.open, s.where);
  const text = (lines ?? []).join("\n");
  expect(text).toContain("written from its 20 lines (recorded in person)");
  expect(text).toContain("- The quote (`fetch ");
  expect(text).not.toContain("Past the end");
  expect(text).toContain('- "remark number 3 here');
  expect(text).not.toContain("never said");
  expect(text.match(/- "remark number 3 here/g)).toHaveLength(1);
  expect(text).toContain("- V1 may be the plumber");
  expect(
    await conversationSummaryPart(
      "job-x:0@2026-10-10T10:00:00.000Z",
      s.open,
      s.where
    )
  ).toBeNull();
});

test("deleting or cutting a spoken turn immediately hides its summary and downstream parts until rebuilt after the deletion", async () => {
  // Two-part spoken conversation (160 turns) plus a separate unaffected conversation on day 1.
  const s = sceneOf([
    { day: 0, name: "Dana", turns: 160 },
    { day: 1, name: "Bram", turns: 20 },
  ]);
  try {
    await run(s, () => SAID);
    const before = await currentSummaries(s.open, s.where);
    expect(before).toHaveLength(3);
    const [part1, part2, otherTalk] = before;
    if (!(part1 && part2 && otherTalk)) {
      throw new Error("expected 3 summaries");
    }
    expect(part1.next).toBe(part2.ref);
    expect(otherTalk.ref).not.toBe(part1.ref);

    // Cut a turn inside part 1 with a timestamp newer than the stored summaries: BOTH part 1 and part 2 hide,
    // while the unrelated conversation stays visible.
    const cutAt = new Date(Date.now() + 60_000).toISOString();
    appendJsonl(CORRECTIONS, Correction, [
      {
        at: cutAt,
        cuts: [cutOf(part1.ref, "remark number 0", 0, 6)],
        kind: "deleted",
        oldHashes: [],
        refs: [],
        said: "0123456789abcdef",
        schemaVersion: 1,
        shown: [],
        withSources: false,
      },
    ]);
    const afterCut = await currentSummaries(s.open, s.where);
    expect(afterCut.map((h) => h.ref)).toEqual([otherTalk.ref]);

    // Deleting a turn whole in the other conversation hides it immediately too.
    appendJsonl(CORRECTIONS, Correction, [
      {
        at: cutAt,
        cuts: [],
        kind: "deleted",
        oldHashes: [],
        refs: [otherTalk.ref],
        said: "0123456789abcdef",
        schemaVersion: 1,
        shown: [],
        withSources: false,
      },
    ]);
    expect(await currentSummaries(s.open, s.where)).toEqual([]);
  } finally {
    rmSync(CORRECTIONS, { force: true });
  }
});

test("a summary read from the other recording's copy of a deleted turn hides, and one made after the deletion shows", async () => {
  const s = sceneOf([{ day: 0, turns: 20 }]);
  try {
    await run(s, () => SAID);
    expect(await currentSummaries(s.open, s.where)).toHaveLength(1);

    // The current scene holds the Pendant recording. Before refolding, the v4
    // projection also held a deleted computer copy of its fourth minute.
    const stateDir = await mkdtemp(join(dir, "before-refold-"));
    const watch = join(stateDir, "watch");
    const store = openStore(watch);
    try {
      const db = voiceDbOf(store);
      db.run(`pragma user_version = 4;
        update feed_state set refolding = 0 where id = 1;
        insert into transcription_jobs (id,source_id) values ('desktop','computer:desk'), ('job-${n}-0','pendant-1');
        insert into turns (job_id,turn_index,conversation_id,start_at,end_at) values
          ('desktop',0,'desk','2026-10-10T10:04:00.500Z','2026-10-10T10:04:00.900Z'),
          ('job-${n}-0',4,'c1','2026-10-10T10:04:00.000Z','2026-10-10T10:04:02.000Z');`);
    } finally {
      store.close();
    }
    await writeFile(storeFiles(watch).cursor, JSON.stringify({ cursor: "75" }));
    const deletedAt = Date.now() - 1000;
    appendJsonl(CORRECTIONS, Correction, [
      {
        at: new Date(deletedAt).toISOString(),
        cuts: [],
        kind: "deleted",
        oldHashes: [],
        refs: ["desktop:0"],
        said: "0123456789abcdef",
        schemaVersion: 1,
        shown: [],
        withSources: false,
      },
    ]);
    expect(
      await preserveComputerCallTwinDeletions({
        archiveState: { hasComputerCalls: true, maxSeq: 75 },
        commit: false,
        dataDir: OWNER_DATA_DIR,
        now: () => deletedAt,
        stateDir,
      })
    ).toBe(1);
    expect(await currentSummaries(s.open, s.where)).toEqual([]);
    await run(s, () => SAID);
    expect(await currentSummaries(s.open, s.where)).toHaveLength(1);
  } finally {
    rmSync(CORRECTIONS, { force: true });
  }
});

test("voice-refold-summaries-readable / voice-refold-summary-work-rejected: partial turns pause judgment but keep stored text", async () => {
  const s = sceneOf([{ day: 0, turns: 20 }]);
  await run(s, () => SAID);
  expect(await currentSummaries(s.open, s.where)).toHaveLength(1);
  let opens = 0;
  const open = () => {
    opens += 1;
    return s.open();
  };
  await readConversationSummaryWork(NOW, people, {}, s.where, open);
  expect(opens).toBe(1); // Work and held-summary validation share one complete snapshot.
  const store = s.open();
  voiceDbOf(store).run("update feed_state set refolding = 1");
  voiceDbOf(store).run("delete from turns where turn_index >= 10");
  store.close();
  await expect(
    readConversationSummaryWork(NOW, people, {}, s.where, s.open)
  ).rejects.toThrow("Life is rebuilding its recordings");
  expect(
    (await currentSummaries(s.open, s.where)).map((h) => h.summary)
  ).toEqual([SAID.summary]);
});

beforeAll(() => setSettings({ sources: [...settings().sources, "voice"] }));

test("voice-off-summary-no-store: stored summaries stay readable without opening the voice store", async () => {
  const s = sceneOf([{ day: 0, turns: 20 }]);
  await run(s, () => SAID);
  const before = settings().sources;
  const { file } = storeFiles();
  const existed = existsSync(file);
  expect(existed).toBe(false);
  setSettings({ sources: [] });
  let opens = 0;
  const forbidden = () => {
    opens += 1;
    throw new Error("voice is off");
  };
  try {
    expect(
      (await currentSummaries(forbidden, s.where)).map((h) => h.summary)
    ).toEqual([SAID.summary]);
    expect(
      (await currentSummaries(undefined, s.where)).map((h) => h.summary)
    ).toEqual([SAID.summary]);
    expect(
      (await readConversationSummaryWork(NOW, people, {}, s.where, forbidden))
        .parts
    ).toEqual([]);
    expect(opens).toBe(0);
    expect(existsSync(file)).toBe(existed);
  } finally {
    setSettings({ sources: before });
  }
});

const STAMP_TURNS = 20;
const STAMP_TEXT_LEN = 1000;
const STAMP_BASE_MS = Date.parse("2026-10-10T10:00:00.000Z");

const seedStampStore = (open: () => ReturnType<typeof openStore>): void => {
  const store = open();
  voiceDbOf(store).run("update feed_state set refolding = 0 where id = 1");
  apply(
    store,
    pageFixture({
      conversations: [conversation("c1")],
      turns: Array.from({ length: STAMP_TURNS }, (_, t) => ({
        ...turnFixture(
          t,
          new Date(STAMP_BASE_MS + t * MIN).toISOString(),
          "p1",
          "Dana",
          "c1",
          t % 2 === 0
        ),
        jobId: "job-stamp-1",
      })),
    }),
    SEEN
  );
  store.close();
  server?.close();
  server = voiceServer({
    "/conversations/c1": () => ({
      latestRun: { result: { speakerIdentities: [] } },
    }),
    "/transcription-jobs/job-stamp-1/transcript": () => ({
      turns: Array.from({ length: STAMP_TURNS }, (_, t) => ({
        speakerId: t % 2 === 1 ? "speaker_1" : "speaker_0",
        text: `turn ${t} ${"w".repeat(STAMP_TEXT_LEN)}`,
      })),
    }),
  });
};

const applyStampPage = (
  open: () => ReturnType<typeof openStore>,
  page: ReturnType<typeof pageFixture>
): void => {
  const store = open();
  apply(store, page, SEEN);
  store.close();
};

const stampFollowupPages = (): [
  ReturnType<typeof pageFixture>,
  ReturnType<typeof pageFixture>,
] => [
  pageFixture({
    conversations: [conversation("c2")],
    cursor: "2",
    turns: [
      {
        ...turnFixture(0, "2026-10-11T10:00:00.000Z", "p1", "Dana", "c2", true),
        jobId: "job-stamp-2",
      },
    ],
  }),
  pageFixture({
    conversations: [conversation("c1")],
    cursor: "3",
    turns: [
      {
        ...turnFixture(
          1,
          new Date(STAMP_BASE_MS + MIN).toISOString(),
          "p2",
          "Bram",
          "c1",
          false
        ),
        jobId: "job-stamp-1",
      },
    ],
  }),
];

const collectStampTransitions = async (
  open: () => ReturnType<typeof openStore>,
  where: string
): Promise<[number, boolean, boolean, unknown[]]> => {
  const [newerPage, renamePage] = stampFollowupPages();
  seedStampStore(open);
  await run({ open, where }, () => SAID);
  const before = readSummaryValidationStamp(where);
  const initialCount = (await currentSummaries(undefined, where)).length;
  applyStampPage(open, newerPage);
  const afterNewer = readSummaryValidationStamp(where);
  applyStampPage(open, renamePage);
  return [
    initialCount,
    afterNewer === before,
    readSummaryValidationStamp(where) !== before,
    await currentSummaries(undefined, where),
  ];
};

describe("summary-validation-stamp-ignores-newer-turns", () => {
  it("keeps the summary stamp steady on newer turns and invalidates on edits at or before a summary", async () => {
    const { file, cursor } = storeFiles();
    const where = join(dir, "stamp-trial");
    try {
      expect(
        await collectStampTransitions(() => openStore(), where)
      ).toStrictEqual([1, true, true, []]);
    } finally {
      await Promise.all(
        [file, `${file}-wal`, `${file}-shm`, cursor, where].map((p) =>
          rm(p, { force: true, recursive: true })
        )
      );
    }
  });
});

test("summary-stamp-counts-only-new-lines: the stamp kept as a file grows is the one read from every line, on appended, replaced and non-UTC lines", async () => {
  const { file, cursor } = storeFiles();
  const where = join(dir, "stamp-running");
  const month = join(where, "2026-10.jsonl");
  const line = (at: string, read = "conversation_summary") =>
    `${JSON.stringify({
      at: SEEN,
      madeBy: {
        engine: "claude",
        model: "test",
        prompt: READS.conversation_summary.prompt,
        run: "r1",
      },
      messages: [`voice|job-stamp-1#0@${at} speaker_0`],
      promptDigest: "0123456789abcdef",
      read,
      reply: read === "voice_naming" ? { voices: [] } : { summary: "s" },
      schemaVersion: 1,
      starts: [0],
    })}\n`;
  const at = (t: number) => new Date(STAMP_BASE_MS + t * MIN).toISOString();
  const stamps: string[] = [];
  const checked = () => {
    const now = readSummaryValidationStamp(where);
    // Lists never counted before: every line read again.
    const whole = readReplies(where).map((lines) => [...lines]);
    expect(now).toBe(readSummaryValidationStamp(where, whole));
    stamps.push(now);
    return now;
  };
  try {
    seedStampStore(() => openStore());
    await mkdir(where, { recursive: true });
    expect(checked()).toStartWith("true/empty/");
    await writeFile(month, line(at(9), "voice_naming"));
    expect(checked()).toStartWith("true/empty/");
    await appendFile(month, line(at(2)));
    const first = checked();
    // An earlier summary moves nothing; a later one does, in this month's file or another's.
    await appendFile(month, line(at(1)));
    expect(checked()).toBe(first);
    await appendFile(month, line(at(4)));
    const later = checked();
    expect(later).not.toBe(first);
    await writeFile(join(where, "2026-11.jsonl"), line(at(6)));
    expect(checked()).not.toBe(later);
    await rm(join(where, "2026-11.jsonl"));
    expect(checked()).toBe(later);
    // Replaced by a shorter file: the lines it no longer has count no more.
    await writeFile(month, line(at(2)));
    expect(checked()).toBe(first);
    // An instant that is not UTC can't be compared as text: every turn counts.
    await appendFile(month, line("2026-10-05T17:00:00.000+07:00"));
    const every = checked();
    expect(stamps.slice(0, -1)).not.toContain(every);
    await appendFile(month, line(at(5)));
    expect(checked()).toBe(every);
  } finally {
    await Promise.all(
      [file, `${file}-wal`, `${file}-shm`, cursor, where].map((p) =>
        rm(p, { force: true, recursive: true })
      )
    );
  }
});

test("one summary per backfill turn resumes from the stored part", async () => {
  const s = sceneOf([{ day: 0, turns: 160 }]);
  expect((await run(s, () => SAID, 1)).done).toMatchObject({
    calls: 1,
    stored: 1,
  });
  expect((await run(s, () => SAID, 1)).done).toMatchObject({
    calls: 1,
    stored: 1,
  });
  expect(asked[0]?.previous).toBe(SAID.summary);
  expect((await run(s, () => SAID, 1)).done.calls).toBe(0);
});

// Regression case summary-keeps-words-cut-mid-call: a summary was stamped when the model answered, so words he cut while
// the call ran were in a line newer than the cut, and showed.
test("summary-keeps-words-cut-mid-call: words he cuts while the call runs are never shown", async () => {
  const s = sceneOf([{ day: 0, turns: 20 }]);
  const { parts } = await readConversationSummaryWork(
    NOW,
    people,
    {},
    s.where,
    s.open
  );
  const ref = turnRefOf(parts[0]?.[0]?.keys[0] ?? "");
  try {
    const { done } = await run(s, (input) => {
      expect(JSON.stringify(input)).toContain("remark number 0");
      appendJsonl(CORRECTIONS, Correction, [
        {
          at: new Date().toISOString(),
          cuts: [cutOf(ref, "remark number 0", 0, 6)],
          kind: "deleted",
          oldHashes: [],
          refs: [],
          said: "0123456789abcdef",
          schemaVersion: 1,
          shown: [],
          withSources: false,
        },
      ]);
      return SAID;
    });
    // Not asked again tonight: the same words would go out again.
    expect(done.calls).toBe(1);
    expect(await currentSummaries(s.open, s.where)).toEqual([]);
  } finally {
    rmSync(CORRECTIONS, { force: true });
  }
});

// Deleted words while the voice store can't be asked (voice off, or rebuilding): a stored line names its turns, never their conversation.
const MADE = "2026-10-20T03:00:00.000Z";
const DELETED = "2026-10-21T12:00:00.000Z";
const REMADE = "2026-10-22T03:00:00.000Z";
const turnAt = (job: string, at: string) => turnRef(job, 0, at);
/** A trial folder of stored summaries, each of one-turn recordings at `turns`. */
const storedSummaries = (
  lines: { at?: string; summary: string; turns: [job: string, at: string][] }[]
) => {
  n += 1;
  const where = join(dir, `stored-${n}`);
  for (const { at = MADE, summary, turns } of lines) {
    const firstAt = turns[0]?.[1] ?? "";
    storeReply(
      {
        at,
        madeBy: {
          engine: "claude",
          model: "m",
          prompt: READS.conversation_summary.prompt,
          run: "r",
        },
        messages: turns.map(([job, t]) => `${turnAt(job, t)} person:me`),
        promptDigest: "0123456789abcdef",
        read: "conversation_summary",
        reply: { ...SAID, summary },
        schemaVersion: 1,
        starts: [0],
      },
      firstAt,
      where
    );
  }
  return where;
};
type Deleted = Extract<Correction, { kind: "deleted" }>;
const deletedLine = (o: Partial<Deleted>): Deleted => ({
  at: DELETED,
  cuts: [],
  kind: "deleted",
  oldHashes: [],
  refs: [],
  said: "0123456789abcdef",
  schemaVersion: 1,
  shown: [],
  withSources: false,
  ...o,
});
/** What a deletion on `day` records: that day's record and the three after it, shown its words. */
const daysShown = (day: string) =>
  [0, 1, 2, 3].map((k) => shownKeyOf.dayRecord(daysBefore(day, -k)));
const noon = (day: string) => dayStart(day).getTime() + 12 * HOUR;
const on = (day: string, minutes = 0) =>
  new Date(noon(day) + minutes * MIN).toISOString();
const DAY = "2026-10-10";
const NEXT = "2026-10-11";
const FAR = "2026-10-15";
const FAR_TALK = {
  summary: "Far.",
  turns: [["far", on(FAR)]] as [string, string][],
};
const PART_1 = {
  summary: "Part 1.",
  turns: [["a", on(DAY)]] as [string, string][],
};
const PART_2 = {
  summary: "Part 2.",
  turns: [["b", on(DAY, 90)]] as [string, string][],
};
const UNIT = voiceUnitId("c1", DAY);

const UNASKED: {
  deleted: Partial<Deleted> | null;
  name: string;
  shows: string[];
  stored: Parameters<typeof storedSummaries>[0];
}[] = [
  {
    deleted: null,
    name: "no deletion hides nothing",
    shows: ["Part 1.", "Part 2.", "Far."],
    stored: [PART_1, PART_2, FAR_TALK],
  },
  {
    deleted: { refs: [UNIT], shown: daysShown(DAY) },
    name: "a conversation deleted whole hides its summaries, with no stored unit to place it",
    shows: ["Far."],
    stored: [PART_1, PART_2, FAR_TALK],
  },
  {
    deleted: { refs: [turnAt("a", on(DAY))], shown: daysShown(DAY) },
    name: "a turn of part 1 deleted hides part 2, written from part 1's summary",
    shows: ["Far."],
    stored: [PART_1, PART_2, FAR_TALK],
  },
  {
    deleted: {
      cuts: [cutOf(turnAt("a", on(DAY)), "Made-up words", 0, 4)],
      shown: daysShown(DAY),
    },
    name: "a cut in part 1 hides part 2",
    shows: ["Far."],
    stored: [PART_1, PART_2, FAR_TALK],
  },
  {
    deleted: { refs: [voiceUnitId("c1", NEXT)], shown: daysShown(NEXT) },
    name: "a part over midnight hides when its second day is the one deleted",
    shows: ["Far."],
    stored: [
      {
        summary: "Over midnight.",
        turns: [
          ["a", on(DAY, 719)],
          ["a2", on(NEXT, -719)],
        ],
      },
      FAR_TALK,
    ],
  },
  {
    deleted: { refs: [UNIT], shown: daysShown(DAY) },
    name: "a part 2 that starts after midnight, past a long silence, hides too",
    shows: ["Far."],
    stored: [
      PART_1,
      { summary: "Part 2.", turns: [["b", on(NEXT, -700)]] },
      FAR_TALK,
    ],
  },
  {
    deleted: { refs: [UNIT], shown: daysShown(DAY) },
    name: "a summary an earlier night made again from a deleted conversation hides",
    shows: ["Far."],
    stored: [PART_1, { ...PART_1, at: REMADE, summary: "Again." }, FAR_TALK],
  },
  {
    deleted: { refs: [turnAt("z", on(DAY))], shown: daysShown(DAY) },
    name: "part 1 made again after the deletion shows, and never shields the old part 2",
    shows: ["Part 1 again.", "Far."],
    stored: [
      PART_1,
      PART_2,
      { ...PART_1, at: REMADE, summary: "Part 1 again." },
      FAR_TALK,
    ],
  },
  ...(
    [
      ["unit", { refs: [UNIT] }],
      ["turn", { refs: ["a:0"] }],
      ["cut", { cuts: [cutOf(turnAt("a", on(DAY)), "Made-up words", 0, 4)] }],
    ] as [string, Partial<Deleted>][]
  ).map(([what, names]) => ({
    // Another derived read may be recorded: what is missing is the day.
    deleted: { ...names, shown: ["situation:person:me"] },
    name: `a deleted ${what} with no recorded day hides every summary made before it`,
    shows: ["Later."],
    stored: [
      PART_1,
      PART_2,
      FAR_TALK,
      { at: REMADE, summary: "Later.", turns: [["later", on("2026-10-21")]] },
    ] as Parameters<typeof storedSummaries>[0],
  })),
  {
    deleted: { refs: ["thread:12", "rem_0123456789ab", "ins_0123456789ab"] },
    name: "a thread entry, a reminder or an instruction deleted alone hides nothing",
    shows: ["Part 1.", "Part 2.", "Far."],
    stored: [PART_1, PART_2, FAR_TALK],
  },
];

for (const mode of ["off", "rebuilding"] as const) {
  test.each(UNASKED)(
    `deleted-summary-voice-${mode}: $name`,
    async ({ deleted, shows, stored }) => {
      const where = storedSummaries(stored);
      const s = sceneOf([{ day: 0, turns: 2 }]);
      const before = settings().sources;
      try {
        if (mode === "off") {
          setSettings({ sources: before.filter((x) => x !== "voice") });
        } else {
          const store = s.open();
          voiceDbOf(store).run("update feed_state set refolding = 1");
          store.close();
        }
        if (deleted) {
          appendJsonl(CORRECTIONS, Correction, [deletedLine(deleted)]);
        }
        expect(
          (await currentSummaries(s.open, where)).map((h) => h.summary)
        ).toEqual(shows);
      } finally {
        setSettings({ sources: before });
        rmSync(CORRECTIONS, { force: true });
      }
    }
  );
}

// Regression case: deleted-unit-never-reread (the night sent a deleted conversation's words to the model again, and that new summary showed with voice off).
test.each(["conversation-day", "chapter"])(
  "deleted-unit-never-reread: a %s deleted whole is never examined, asked or shown again",
  async (kind) => {
    const s = sceneOf([
      { day: 0, turns: 20 },
      { day: 1, turns: 20 },
    ]);
    await run(s, (i) => ({ ...SAID, summary: `Of ${String(i.day)}.` }));
    expect(await shown(s)).toEqual([`Of ${DAY}.`, `Of ${NEXT}.`]);
    const chapter = "unit_0000000000bd";
    const file = join(UNITS, `${DAY}.jsonl`);
    const before = settings().sources;
    try {
      if (kind === "chapter") {
        // The index exists, and is not written again once the chapter's row is stored.
        withMemoryStoreRead(() => undefined);
        appendJsonl(file, Unit, [
          unit({
            date: DAY,
            end: "2026-10-10T10:30:00.000Z",
            id: chapter,
            key: "c1",
            source: "voice",
            start: "2026-10-10T10:00:00.000Z",
            summary: "A chapter.",
          }),
        ]);
      }
      await Bun.sleep(5);
      appendJsonl(CORRECTIONS, Correction, [
        deletedLine({
          at: new Date().toISOString(),
          refs: [kind === "chapter" ? chapter : UNIT],
          shown: daysShown(DAY),
        }),
      ]);
      await Bun.sleep(5);
      const { found } = await run(s, (i) => ({
        ...SAID,
        summary: `Again of ${String(i.day)}.`,
      }));
      expect(found.parts.flat().map((p) => p.day)).toEqual([NEXT]);
      expect(asked).toEqual([]);
      expect(await shown(s)).toEqual([`Of ${NEXT}.`]);
      // With no store to ask, the next day's older summary waits too (the days a deletion recorded).
      const store = s.open();
      voiceDbOf(store).run("update feed_state set refolding = 1");
      store.close();
      expect(await shown(s)).toEqual([]);
      setSettings({ sources: before.filter((x) => x !== "voice") });
      expect(await shown(s)).toEqual([]);
    } finally {
      setSettings({ sources: before });
      rmSync(CORRECTIONS, { force: true });
      rmSync(file, { force: true });
    }
  }
);
