import { Database } from "bun:sqlite";
import { describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { appendJsonl } from "../../core/jsonl";
import { OWNER_REQUESTS_VERSION } from "../../memory/owner-requests/submitted-request-events";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import { Correction } from "../../records/correction";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { readerOf } from "../http/mcp-tool";
import { endCardSendInFlight, noteCardPartSent } from "./card-sends-in-flight";
import type { ChatChange, ChatChangedReads } from "./chat-changes";
import {
  CHAT_CHANGES_SCHEMA,
  pollChatChanges,
  readSyncState,
} from "./chat-changes";
import { openChatChanges, recordChatChanges } from "./chat-sync";

// What the gateway reads of chat-sync's file: the facts that move a row, never typing; each network's reach.

it("typing never moves the chat list's seq; a receipt does, and names its chat; a network with no row yet is ok", () => {
  const dir = mkdtempSync(join(tmpdir(), "chat-changes-"));
  const path = join(dir, "chat-changes.sqlite");
  try {
    expect(readSyncState(0, ["whatsapp"], path)).toEqual({
      moved: [],
      reach: new Map([["whatsapp", { state: "unknown" }]]),
      seq: 0,
    });
    const db = new Database(path);
    db.run(CHAT_CHANGES_SCHEMA);
    const add = db.prepare(
      "insert into changes (at, chat, source, changes) values ('2026-12-09T10:00:00.000Z', ?, ?, ?)"
    );
    add.run("chat:whatsapp|a", "whatsapp", '["receipt"]');
    add.run("chat:whatsapp|b", "whatsapp", '["typing"]');
    db.run(
      "insert into network_reach (source, state, why) values ('line', 'signed_out', 'LINE is signed out')"
    );
    db.close();
    expect(readSyncState(0, ["whatsapp", "line"], path)).toEqual({
      moved: [{ chat: "chat:whatsapp|a", source: "whatsapp" }],
      reach: new Map([
        ["whatsapp", { state: "unknown" }],
        ["line", { state: "signed_out", why: "LINE is signed out" }],
      ]),
      seq: 1,
    });
    expect(readSyncState(1, [], path).moved).toEqual([]);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

/** chat-sync's file in a made-up folder, the marks and cards the poll reads beside it, and a poll over them. */
function pollFixture() {
  const dir = mkdtempSync(join(tmpdir(), "chat-changed-"));
  const path = join(dir, "chat-changes.sqlite");
  const deps = {
    now: () => Date.parse("2026-12-09T10:00:00.000Z"),
    stamp: join(dir, "chat-changes.stamp"),
  };
  const marks: { changed: { scope: string; seq: number }[]; seq: number } = {
    changed: [],
    seq: 0,
  };
  const cards: ReturnType<ChatChangedReads["cards"]> = [];
  let annotationsSeq = 0;
  const reads = {
    annotations: () => annotationsSeq,
    cards: () => cards,
    marks: () => marks,
    now: () => new Date(deps.now()),
    path,
    refOf: (source: string, chat: string) => `chat:${source}|${chat}`,
  };
  const poll = (cursor: string | null = null, args = {}) =>
    pollChatChanges(
      args,
      cursor,
      { clientId: "made-up-app", kind: "app" },
      reads
    );
  const fact = (chat: string, changes: ChatChange[]) =>
    ({ changes, chat, source: "line" }) as const;
  return {
    bumpAnnotations: () => {
      annotationsSeq += 1;
    },
    cards,
    deps,
    dir,
    fact,
    marks,
    path,
    poll,
  };
}

const changesOf = (r: ReturnType<typeof pollChatChanges>): string[] =>
  r.events.map((e) => [e.data.chat, ...e.data.changes].join(" "));

it("chat-changed-survives-restart: a cursor before a restart gets the rows after it; a rebuilt file or trimmed rows get one reread", () => {
  const f = pollFixture();
  try {
    let db = openChatChanges(f.path);
    db.run(
      "insert into typing values ('chat:line|!a', '[\"Mai\"]', '2026-12-09T10:00:10.000Z')"
    );
    const first = f.poll();
    expect(changesOf(first)).toEqual(["chat:line|!a typing"]);
    recordChatChanges(db, f.deps, [f.fact("chat:line|!a", ["message"])]);
    db.close();
    // A restart: the file stays, its seq with it.
    db = openChatChanges(f.path);
    recordChatChanges(db, f.deps, [f.fact("chat:line|!b", ["receipt"])]);
    const after = f.poll(first.cursor);
    expect(changesOf(after)).toEqual([
      "chat:line|!a message",
      "chat:line|!b receipt",
    ]);
    expect(changesOf(f.poll(after.cursor))).toEqual([]);
    // Only the chats asked, and the facts of no chat (network reach).
    recordChatChanges(db, f.deps, [
      f.fact("chat:line|!a", ["receipt"]),
      { changes: ["networkReach"], chat: null, source: "line" },
    ]);
    expect(
      changesOf(f.poll(after.cursor, { chats: ["chat:line|!b"] }))
    ).toEqual([" networkReach"]);
    db.run("delete from changes");
    expect(changesOf(f.poll(after.cursor))).toEqual([" reread"]);
    db.close();
    // Deleted and rebuilt: a new file, whatever its seq.
    for (const end of ["", "-wal", "-shm"]) {
      rmSync(`${f.path}${end}`, { force: true });
    }
    db = openChatChanges(f.path);
    for (const c of ["!a", "!b", "!c", "!d", "!e"]) {
      recordChatChanges(db, f.deps, [f.fact(`chat:line|${c}`, ["message"])]);
    }
    db.close();
    expect(changesOf(f.poll(after.cursor))).toEqual([" reread"]);
  } finally {
    rmSync(f.dir, { force: true, recursive: true });
  }
});

const addDraft = (f: ReturnType<typeof pollFixture>, id: string): void => {
  f.cards.push({
    at: "2026-12-09T10:00:00.000Z",
    draft: { channel: "line", chat: "!b", to: "Mai" },
    id,
  });
};

const draftChangesOf = (
  f: ReturnType<typeof pollFixture>,
  cursor: string
): string[][] => {
  const [card] = f.cards;
  if (!card) {
    throw new Error("missing chat draft");
  }
  card.delivered = {
    at: "2026-12-09T10:00:10.000Z",
    id: card.id,
    kind: "delivered",
    schemaVersion: OWNER_REQUESTS_VERSION,
    verdict: "deliver",
  };
  const delivered = f.poll(cursor);

  card.withdrawn = {
    at: "2026-12-09T10:00:20.000Z",
    id: card.id,
    kind: "withdrawn",
    schemaVersion: OWNER_REQUESTS_VERSION,
    why: "answered in chat",
  };
  return [changesOf(delivered), changesOf(f.poll(delivered.cursor))];
};

describe("card-sends-in-flight on chat.changed", () => {
  it("card-send-part-moves-its-chat: a part of a card's send confirmed is a draft fact for its chat, so his open page reads its tag", async () => {
    const f = pollFixture();
    const card = "dec_000000000009";
    try {
      openChatChanges(f.path).close();
      addDraft(f, card);
      const start = f.poll(f.poll().cursor);
      expect(changesOf(f.poll(start.cursor))).toStrictEqual([]);
      noteCardPartSent(card, { channel: "line", chat: "!b" }, ["out1"]);
      const part = f.poll(start.cursor);
      expect(changesOf(part)).toStrictEqual(["chat:line|!b draft"]);
      expect(changesOf(f.poll(part.cursor))).toStrictEqual([]);
    } finally {
      endCardSendInFlight(card);
      await rm(f.dir, { force: true, recursive: true });
    }
  });
});

it("chat.changed: marks and cards come through their own cursor parts; marks older than the kept entries get one reread; an agent is refused", () => {
  const f = pollFixture();
  try {
    openChatChanges(f.path).close();
    const start = f.poll();
    f.marks.seq = 1;
    f.marks.changed.push({ scope: "chat:line|!a", seq: 1 });
    addDraft(f, "dec_000000000001");
    const r = f.poll(start.cursor);
    expect(changesOf(r)).toEqual(["chat:line|!a marks", "chat:line|!b draft"]);
    expect(changesOf(f.poll(r.cursor))).toEqual([]);
    expect(draftChangesOf(f, r.cursor)).toStrictEqual([
      ["chat:line|!b draft"],
      ["chat:line|!b draft"],
    ]);
    // 200 entries kept: the cursor's write (1) is older than the oldest kept (3).
    f.marks.seq = 3;
    f.marks.changed.splice(0, 1, { scope: "chat:line|!a", seq: 3 });
    expect(changesOf(f.poll(r.cursor))).toEqual([" reread"]);
    // An agent, by its grant's claim or by a reads door (`readsFor`, no claim), is refused.
    for (const auth of [
      {
        clientId: "made-up-agent",
        extra: { agent: "made-up-agent" },
        scopes: [],
        token: "tok",
      },
      {
        clientId: "made-up-agent",
        extra: { readsFor: "made-up-agent" },
        scopes: [],
        token: "tok",
      },
    ]) {
      expect(() =>
        pollChatChanges({}, null, readerOf(auth), {
          cards: () => [],
          marks: () => f.marks,
          now: () => new Date(),
          path: f.path,
          refOf: (s, c) => `${s}|${c}`,
        })
      ).toThrow("his own app's");
    }
  } finally {
    rmSync(f.dir, { force: true, recursive: true });
  }
});

it("chat.changed's wire: a message with its newest, a receipt with its read through, typing, a network reach; a gap's one reread", () => {
  const f = pollFixture();
  try {
    const db = openChatChanges(f.path);
    // The file's own id is random; a made-up one keeps the fixture's cursor the same every run.
    db.run("update cursors set cursor = 'file_made_up' where source = 'file'");
    const start = f.poll();
    recordChatChanges(db, f.deps, [
      {
        ...f.fact("chat:line|!a", ["message"]),
        newest: { at: "2026-12-09T09:59:00.000Z", id: "msg:line|line:!a/48" },
      },
      {
        ...f.fact("chat:line|!a", ["receipt"]),
        readThrough: {
          delivered: "msg:line|line:!a/47",
          theirs: "msg:line|line:!a/46",
        },
      },
      { ...f.fact("chat:line|!a", ["typing"]), typing: ["Mai"] },
      { changes: ["networkReach"], chat: null, source: "line" },
    ]);
    const poll = f.poll(start.cursor);
    expect(changesOf(poll)).toEqual([
      "chat:line|!a message",
      "chat:line|!a receipt",
      "chat:line|!a typing",
      " networkReach",
    ]);
    expectWire("events_poll_chat_changed", poll);
    db.run("delete from changes");
    db.close();
    expectWire("events_poll_chat_changed_reread", f.poll(poll.cursor));
  } finally {
    rmSync(f.dir, { force: true, recursive: true });
  }
});

describe("chat-draft-later-poll", () => {
  const ref = "dec_0000000000bb";
  const until = "2026-12-09T11:00:00.000Z";
  const undo = "2026-12-09T11:02:00.000Z";
  const moveTo = (
    f: ReturnType<typeof pollFixture>,
    at: string,
    end?: string
  ): void => {
    f.deps.now = (): number => Date.parse(at);
    if (end !== undefined) {
      appendJsonl(CORRECTIONS, Correction, [
        { at, kind: "deferred", ref, schemaVersion: 1, until: end },
      ]);
    }
  };
  it("an existing cursor sees Later, expiry and undo exactly once", async () => {
    const f = pollFixture();
    try {
      addDraft(f, ref);
      let page = f.poll();
      for (const [at, end] of [
        ["2026-12-09T10:00:01.000Z", until],
        [until, undefined],
        ["2026-12-09T11:01:00.000Z", "2026-12-09T12:00:00.000Z"],
        [undo, undo],
      ] as const) {
        moveTo(f, at, end);
        page = f.poll(page.cursor);
        expect(changesOf(page)).toStrictEqual(["chat:line|!b draft"]);
        expect(changesOf(f.poll(page.cursor))).toStrictEqual([]);
      }
    } finally {
      await rm(f.dir, { force: true, recursive: true });
    }
  });
});

it("annotations stamp change emits one annotations fact and advances cursor without triggering reread", () => {
  const f = pollFixture();
  try {
    const first = f.poll();
    expect(changesOf(first)).toEqual([]);

    f.bumpAnnotations();
    const after = f.poll(first.cursor);
    expect(changesOf(after)).toEqual([" annotations"]);
    expect(after.events[0]?.data.chat).toBeNull();
    expect(after.events[0]?.data.changes).toEqual(["annotations"]);

    // Next poll sees advanced cursor and emits nothing (no reread loop).
    const settled = f.poll(after.cursor);
    expect(changesOf(settled)).toEqual([]);
  } finally {
    rmSync(f.dir, { force: true, recursive: true });
  }
});
