import { Database } from "bun:sqlite";
import { afterEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { parseJsonWith } from "../../core/json";
import { synapseWith } from "../../test-data/matrix-homeserver-fixture";
import { BRIDGES } from "./matrix-homeserver";
import { matrixSend } from "./matrix-send";

// His acts on a message through the one Matrix send: an edit, removing his reaction, a read receipt, typing.

const ROOM = "!r";
const NOT_DONE = /^not done:/;
const REDACTED = /\/redact\/([^/]+)\//;
const NOT_DONE_REFUSED = /^not done: the homeserver refused it/;
const FEATURES = {
  delete: 1,
  edit: 1,
  edit_max_age: 900,
  edit_max_count: 2,
  read_receipts: true,
  typing_notifications: true,
};

afterEach(() => {
  setSystemTime();
});

/** His login on the made-up bridge, and its ghost, which sends what he does in the network's own app. */
const LOGIN = "u9";
const HIS_GHOST = "@fake_u9:life.local";

/** A made-up bridge whose `message` row of `$mine` counts its edits, which holds his reactions `$re1` and `$ghostRe`, and his login. */
function bridge() {
  const bridges = join(BRIDGES, "..", `acts-${crypto.randomUUID()}`);
  mkdirSync(join(bridges, "fake"), { recursive: true });
  const file = join(bridges, "fake", "fake.db");
  const db = new Database(file);
  db.run(
    "create table message (mxid text not null, edit_count integer not null default 0)"
  );
  db.run("create table reaction (mxid text not null)");
  db.run("insert into message (mxid) values ('$mine')");
  db.run("insert into reaction (mxid) values ('$re1'), ('$ghostRe')");
  db.run("create table user_login (id text not null)");
  db.run(`insert into user_login (id) values ('${LOGIN}')`);
  db.close();
  return { bridges, file };
}

/** A made-up homeserver that takes every call, keeps each, and acts as the bridge would on an edit and a redaction. */
function homeserver(bridgeFile: string, status: number, countsEdits: boolean) {
  const seen: { body: string; method: string; path: string }[] = [];
  const fetched = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async (
        input: Parameters<typeof fetch>[0],
        init?: Parameters<typeof fetch>[1]
      ) => {
        const req = new Request(input, init);
        const path = decodeURIComponent(new URL(req.url).pathname);
        seen.push({ body: await req.text(), method: req.method, path });
        if (status !== 200) {
          return Response.json({ errcode: "M_FORBIDDEN" }, { status });
        }
        const db = new Database(bridgeFile);
        if (countsEdits && path.includes("/send/m.room.message/edit-")) {
          db.run("update message set edit_count = edit_count + 1");
        }
        const redacted = REDACTED.exec(path)?.[1];
        if (redacted !== undefined && redacted !== "") {
          db.run("delete from reaction where mxid = ?", [redacted]);
        }
        db.close();
        return Response.json({ event_id: "$new" });
      },
      { preconnect: globalThis.fetch.preconnect }
    )
  );
  // Its calls answered in this process (no socket): `stop` hands fetch back.
  const server = {
    stop: () => fetched.mockRestore(),
    url: new URL("http://homeserver.test"),
  };
  return { seen, server };
}

function pathAt(
  rooms: Record<string, string> = { "chat-a": ROOM, "chat-b": "!unjoined" },
  status = 200,
  countsEdits = true
) {
  const b = bridge();
  const hs = homeserver(b.file, status, countsEdits);
  const synapse = synapseWith(
    { [ROOM]: FEATURES, "!unjoined": FEATURES },
    [[ROOM, "$mine", 10]],
    {
      joined: [ROOM],
      reactions: [
        { event: "$re0", key: "👍", on: "$mine", redacted: true, room: ROOM },
        { event: "$re1", key: "👍", on: "$mine", room: ROOM },
        // His 😂, made in the network's own app: his login's ghost's.
        {
          event: "$ghostRe",
          key: "😂",
          on: "$mine",
          room: ROOM,
          sender: HIS_GHOST,
        },
        {
          event: "$theirs",
          key: "❤️",
          on: "$mine",
          room: ROOM,
          sender: "@line_u1:life.local",
        },
      ],
    }
  );
  const path = matrixSend("fake", {
    at: {
      bridges: b.bridges,
      confirmMs: 1000,
      homeserver: hs.server.url.origin,
      synapse,
      token: "made-up",
    },
    eventOf: (_chat, id) => (id === "m1" ? "$mine" : undefined),
    ghostOf: (sender) => `@fake_${sender}:life.local`,
    roomOf: (chat) => rooms[chat],
  });
  return { path, ...hs };
}

