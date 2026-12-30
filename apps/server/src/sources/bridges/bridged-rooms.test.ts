import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  ANA,
  lineHomeserver,
  ME,
  ROOM,
} from "../../test-data/matrix-homeserver-fixture";
import { openBridged } from "../archive/archive-store";
import { archivedMessageId } from "../archive/archived";
import { networkNamed } from "../shared/networks";
import { bridgedMessaging } from "./bridged-chats";
import { copyBridged } from "./bridged-copy";
import { roomsNowOf } from "./bridged-rooms";

// One chat across a homeserver made again (sources/bridges/bridged-rooms.ts): made-up people, a made-up homeserver.

const OLD = "!OldRoom:life.local";
const T0 = 1_790_000_000_000;
const iso = (n: number) => new Date(T0 + n * 1000).toISOString();

interface OldMessage {
  chat?: string;
  fromMe?: 0 | 1;
  name?: string;
  sender?: string;
  text: string;
  /** Seconds past `T0`. */
  time: number;
}

/** The archive holds `old` from before; the bridge, linked again, holds `refilled` in the rooms it has now. */
function madeAgain(
  old: OldMessage[],
  refilled: [body: string, sender: string, time: number][],
  portals: [room: string, name: string][] = [[ROOM, "Ana"]]
) {
  const { event, hs, synapse } = lineHomeserver();
  const archive = mkdtempSync(join(tmpdir(), "archive-"));
  const db = openBridged("line", archive);
  for (const [i, m] of old.entries()) {
    db.run(
      `insert into messages (id, eventId, chat, chatName, sender, senderName, fromMe, at, type, text, deleted, seenAt)
        values (?, ?, ?, ?, ?, 'Ana', ?, ?, 'm.text', ?, 0, ?)`,
      [
        900 + i,
        `$old${i}`,
        m.chat ?? OLD,
        m.name ?? "Ana",
        m.sender ?? (m.fromMe === 1 ? "u_me" : "u1"),
        m.fromMe ?? 0,
        iso(m.time),
        m.text,
        iso(m.time),
      ]
    );
  }
  db.close();
  for (const [body, sender, time] of refilled) {
    event(
      "m.room.message",
      sender,
      { body, msgtype: "m.text" },
      {},
      T0 + time * 1000
    );
  }
  const bridges = mkdtempSync(join(tmpdir(), "bridges-"));
  mkdirSync(join(bridges, "line"));
  const bridge = new Database(join(bridges, "line", "line.db"));
  bridge.run("create table ghost (bridge_id text, id text, identifiers text)");
  bridge.run(
    "create table portal (bridge_id text, id text, mxid text, other_user_id text, name text)"
  );
  for (const [room, name] of portals) {
    bridge.run("insert into portal values ('line', ?, ?, 'u1', ?)", [
      room,
      room,
      name,
    ]);
  }
  bridge.close();
  const where = { archive, bridges, synapse };
  return { ...where, event, hs, rooms: () => [...roomsNowOf("line", where)] };
}

// Regression case bridged-room-made-again.
test("an old room and the one its chat is in now are one chat: one row, one page, each message under its own id", () => {
  const { archive, bridges, event, synapse } = madeAgain(
    [
      { text: "see you there", time: 10 },
      { fromMe: 1, text: "yes!", time: 20 },
    ],
    [["see you there", ANA, 10]]
  );
  // The refilled copy stays out of the archive, as a copy across homeservers leaves it; what came since is in it.
  event("m.room.message", ANA, { body: "hello again", msgtype: "m.text" });
  copyBridged("line", archive, Date.now(), synapse);
  const store = openBridged("line", archive);
  store.run("delete from messages where chat = ? and text = 'see you there'", [
    ROOM,
  ]);
  store.close();
  const reads = bridgedMessaging(networkNamed("line"), {
    archive,
    bridges,
    synapse,
  });
  const oldId = archivedMessageId("line", OLD, 900);
  expect(reads.readChatKeyOf()(OLD)).toBe(ROOM);
  expect(reads.readChatKeyOf()("export-chat")).toBe("export-chat");
  const list = reads.chatList(new Date(0));
  expect(list.map((c) => [c.chat, c.last.text])).toEqual([
    [ROOM, "hello again"],
  ]);
  for (const chat of [ROOM, OLD]) {
    const page = reads.page(chat, {}, 10);
    expect(page.map((m) => m.text)).toEqual([
      "hello again",
      "yes!",
      "see you there",
    ]);
    expect(page.at(-1)?.id).toBe(oldId);
    // Paging crosses from one room to the other with no gap and no repeat.
    const before = reads.page(chat, {}, 1)[0];
    expect(reads.page(chat, { before }, 10).map((m) => m.text)).toEqual([
      "yes!",
      "see you there",
    ]);
    expect(reads.page(chat, { around: oldId }, 1).map((m) => m.id)).toEqual([
      oldId,
    ]);
    expect(reads.readEvents?.(chat, new Date(0)).map((e) => e.text)).toEqual([
      "see you there",
      "yes!",
      "hello again",
    ]);
  }
  expect(
    reads.messagesById?.([{ chat: ROOM, id: oldId }]).map((m) => [m.chat, m.id])
  ).toEqual([[ROOM, oldId]]);
  expect(new Set(reads.changed({}).chats)).toEqual(new Set([ROOM]));
});

test("Life sends by this, so an old room without proof stays a chat of its own", () => {
  const refilled: [string, string, number][] = [["ok", ANA, 10]];
  const stays = (old: OldMessage, r = refilled, p?: [string, string][]) =>
    expect(madeAgain([old], r, p).rooms()).toEqual([]);
  // The same words at another instant, from someone else, in a chat of another name (a group Ana is in too).
  stays({ text: "ok", time: 11 });
  stays({ sender: "u2", text: "ok", time: 10 });
  stays({ name: "Boat crew", text: "ok", time: 10 });
  // Only his own message matches: he can send one thing to several chats at once.
  stays({ fromMe: 1, text: "ok", time: 10 }, [["ok", ME, 10]]);
  // A room the homeserver still has is no old room.
  stays({ chat: ROOM, text: "ok", time: 10 });
  // With that proof it folds.
  expect(madeAgain([{ text: "ok", time: 10 }], refilled).rooms()).toEqual([
    [OLD, ROOM],
  ]);
});

test("an old room that fits two rooms is neither", () => {
  const made = madeAgain(
    [{ text: "ok", time: 10 }],
    [["ok", ANA, 10]],
    [
      [ROOM, "Ana"],
      ["!other", "Ana"],
    ]
  );
  made.hs.run("insert into rooms values ('!other')");
  made.hs.run(
    "insert into events values (500, '$twin', '!other', 'm.room.message', ?, ?, null, 0)",
    [ANA, T0 + 10_000]
  );
  made.hs.run("insert into event_json values ('$twin', ?)", [
    JSON.stringify({ content: { body: "ok", msgtype: "m.text" } }),
  ]);
  expect(made.rooms()).toEqual([]);
});

test("a homeserver that can't be read is no answer: once it can, the rooms fold though the bridge wrote nothing since", () => {
  const { archive, bridges, synapse } = madeAgain(
    [{ text: "ok", time: 10 }],
    [["ok", ANA, 10]]
  );
  const away = `${synapse}.away`;
  const read = () => [
    ...roomsNowOf("line", { archive, bridges, synapse: away }),
  ];
  expect(read()).toEqual([]);
  copyFileSync(synapse, away);
  expect(read()).toEqual([[OLD, ROOM]]);
});
