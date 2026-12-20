import { Database } from "bun:sqlite";
import { describe, expect, it, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { mkdtempDisposable, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  conversation,
  pageFixture,
  voiceStore as store,
  turnFixture,
  voiceServer,
} from "../../test-data/store-fixtures";
import { conversationsWith } from "./voice-server-conversations";
import { apply, ownerSpoke, Page, poll } from "./voice-server-feed";
import { visits } from "./voice-server-places";
import { searchVoice } from "./voice-server-search";
import { voiceNamesOf } from "./voice-server-speakers";
import { endedOnSilence, isConversationClosed } from "./voice-server-speech";
import { readPhoneZone, VoiceServerStatus } from "./voice-server-status";
import { newestTurn, openStore, storeFiles } from "./voice-store";
import {
  readConversations,
  speakers,
  turnPlace,
  turnsBetween,
  writeMarks,
} from "./voice-turns";

const since = new Date("2026-10-01T00:00:00Z");
const JEAN = "person-jean";
const ANNE = "person-anne";

test("a name given to one turn names that turn, not the whole voice", () => {
  const s = store();
  // Voice speaker_0 is unnamed; the owner named only turn 1. The server sends each turn with the name that wins for it.
  apply(
    s,
    pageFixture({
      conversations: [conversation("c1")],
      turns: [
        turnFixture(0, "2026-10-14T10:00:00.000Z", null, null),
        turnFixture(1, "2026-10-14T10:01:00.000Z", ANNE, "Anne-Sophie"),
        turnFixture(2, "2026-10-14T10:02:00.000Z", null, null),
        turnFixture(3, "2026-10-14T10:06:00.000Z", null, null),
      ],
    })
  );
  const [c] = readConversations(s, since);
  expect(c?.turns.map((t) => t.name)).toEqual([
    null,
    "Anne-Sophie",
    null,
    null,
  ]);
  expect(
    turnsBetween(
      s,
      "c1",
      "2026-10-14T10:00:00.000Z",
      "2026-10-14T10:05:00.000Z"
    ).map((t) => t.name)
  ).toEqual([null, "Anne-Sophie", null]);
});

test("a turn is his while the store credits him now: one voice server later names someone else, or no one, is not", () => {
  const s = store();
  const at = "2026-10-14T10:00:00.000Z";
  const ref = `job-1:0@${at}`;
  const sent = (owner: boolean, id: string | null) =>
    apply(
      s,
      pageFixture({
        conversations: [conversation("c1")],
        turns: [turnFixture(0, at, id, id, "c1", owner)],
      })
    );
  sent(true, JEAN);
  expect(ownerSpoke(s, ref)).toBe(true);
  sent(false, ANNE);
  expect(ownerSpoke(s, ref)).toBe(false);
  sent(false, null);
  expect(ownerSpoke(s, ref)).toBe(false);
  expect(ownerSpoke(s, "msg-1")).toBe(false);
});

test("a conversation holds its turns, in order, with the names the directory gives its people", () => {
  const s = store();
  apply(
    s,
    pageFixture({
      conversations: [conversation("c1")],
      turns: [
        turnFixture(1, "2026-10-14T10:04:00.000Z", ANNE, "Anne-Sophie"),
        turnFixture(0, "2026-10-14T10:00:00.000Z", JEAN, "Jean (Me)"),
      ],
    })
  );
  const [c] = readConversations(s, since, new Map([[JEAN, "Jean Dupont"]]));
  expect(c?.id).toBe("c1");
  expect(c?.turns.map((t) => [t.turnIndex, t.name])).toEqual([
    [0, "Jean Dupont"],
    [1, "Anne-Sophie"],
  ]);
});

test("a conversation with words is read whatever its state, with its state and voice server's closed; a silent one is not", () => {
  const s = store();
  apply(
    s,
    pageFixture({
      conversations: [
        conversation("c1", { closed: true }),
        conversation("c2", { state: "transcribing" }),
        conversation("c4"),
      ],
      turns: [
        turnFixture(0, "2026-10-14T10:00:00.000Z", null, null, "c1"),
        turnFixture(1, "2026-10-14T10:01:00.000Z", null, null, "c2"),
      ],
    })
  );
  expect(readConversations(s, since).map((c) => [c.id, c.closed])).toEqual([
    ["c1", true],
    // Still transcribing: read all the same, its units stay while late audio reopens it.
    ["c2", false],
  ]);
});

test("a retired conversation is not read, its successor is; removed rows go", () => {
  const s = store();
  apply(
    s,
    pageFixture({
      conversations: [
        conversation("c1"),
        conversation("c0", { retired: { successorId: "c1" } }),
        conversation("s1", { kind: "silent" }),
      ],
      turns: [
        turnFixture(0, "2026-10-14T10:00:00.000Z", null, null),
        turnFixture(1, "2026-10-14T10:06:00.000Z", null, null),
        turnFixture(2, "2026-10-14T10:07:00.000Z", null, null, "c0"),
      ],
    })
  );
  expect(readConversations(s, since).map((x) => x.id)).toEqual(["c1"]);
  apply(s, pageFixture({ removed: [{ kind: "turn", ref: "job-1:1" }] }));
  const [c] = readConversations(s, since);
  expect(c?.turns.map((t) => t.turnIndex)).toEqual([0]);
  apply(s, pageFixture({ removed: [{ kind: "conversation", ref: "c1" }] }));
  expect(readConversations(s, since)).toEqual([]);
});

test("applying a page twice changes nothing, and an empty store is no conversations", () => {
  const s = store();
  expect(readConversations(s, since)).toEqual([]);
  const p = pageFixture({
    conversations: [conversation("c1")],
    turns: [turnFixture(0, "2026-10-14T10:00:00.000Z", null, null)],
  });
  apply(s, p);
  const once = JSON.stringify(readConversations(s, since));
  expect(apply(s, p)).toEqual(new Date("2026-10-14T10:00:00.000Z"));
  expect(JSON.stringify(readConversations(s, since))).toBe(once);
  expect(apply(s, pageFixture())).toBeNull();
});

test("a page touches from the earliest start it writes or replaces: a conversation moved later touches its old start; a row never stored, nothing", () => {
  const s = store();
  const on = (at: string): ReturnType<typeof pageFixture> =>
    pageFixture({
      conversations: [conversation("c1", { startAt: at })],
      turns: [turnFixture(0, at, null, null)],
    });
  expect(apply(s, on("2026-10-14T10:00:00.000Z"))).toEqual(
    new Date("2026-10-14T10:00:00.000Z")
  );
  expect(apply(s, on("2026-10-16T10:00:00.000Z"))).toEqual(
    new Date("2026-10-14T10:00:00.000Z")
  );
  expect(
    apply(s, pageFixture({ removed: [{ kind: "turn", ref: "job-9:0" }] }))
  ).toBeNull();
  expect(
    apply(s, pageFixture({ removed: [{ kind: "conversation", ref: "c1" }] }))
  ).toEqual(new Date("2026-10-16T10:00:00.000Z"));
});

test("a turn's place in its conversation, and a person's conversations newest first", () => {
  const s = store();
  apply(
    s,
    pageFixture({
      conversations: [
        conversation("c1"),
        conversation("c2", { startAt: "2026-10-15T09:00:00.000Z" }),
        conversation("c3", { kind: "silent" }),
      ],
      turns: [
        turnFixture(0, "2026-10-14T10:00:00.000Z", null, null),
        turnFixture(1, "2026-10-14T10:01:00.000Z", ANNE, "Anne-Sophie"),
        turnFixture(2, "2026-10-14T10:02:00.000Z", ANNE, "Anne-Sophie"),
        turnFixture(0, "2026-10-15T09:00:00.000Z", ANNE, "Anne-Sophie", "c2"),
        turnFixture(0, "2026-10-15T09:00:00.000Z", ANNE, "Anne-Sophie", "c3"),
      ].map((t) => ({ ...t, jobId: `job-${t.conversationId?.slice(1)}` })),
    })
  );
  expect(turnPlace(s, "job-1", 0)).toMatchObject({
    conversation: "c1",
    offset: 0,
  });
  expect(turnPlace(s, "job-1", 2)).toMatchObject({
    conversation: "c1",
    offset: 2,
  });
  expect(turnPlace(s, "job-1", 9)).toBeNull();
  const named = (byId: Map<string, string>) =>
    conversationsWith(s, [ANNE], byId).map((c) => [c.id, c.names]);
  // The directory's name beats the one the voice server gave, as in a unit's label.
  expect(named(new Map([[ANNE, "Anne Directory"]]))).toEqual([
    ["c2", ["Anne Directory"]],
    ["c1", ["Anne Directory"]],
  ]);
  expect(named(new Map())).toEqual([
    ["c2", ["Anne-Sophie"]],
    ["c1", ["Anne-Sophie"]],
  ]);
  expect(conversationsWith(s, [ANNE, "nobody"], new Map())).toHaveLength(2);
  expect(speakers(s)).toEqual([{ id: ANNE, name: "Anne-Sophie" }]);
});

test("search posts the words and the range with the device token and returns the hits", async () => {
  const server = voiceServer({
    "/search": () => ({
      hits: [
        {
          capturedFrom: "2026-10-14T10:00:00.000Z",
          conversationId: "c1",
          firstTurn: 1,
          jobId: "job-1",
          lastTurn: 2,
          score: 0.9,
          speakers: ["Anne-Sophie"],
          text: "Anne-Sophie: la vitre",
        },
      ],
    }),
  });
  try {
    const hits = await searchVoice(
      "vitre",
      { from: "2026-10-14T00:00:00.000Z" },
      10
    );
    expect(hits.map((h) => h.text)).toEqual(["Anne-Sophie: la vitre"]);
    expect(server.seen).toEqual([
      {
        auth: "Bearer test-token",
        body: {
          dateRange: { from: "2026-10-14T00:00:00.000Z" },
          limit: 10,
          query: "vitre",
        },
        path: "/search",
      },
    ]);
  } finally {
    server.close();
  }
});

test("voice-search-fails-fast: a stalled voice server holds a search no longer than its bound, 5 s unless told", async () => {
  const stall = Promise.withResolvers<unknown>();
  const server = voiceServer({ "/search": () => stall.promise });
  const timeout = spyOn(AbortSignal, "timeout");
  try {
    await expect(searchVoice("vitre", {}, 1, 0.05)).rejects.toThrow();
    timeout.mockReturnValue(AbortSignal.abort());
    await expect(searchVoice("vitre", {}, 1)).rejects.toThrow();
    expect(timeout.mock.calls).toEqual([[50], [5000]]);
  } finally {
    timeout.mockRestore();
    stall.resolve({ hits: [] });
    server.close();
  }
});

test("the owner flag is stored and read back; poll lists a turn as his once, a late identification included", async () => {
  const s = store();
  const anne = turnFixture(1, "2026-10-14T10:01:00.000Z", ANNE, "Anne-Sophie");
  let first = turnFixture(
    0,
    "2026-10-14T10:00:00.000Z",
    ANNE,
    "Anne-Sophie",
    "c1"
  );
  const server = voiceServer({
    "/changes": () =>
      pageFixture({
        conversations: [conversation("c1")],
        turns: [first, anne],
      }),
  });
  try {
    expect((await poll(s, 0)).owner).toEqual([]);
    first = turnFixture(
      0,
      "2026-10-14T10:00:00.000Z",
      JEAN,
      "Jean (Me)",
      "c1",
      true
    );
    expect((await poll(s, 0)).owner).toEqual([
      {
        at: "2026-10-14T10:00:00.000Z",
        conversation: "c1",
        ref: expect.any(String),
      },
    ]);
    expect(turnsBetween(s, "c1").map((t) => t.owner)).toEqual([true, false]);
    expect((await poll(s, 0)).owner).toEqual([]);
  } finally {
    server.close();
  }
});

test("a turn keeps its end and when the feed first brought it", () => {
  const s = store();
  const words = {
    ...turnFixture(0, "2026-10-14T10:00:00.000Z", null, null),
    endAt: "2026-10-14T10:00:04.000Z",
  };
  apply(
    s,
    Page.parse(pageFixture({ turns: [words] })),
    "2026-10-14T10:01:00.000Z"
  );
  const named = {
    ...words,
    speaker: { isOwner: true, personId: JEAN, personName: "Jean (Me)" },
  };
  apply(
    s,
    Page.parse(pageFixture({ turns: [named] })),
    "2026-10-14T10:01:01.000Z"
  );
  expect(turnsBetween(s, "c1")).toMatchObject([
    {
      end: "2026-10-14T10:00:04.000Z",
      owner: true,
      seen: "2026-10-14T10:01:00.000Z",
    },
  ]);
});

test("poll also lists a new turn nobody is named for, once", async () => {
  const s = store();
  const lost = turnFixture(0, "2026-10-14T10:00:00.000Z", null, null, "c1");
  const server = voiceServer({
    "/changes": () =>
      pageFixture({ conversations: [conversation("c1")], turns: [lost] }),
  });
  try {
    expect((await poll(s, 0)).owner).toEqual([
      { at: "2026-10-14T10:00:00.000Z", conversation: "c1" },
    ]);
    expect((await poll(s, 0)).owner).toEqual([]);
  } finally {
    server.close();
  }
});

test("a store made before the contract's closed and endedOnSilence opens, drops its old jobs table and reads both", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-voice-"));
  try {
    const old = new Database(storeFiles(dir).file);
    old.run(`create table conversations (
      id text primary key, start_at text not null, end_at text not null, kind text not null, state text not null,
      title text not null, successor text);
    create table jobs (id text primary key, speech_seconds real not null);`);
    old.close();
    const upgraded = openStore(dir);
    apply(
      upgraded,
      Page.parse(
        pageFixture({
          conversations: [conversation("c1", { closed: true })],
          jobs: [{ endedOnSilence: true, id: "job-1" }],
        })
      )
    );
    expect(isConversationClosed(upgraded, "c1")).toBe(true);
    expect(endedOnSilence(upgraded, "job-1")).toBe(true);
    expect(
      upgraded.db
        .query("select name from sqlite_master where name = 'jobs'")
        .get()
    ).toBeNull();
    upgraded.db.close();
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
test("a feed page with a turn not yet in a conversation and a conversation retired with no successor is read", () => {
  const p = Page.parse(
    pageFixture({
      conversations: [conversation("c1", { retired: { successorId: null } })],
      turns: [turnFixture(0, "2026-10-14T10:00:00.000Z", null, null, null)],
    })
  );
  expect(p.turns).toEqual([]);
  const s = store();
  apply(s, p);
  expect(() => readConversations(s, since)).not.toThrow();
  expect(readConversations(s, since)).toEqual([]);
});

test("a feed page parses with or without voice server's generated title, and a store made with a title column drops it", () => {
  for (const extra of [{}, { ownerTitle: null, title: "Plumber" }]) {
    expect(
      Page.parse(pageFixture({ conversations: [conversation("c1", extra)] }))
        .conversations[0]?.id
    ).toBe("c1");
  }
  const dir = mkdtempSync(join(tmpdir(), "life-voice-"));
  try {
    const old = new Database(storeFiles(dir).file);
    old.run(`create table conversations (
      id text primary key, start_at text not null, end_at text not null, kind text not null, state text not null,
      title text not null, successor text, closed integer)`);
    old.close();
    const upgraded = openStore(dir);
    apply(
      upgraded,
      Page.parse(pageFixture({ conversations: [conversation("c1")] }))
    );
    expect(readConversations(upgraded, since)).toEqual([]);
    expect(
      upgraded.db
        .query(
          "select 1 from pragma_table_info('conversations') where name = 'title'"
        )
        .get()
    ).toBeNull();
    upgraded.db.close();
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("visits: voice server's 404 (no place the phone named matches) is no stays", async () => {
  // No route: the test server answers 404, as the voice server does when nothing matches.
  const server = voiceServer({});
  try {
    expect(await visits({ place: "Nowhere" })).toEqual([]);
  } finally {
    server.close();
  }
});

test("a turn holds the marks whose wake it is, as voice server has the turn now: regrouped, named or gone", () => {
  const s = store();
  const R0 = "job-1:0@2026-10-14T10:01:00.000Z";
  const R1 = "job-1:1@2026-10-14T10:06:00.000Z";
  const cut = (id: string) =>
    pageFixture({
      conversations: [conversation(id)],
      turns: [
        turnFixture(0, "2026-10-14T10:01:00.000Z", null, null, id, true),
        turnFixture(1, "2026-10-14T10:06:00.000Z", null, null, id),
      ],
    });
  apply(s, cut("c1"));
  writeMarks(s, "c1", "", [[R0, "r0b"], [R1]]);
  const marked = (id: string) =>
    readConversations(s, since)
      .find((c) => c.id === id)
      ?.turns.map((t) => t.marks);
  expect(marked("c1")).toEqual([[R0, "r0b"], [R1]]);
  // Regrouped into c2: the marks follow their turns. Heard again with no mark from 10:05: that one goes.
  apply(s, cut("c2"));
  expect(marked("c2")).toEqual([[R0, "r0b"], [R1]]);
  writeMarks(s, "c2", "2026-10-14T10:05:00.000Z", []);
  expect(marked("c2")).toEqual([[R0, "r0b"], []]);
  // Heard again unchanged: nothing to rebuild.
  expect(writeMarks(s, "c2", "", [[R0, "r0b"]])).toBe(false);
  // The voice server transcribed the recording again: another turn at the same index (a new start) is not the wake.
  apply(
    s,
    pageFixture({
      turns: [
        turnFixture(0, "2026-10-14T10:02:00.000Z", null, null, "c2", true),
      ],
    })
  );
  expect(marked("c2")).toEqual([[], []]);
  apply(
    s,
    pageFixture({
      turns: [
        turnFixture(0, "2026-10-14T10:01:00.000Z", null, null, "c2", true),
      ],
    })
  );
  // The voice server names someone else for the wake turn: no longer his mark.
  apply(
    s,
    pageFixture({
      turns: [
        turnFixture(0, "2026-10-14T10:01:00.000Z", ANNE, "Anne-Sophie", "c2"),
      ],
    })
  );
  expect(marked("c2")).toEqual([[], []]);
});

test("a hearing replaces only the marks of turns holding a wake it knows: an older wake's mark stays", () => {
  const s = store();
  const R0 = "job-1:0@2026-10-14T10:01:00.000Z";
  const R1 = "job-1:1@2026-10-14T10:06:00.000Z";
  apply(
    s,
    pageFixture({
      conversations: [conversation("c1")],
      turns: [
        turnFixture(0, "2026-10-14T10:01:00.000Z", null, null, "c1", true),
        turnFixture(1, "2026-10-14T10:06:00.000Z", null, null, "c1", true),
      ],
    })
  );
  writeMarks(s, "c1", "", [[R0], [R1]]);
  // Heard again: only R1 holds a wake the hearing knows ("hey Life"); R0 was a "hey <agent>" before 21 Nov 2026.
  writeMarks(s, "c1", "", [], [R1]);
  expect(
    readConversations(s, since)
      .find((c) => c.id === "c1")
      ?.turns.map((t) => t.marks)
  ).toEqual([[R0], []]);
});

test("voice server's /status is read whatever its untyped objects hold: absent, null, or partly there", () => {
  expect(VoiceServerStatus.parse({})).toEqual({});
  expect(
    VoiceServerStatus.parse({ other: 1, pendant: null, phoneHeartbeat: null })
  ).toEqual({
    pendant: null,
    phoneHeartbeat: null,
  });
  expect(
    VoiceServerStatus.parse({
      pendant: { batteryPercent: 0, connection: null, recording: "recording" },
      phoneHeartbeat: { backlog: null },
    }).pendant?.batteryPercent
  ).toBe(0);
});

test("voice-host-polls-status-live: the phone's zone reads /status/live (never /status): a zone Intl knows, none or offset -> null, down -> throws", async () => {
  // Days old still counts: the phone's latest zone is where he is.
  let beat: unknown = {
    observedAt: "2026-09-01T11:00:00.000Z",
    timeZone: "Asia/Jakarta",
  };
  const server = voiceServer({
    "/status/live": () => ({ phoneHeartbeat: beat }),
  });
  try {
    expect(await readPhoneZone()).toBe("Asia/Jakarta");
    expect(server.seen.every((r) => r.path === "/status/live")).toBe(true);
    beat = { observedAt: "2026-10-21T11:00:00.000Z", timeZone: "+07:00" };
    expect(await readPhoneZone()).toBeNull();
    beat = { observedAt: "2026-10-21T11:00:00.000Z" };
    expect(await readPhoneZone()).toBeNull();
    beat = null;
    expect(await readPhoneZone()).toBeNull();
    // An answer it can't read is the voice server unreadable: a throw, never a guess.
    beat = "not a heartbeat";
    await expect(readPhoneZone()).rejects.toThrow();
  } finally {
    server.close();
  }
  // Set up nowhere: no phone to read, so no throw.
  const token = process.env.VOICE_TOKEN;
  delete process.env.VOICE_TOKEN;
  try {
    expect(await readPhoneZone()).toBeNull();
  } finally {
    if (token !== undefined) {
      process.env.VOICE_TOKEN = token;
    }
  }
});

test("the newest turn is read without creating or changing the store: no store, no file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-newest-turn-"));
  expect(await newestTurn(join(dir, "watch"))).toBeNull();
  expect(existsSync(join(dir, "watch"))).toBe(false);
  rmSync(dir, { force: true, recursive: true });
});

test("the name voice server gave a person id is the newest one, and no name leaves the id out", () => {
  const names = voiceNamesOf([
    { at: "2026-10-02T00:00:00.000Z", id: "p1", name: "Dana" },
    { at: "2026-10-01T00:00:00.000Z", id: "p1", name: "Dani" },
    { at: "2026-10-03T00:00:00.000Z", id: "p1", name: null },
    { at: "2026-10-01T00:00:00.000Z", id: "p2", name: null },
  ]);
  expect([...names]).toEqual([["p1", "Dana"]]);
});

test("voice-store-refold: an old projection restarts at zero and refills upgraded columns", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-refold-"));
  const files = storeFiles(dir);
  const old = new Database(files.file);
  old.run(`create table conversations (id text primary key, closed integer);
    insert into conversations values ('c1', null);
    create table transcription_jobs (id text primary key, state text);
    insert into transcription_jobs values ('job-1', null);
    create table chapters (id text);
    create table turns (job_id text, turn_index integer, seen_at text);
    insert into turns values ('job-1', 0, '2023-10-14T10:01:00.000Z');
    create table marks (job_id text not null, turn_index integer not null, refs text not null, primary key (job_id, turn_index));
    insert into marks values ('job-1', 0, '["old-hearing-mark"]');`);
  old.close();
  writeFileSync(files.cursor, JSON.stringify({ cursor: "99" }));
  const server = voiceServer({
    "/changes": (_body, params) => {
      expect(params.get("since")).toBe("0");
      return pageFixture({
        conversations: [conversation("c1", { closed: true })],
        jobs: [
          {
            captureEnd: "2026-10-14T10:01:00.000Z",
            captureStart: "2026-10-14T10:00:00.000Z",
            endedOnSilence: true,
            id: "job-1",
            pages: [[1, 2]],
            sourceId: "source-1",
            state: "done",
          },
        ],
        turns: [
          turnFixture(
            0,
            "2023-10-14T10:00:00.000Z",
            ANNE,
            "Anne-Sophie",
            "c1",
            true
          ),
          turnFixture(1, "2023-10-14T10:02:00.000Z", ANNE, "Anne-Sophie"),
        ],
      });
    },
  });
  // Reopening before the replay proves the retained local timestamps survive a watcher restart.
  openStore(dir).db.close();
  const upgraded = openStore(dir);
  try {
    expect(existsSync(files.cursor)).toBe(false);
    expect(upgraded.db.query("select * from conversations").all()).toEqual([]);
    expect((await poll(upgraded, 0)).owner).toStrictEqual([]);
    expect(server.seen[0]?.path).toContain("/changes");
    expect(
      upgraded.db
        .query(
          "select refs from marks where job_id = 'job-1' and turn_index = 0"
        )
        .get()
    ).toEqual({ refs: '["old-hearing-mark"]' });
    expect(
      upgraded.db
        .query("select turn_index, seen_at from turns order by turn_index")
        .all()
    ).toEqual([
      { seen_at: "2023-10-14T10:01:00.000Z", turn_index: 0 },
      { seen_at: "2023-10-14T10:02:00.000Z", turn_index: 1 },
    ]);
    expect(upgraded.db.query("select * from refold_turn_seen").all()).toEqual(
      []
    );
    // Later, genuinely new feed turns still use their arrival time.
    apply(
      upgraded,
      pageFixture({
        turns: [
          turnFixture(2, "2023-10-14T10:03:00.000Z", ANNE, "Anne-Sophie"),
        ],
      }),
      "2026-12-01T00:00:00.000Z"
    );
    expect(
      upgraded.db.query("select seen_at from turns where turn_index = 2").get()
    ).toEqual({ seen_at: "2026-12-01T00:00:00.000Z" });
    expect(isConversationClosed(upgraded, "c1")).toBe(true);
    expect(upgraded.db.query("select * from transcription_jobs").get()).toEqual(
      {
        capture_end: "2026-10-14T10:01:00.000Z",
        capture_start: "2026-10-14T10:00:00.000Z",
        ended_on_silence: 1,
        first_page: 1,
        id: "job-1",
        last_page: 2,
        source_id: "source-1",
        state: "done",
        wake_end_at: null,
        wake_start_at: null,
      }
    );
    expect(
      upgraded.db
        .query("select name from sqlite_master where name = 'chapters'")
        .get()
    ).toBeNull();
    const reopened = openStore(dir);
    expect(
      reopened.db.query("select count(*) as n from conversations").get()
    ).toEqual({ n: 1 });
    expect(existsSync(files.cursor)).toBe(true);
    reopened.db.close();
  } finally {
    upgraded.db.close();
    server.close();
    rmSync(dir, { force: true, recursive: true });
  }
});

const seedReplay = (dir: string): void => {
  const initial = openStore(dir);
  initial.db.run("update feed_state set refolding=1 where id=1");
  initial.db.run(
    "insert into refold_turn_seen values ('job-1',1,'2023-10-14T10:02:00.000Z')"
  );
  initial.db.close();
};
const replayServer = (): ReturnType<typeof voiceServer> =>
  voiceServer({
    "/changes": (_body, params) =>
      params.get("since") === "0"
        ? pageFixture({ more: true })
        : pageFixture({
            cursor: "2",
            turns: [
              turnFixture(0, "2023-10-14T10:00:00.000Z", ANNE, "Speaker"),
            ],
          }),
  });
const restartReplay = async (
  dir: string
): Promise<ReturnType<typeof openStore>> => {
  seedReplay(dir);
  const first = openStore(dir);
  try {
    await poll(first, 0);
  } finally {
    first.db.close();
  }
  return openStore(dir);
};
describe("voice-replay-preservation", (): void => {
  it("an explicit removal releases only its own replay timestamp", async (): Promise<void> => {
    await using folder = await mkdtempDisposable(
      join(tmpdir(), "removed-turn-")
    );
    seedReplay(folder.path);
    const projection = openStore(folder.path);
    using db = projection.db;
    db.run(
      "insert into refold_turn_seen values ('job-1',0,'2023-10-14T10:01:00.000Z')"
    );
    apply(
      projection,
      pageFixture({ removed: [{ kind: "turn", ref: "job-1:0" }], more: true })
    );
    expect(
      db.query("select turn_index from refold_turn_seen").values()
    ).toStrictEqual([[1]]);
    apply(
      projection,
      pageFixture({
        turns: [turnFixture(1, "2023-10-14T10:00:00.000Z", ANNE, "Speaker")],
      })
    );
    expect(
      db.query("select turn_index,seen_at from turns").values()
    ).toStrictEqual([[1, "2023-10-14T10:02:00.000Z"]]);
  });
  it("keeps the previous cursor and missing timestamp across restart even when the final count matches", async (): Promise<void> => {
    await using folder = await mkdtempDisposable(
      join(tmpdir(), "voice-replay-")
    );
    const server = replayServer();
    try {
      const projection = await restartReplay(folder.path);
      using db = projection.db;
      await expect(poll(projection, 0)).rejects.toThrow(
        "Incomplete voice replay"
      );
      expect({
        cursor: JSON.parse(await readFile(projection.cursor, "utf-8")),
        retained: db.query("select turn_index from refold_turn_seen").values(),
        turns: db.query("select turn_index from turns").values(),
      }).toStrictEqual({ cursor: { cursor: "1" }, retained: [[1]], turns: [] });
    } finally {
      server.close();
    }
  });
});