test("send-path-acts-contract: an edit is one m.replace on his event, confirmed by the bridge; unreact redacts his own reaction of that key; markRead posts his receipt; typing puts his typing", async () => {
  setSystemTime(new Date("2026-12-01T00:05:00Z"));
  const { path, seen, server } = pathAt();
  try {
    expect(path.takes("chat-a")).toMatchObject({
      edit: { maxAgeS: 900, maxCount: 2 },
      readReceipts: true,
      typing: true,
      unsend: {},
    });
    await path.edit?.("chat-a", "m1", "See you at 9");
    await path.unreact?.("chat-a", "m1", "👍");
    await path.unreact?.("chat-a", "m1", "😂");
    await path.markRead?.("chat-a", "m1");
    await path.typing?.("chat-a", true);
  } finally {
    server.stop();
  }
  expect(seen[0]?.path).toStartWith(
    "/_matrix/client/v3/rooms/!r/send/m.room.message/edit-0-$mine-"
  );
  expect(seen.slice(1).map((r) => [r.method, r.path])).toEqual([
    ["PUT", "/_matrix/client/v3/rooms/!r/redact/$re1/undo-$re1"],
    ["PUT", "/_matrix/client/v3/rooms/!r/redact/$ghostRe/undo-$ghostRe"],
    ["POST", "/_matrix/client/v3/rooms/!r/receipt/m.read/$mine"],
    ["PUT", "/_matrix/client/v3/rooms/!r/typing/@owner:life.local"],
  ]);
  expect(JSON.parse(seen[0]?.body ?? "")).toEqual({
    body: "* See you at 9",
    "m.new_content": { body: "See you at 9", msgtype: "m.text" },
    "m.relates_to": { event_id: "$mine", rel_type: "m.replace" },
    msgtype: "m.text",
  });
  expect(JSON.parse(seen[4]?.body ?? "")).toEqual({
    timeout: 15_000,
    typing: true,
  });
});

test("edit refused past edit_max_age; unreact only his own unremoved reaction of that key; a chat with no bridged room is not done", async () => {
  setSystemTime(new Date("2026-12-01T01:00:00Z"));
  const { path, seen, server } = pathAt();
  try {
    await expect(path.edit?.("chat-a", "m1", "late")).rejects.toThrow(
      "not sent: this chat allows editing for 15 minutes after it was sent"
    );
    // His reaction of another key, and someone else's: none of his.
    await expect(path.unreact?.("chat-a", "m1", "❤️")).rejects.toThrow(
      "not done: you have no ❤️ on that message"
    );
    for (const act of [
      () => path.markRead?.("no-portal", "m1"),
      () => path.typing?.("no-portal", true),
      () => path.unreact?.("no-portal", "m1", "👍"),
    ]) {
      await expect(act()).rejects.toThrow(
        "not done: fake has no bridged room for this chat"
      );
    }
    await expect(path.edit?.("no-portal", "m1", "x")).rejects.toThrow(
      "not sent: fake has no bridged room for this chat"
    );
  } finally {
    server.stop();
  }
  expect(seen).toEqual([]);
  // A room his account hasn't joined takes neither his typing nor his receipts.
  expect(path.takes("chat-b")).toMatchObject({
    edit: { maxAgeS: 900, maxCount: 2 },
    readReceipts: false,
    typing: false,
  });
});

test("a refused receipt or typing did nothing: `not done:`; a refused removal of his app's reaction says so", async () => {
  setSystemTime(new Date("2026-12-01T00:05:00Z"));
  const { path, server } = pathAt(undefined, 403);
  try {
    await expect(path.unreact?.("chat-a", "m1", "😂")).rejects.toThrow(
      "not done: your 😂 was made in the chat app itself, and Life may not remove it: remove it there"
    );
    await expect(path.unreact?.("chat-a", "m1", "👍")).rejects.toThrow(
      NOT_DONE_REFUSED
    );
    await expect(path.markRead?.("chat-a", "m1")).rejects.toThrow(
      NOT_DONE_REFUSED
    );
    await expect(path.typing?.("chat-a", false)).rejects.toThrow(NOT_DONE);
  } finally {
    server.stop();
  }
});

test("two edits of one message at the same edit count each reach the homeserver with their own text and txn", async () => {
  setSystemTime(new Date("2026-12-01T00:05:00Z"));
  // The bridge never counts either edit: each ends `may have gone`, and the count stays 0.
  const { path, seen, server } = pathAt(undefined, 200, false);
  try {
    for (const text of ["See you at 9", "See you at 10"]) {
      await expect(path.edit?.("chat-a", "m1", text)).rejects.toThrow(
        "may have gone: the fake bridge didn't confirm the edit"
      );
    }
  } finally {
    server.stop();
  }
  const editBodySchema = z.object({
    "m.new_content": z.object({ body: z.string() }),
  });
  expect(
    seen.map(
      (r) =>
        parseJsonWith(r.body, editBodySchema, "matrix edit body")[
          "m.new_content"
        ].body
    )
  ).toEqual(["See you at 9", "See you at 10"]);
  expect(new Set(seen.map((r) => r.path)).size).toBe(2);
});
