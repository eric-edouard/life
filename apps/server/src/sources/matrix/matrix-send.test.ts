import { Database } from "bun:sqlite";
import { afterAll, expect, test } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { thrownErrorOf } from "../../core/thrown-error";
import { FULL, synapseWith } from "../../test-data/matrix-homeserver-fixture";
import { takesWordsOf } from "../shared/chat-takes";
import { BRIDGES, OWNER } from "./matrix-homeserver";
import { matrixSend } from "./matrix-send";

/** A made-up homeserver: answers a join (or refuses it) and a send, and keeps each request. */
/** A made-up homeserver; its PUT number `refusedPut` (1 the first) is refused with a 400. */
function fakeHomeserver(
  joined = 200,
  uploaded = 200,
  events = ["$ev1"],
  refusedPut = 0
) {
  let puts = 0;
  const seen: {
    auth: string | null;
    body: string;
    method: string;
    path: string;
  }[] = [];
  const server = Bun.serve({
    fetch: async (req) => {
      const path = new URL(req.url).pathname;
      seen.push({
        auth: req.headers.get("authorization"),
        body: await req.text(),
        method: req.method,
        path,
      });
      if (path.endsWith("/media/v3/upload")) {
        return Response.json(
          uploaded === 200
            ? { content_uri: "mxc://life.local/abc" }
            : { errcode: "M_TOO_LARGE" },
          { status: uploaded }
        );
      }
      if (path.includes("/join/")) {
        return Response.json(
          joined === 200 ? { room_id: "!r" } : { errcode: "M_FORBIDDEN" },
          { status: joined }
        );
      }
      puts += 1;
      if (puts === refusedPut) {
        return Response.json({ errcode: "M_FORBIDDEN" }, { status: 400 });
      }
      return Response.json({
        event_id: events[Math.min(puts, events.length) - 1],
      });
    },
    hostname: "127.0.0.1",
    port: 0,
  });
  return { seen, server };
}

/** A made-up bridge's database: the events it says it sent. */
function bridgeWith(
  events: string[],
  bridge = "fake",
  reactions: string[] = []
) {
  const bridges = join(BRIDGES, "..", `send-${crypto.randomUUID()}`);
  mkdirSync(join(bridges, bridge), { recursive: true });
  const db = new Database(join(bridges, bridge, `${bridge}.db`));
  db.run("create table message (mxid text not null)");
  db.run("create table reaction (mxid text not null)");
  for (const e of events) {
    db.run("insert into message (mxid) values (?)", [e]);
  }
  for (const e of reactions) {
    db.run("insert into reaction (mxid) values (?)", [e]);
  }
  db.close();
  return bridges;
}

test("a send joins the room, then puts exactly the text once under its transaction, and returns the event the bridge confirmed", async () => {
  const { seen, server } = fakeHomeserver();
  const at = {
    bridges: bridgeWith(["$ev1"]),
    confirmMs: 1000,
    homeserver: server.url.origin,
    synapse: synapseWith({}, [["!r:life.local", "$ev1", 1234]]),
    token: "made-up",
  };
  const handed: [number, readonly string[] | undefined][] = [];
  try {
    expect(
      await matrixSend("fake", { at, roomOf: (c) => c }).send(
        { chat: "!r:life.local", text: "See you at 8" },
        "dec_000000000001",
        (ids) => {
          handed.push([seen.length, ids]);
        }
      )
    ).toEqual(["fake:!r:life.local/1234"]);
    // Handed once the PUT returned (join and PUT seen), before the bridge's confirmation, with Life's id of its message.
    expect(handed).toEqual([[2, ["fake:!r:life.local/1234"]]]);
    expect(
      matrixSend("fake", { at, roomOf: (c) => c }).limitMs({
        chat: "!r:life.local",
        files: [
          {
            mime: "text/plain",
            name: "a.txt",
            path: "",
            size: 0,
          },
        ],
      })
    ).toBe(2 * 10_000 + 60_000 + 1000);
  } finally {
    await server.stop();
  }
  expect(seen.map((r) => [r.method, r.path])).toEqual([
    ["POST", "/_matrix/client/v3/join/!r%3Alife.local"],
    [
      "PUT",
      "/_matrix/client/v3/rooms/!r%3Alife.local/send/m.room.message/dec_000000000001",
    ],
  ]);
  expect(JSON.parse(seen[1]?.body ?? "")).toEqual({
    body: "See you at 8",
    msgtype: "m.text",
  });
  expect(seen[1]?.auth).toBe("Bearer made-up");
});

const send = (
  at: NonNullable<Parameters<typeof matrixSend>[1]["at"]>,
  txn: string
) =>
  matrixSend("fake", { at, roomOf: (c) => c }).send(
    { chat: "!r:life.local", text: "hi" },
    txn
  );

test("a send says whether anything left: a room it can't join sends nothing, an event the bridge never confirms may have gone", async () => {
  const refused = fakeHomeserver(403);
  const silent = fakeHomeserver();
  const at = { bridges: bridgeWith([]), confirmMs: 500, token: "made-up" };
  try {
    await expect(
      send({ ...at, homeserver: refused.server.url.origin }, "dec_000000000002")
    ).rejects.toThrow("not sent: fake room not joined: 403");
    expect(refused.seen).toHaveLength(1);
    // Handed as the homeserver took it, though the bridge never confirms it.
    let handed = 0;
    await expect(
      matrixSend("fake", {
        at: { ...at, homeserver: silent.server.url.origin },
        roomOf: (c) => c,
      }).send({ chat: "!r:life.local", text: "hi" }, "dec_000000000003", () => {
        handed += 1;
      })
    ).rejects.toThrow("may have gone: the homeserver took it ($ev1)");
    expect(handed).toBe(1);
    await expect(
      send(
        { ...at, homeserver: silent.server.url.origin, token: undefined },
        "dec_000000000004"
      )
    ).rejects.toThrow("not sent");
  } finally {
    await refused.server.stop();
    await silent.server.stop();
  }
});

/** A made-up bridge provisioning API: knows one handle (`+15550100`), answers 404 for any other. */
function fakeProvisioning() {
  const seen: string[] = [];
  const server = Bun.serve({
    fetch: (req) => {
      const { pathname } = new URL(req.url);
      seen.push(`${req.method} ${decodeURIComponent(pathname)}`);
      if (!pathname.endsWith("%2B15550100")) {
        return Response.json({ errcode: "M_NOT_FOUND" }, { status: 404 });
      }
      return Response.json(
        pathname.includes("create_dm")
          ? { dm_room_mxid: "!NewDm0001", id: "15550100", name: "Test Kit" }
          : { id: "15550100", name: "Test Kit" },
        { status: pathname.includes("create_dm") ? 201 : 200 }
      );
    },
    hostname: "127.0.0.1",
    port: 0,
  });
  mkdirSync(join(BRIDGES, "provnet"), { recursive: true });
  writeFileSync(
    join(BRIDGES, "provnet", "config.yaml"),
    `appservice:\n  port: ${server.port}\nprovisioning:\n  shared_secret: s3cret\n`
  );
  return { seen, server };
}

test("a chat the bridge holds no room for opens by its handle: the network says whether it exists, a send opens it first", async () => {
  const { seen, server } = fakeProvisioning();
  const homeserver = fakeHomeserver();
  const handles: Record<string, string> = {
    "kit-chat": "+15550100",
    nobody: "+15550101",
  };
  const handleOf = (c: string) => handles[c];
  const path = matrixSend("provnet", {
    at: {
      bridges: bridgeWith(["$ev1"], "provnet"),
      confirmMs: 1000,
      homeserver: homeserver.server.url.origin,
      synapse: synapseWith({}, [["!NewDm0001", "$ev1", 55]]),
      token: "made-up",
    },
    handleOf,
    roomOf: () => undefined,
  });
  try {
    expect(path.holds(["kit-chat"])).toEqual([]);
    expect(await path.opens?.("kit-chat")).toBe("Test Kit");
    expect(await path.opens?.("nobody")).toBeUndefined();
    expect(await path.opens?.("a-group")).toBeUndefined();
    expect(
      await path.send({ chat: "kit-chat", text: "hi" }, "dec_000000000005")
    ).toEqual(["provnet:kit-chat/55"]);
    expect(homeserver.seen.map((r) => r.path)).toContain(
      "/_matrix/client/v3/rooms/!NewDm0001/send/m.room.message/dec_000000000005"
    );
    await expect(
      path.send({ chat: "nobody", text: "hi" }, "dec_000000000006")
    ).rejects.toThrow("not sent: provnet chat not opened: 404");
    await expect(
      path.send({ chat: "a-group", text: "hi" }, "dec_000000000007")
    ).rejects.toThrow("not sent: provnet holds no room");
  } finally {
    await server.stop();
    await homeserver.server.stop();
    rmSync(join(BRIDGES, "provnet"), { force: true, recursive: true });
  }
  expect(seen.filter((r) => r.includes("create_dm"))).toEqual([
    "POST /_matrix/provision/v3/create_dm/+15550100",
    "POST /_matrix/provision/v3/create_dm/+15550101",
  ]);
});

const FILES = mkdtempSync(join(tmpdir(), "matrix-send-"));
afterAll(() => rmSync(FILES, { recursive: true }));
const file = (text: string, mime = "image/png", name = "menu.png") => {
  const path = join(FILES, crypto.randomUUID());
  writeFileSync(path, text);
  return { mime, name, path, size: Buffer.byteLength(text) };
};
const ROOM_ = "!full";
/** A message id as the archive gives it: the room and the homeserver's number for the event. */
const ref = (stream: number) => `fake:${ROOM_}/${stream}`;

/** A made-up path into `!full` (its features as given), `!bare` (a bridge that states none) and `!none` (no event). */
const pathWith = (
  features: Record<string, object>,
  home?: ReturnType<typeof fakeHomeserver>,
  reactions: string[] = []
) =>
  matrixSend("fake", {
    at: {
      bridges: bridgeWith(["$ev1", "$t1"], "fake", reactions),
      confirmMs: 500,
      homeserver: home?.server.url.origin,
      synapse: synapseWith(features, [
        [ROOM_, "$t1", 7],
        [ROOM_, "$ev1", 101],
      ]),
      token: "made-up",
    },
    ghostOf: (sender) =>
      sender === "ana-h" ? "@fake_ana-h:life.local" : undefined,
    roomOf: (c) => c,
  });

test("a room takes what its features say, and text when they say nothing: a refusal names what it can't take", async () => {
  const path = pathWith({
    "!bare": {},
    "!full": FULL,
    "!noreply": { reaction: 1, reply: 0 },
  });
  // What it takes, as read_chat_history tells the agent drafting, is the same rule.
  expect(path.takes("!full")).toEqual({
    edit: false,
    file: true,
    mentions: true,
    reaction: ["👍", "❤️"],
    readReceipts: false,
    reply: true,
    typing: false,
    unsend: false,
  });
  expect(takesWordsOf(path.takes("!noreply"))).toBe(
    "a draft into this chat takes text, a reaction (an emoji on `onMessage`); nothing else"
  );
  expect(Object.values(path.takes("!none")).some(Boolean)).toBe(false);
  const refusal = (chat: string, over: object) =>
    path.refusal({ chat, text: "hi", ...over });
  expect(await refusal("!none", {})).toBeUndefined();
  expect(await refusal("!none", { onMessage: ref(7) })).toContain(
    "takes text only"
  );
  expect(await refusal("!none", { files: [file("x")] })).toContain(
    "takes text only"
  );
  expect(await refusal("!bare", { onMessage: "fake:!bare/$t1" })).toContain(
    "no replies"
  );
  expect(
    await refusal("!noreply", { onMessage: "fake:!noreply/$t1" })
  ).toContain("no replies");
  expect(
    await refusal("!bare", {
      onMessage: "fake:!bare/$t1",
      reaction: "👍",
      text: undefined,
    })
  ).toContain("no reactions");
  expect(
    await refusal("!bare", { mentions: [{ name: "Ana", sender: "ana-h" }] })
  ).toContain("no mentions");
  expect(await refusal(ROOM_, { onMessage: ref(7) })).toBeUndefined();
  expect(
    await refusal(ROOM_, {
      onMessage: ref(7),
      reaction: "👍",
      text: undefined,
    })
  ).toBeUndefined();
  expect(
    await refusal(ROOM_, {
      onMessage: ref(7),
      reaction: "😀",
      text: undefined,
    })
  ).toContain("only these reactions: 👍 ❤️");
  expect(
    await refusal(ROOM_, { mentions: [{ name: "Ana", sender: "ana-h" }] })
  ).toBeUndefined();
});

test("a file needs its kind among the room's, its type, its size under max_size, and a caption level for words with it", async () => {
  const path = pathWith({ "!full": FULL });
  const refusal = (over: object) => path.refusal({ chat: ROOM_, ...over });
  expect(
    await refusal({ files: [file("x".repeat(1000))], text: "Menu" })
  ).toBeUndefined();
  expect(await refusal({ files: [file("x".repeat(1001))] })).toContain(
    "up to 1 kB"
  );
  expect(await refusal({ files: [file("x", "video/mp4", "a.mp4")] })).toContain(
    "takes no video/mp4 files"
  );
  expect(
    await refusal({ files: [file("x", "application/pdf", "a.pdf")] })
  ).toBeUndefined();
  expect(
    await refusal({
      files: [file("x", "application/pdf", "a.pdf")],
      text: "Menu",
    })
  ).toContain("send the text as its own card");
  // Every file is checked; the caption rule is the first's alone.
  const pdf = file("x", "application/pdf", "a.pdf");
  expect(
    await refusal({ files: [file("x"), pdf], text: "Menu" })
  ).toBeUndefined();
  expect(
    await refusal({ files: [file("x"), file("x".repeat(1001))] })
  ).toContain("up to 1 kB");
});

test("a message or sender the bridge doesn't know is refused: another chat's id, one it never held, a sender with no ghost", async () => {
  const path = pathWith({ "!full": FULL });
  const refusal = (over: object) =>
    path.refusal({ chat: ROOM_, text: "hi", ...over });
  expect(await refusal({ onMessage: "fake:!other/$t1" })).toContain(
    "isn't one this chat's bridge holds"
  );
  expect(await refusal({ onMessage: ref(999) })).toContain(
    "isn't one this chat's bridge holds"
  );
  expect(
    await refusal({ mentions: [{ name: "Cy", sender: "cy-h" }] })
  ).toContain("a sender it can't mention");
});

test("each event goes as its exact body: a reply, a mention (escaped, linked, listed), a file with its caption and without, a reaction", async () => {
  const home = fakeHomeserver();
  const path = pathWith({ "!full": FULL }, home, ["$ev1"]);
  const put = (): Record<string, unknown> => {
    const raw: unknown = JSON.parse(
      home.seen.findLast((r) => r.method === "PUT")?.body ?? "{}"
    );
    return typeof raw === "object" && raw !== null
      ? Object.fromEntries(Object.entries(raw))
      : {};
  };
  try {
    expect(
      await path.send(
        { chat: ROOM_, onMessage: ref(7), text: "Yes" },
        "dec_000000000011"
      )
    ).toEqual([ref(101)]);
    expect(put()).toEqual({
      body: "Yes",
      "m.relates_to": { "m.in_reply_to": { event_id: "$t1" } },
      msgtype: "m.text",
    });
    await path.send(
      {
        chat: ROOM_,
        mentions: [{ name: "Ana", sender: "ana-h" }],
        text: "Hi @Ana <3 & co\nBye",
      },
      "dec_000000000012"
    );
    expect(put()).toEqual({
      body: "Hi @Ana <3 & co\nBye",
      format: "org.matrix.custom.html",
      formatted_body:
        'Hi <a href="https://matrix.to/#/@fake_ana-h:life.local">@Ana</a> &lt;3 &amp; co<br>Bye',
      "m.mentions": { user_ids: ["@fake_ana-h:life.local"] },
      msgtype: "m.text",
    });
    await path.send(
      { chat: ROOM_, files: [file("lunch menu")], text: "The menu" },
      "dec_000000000013"
    );
    const upload = home.seen.findLast((r) =>
      r.path.endsWith("/media/v3/upload")
    );
    expect([upload?.method, upload?.body, upload?.auth]).toEqual([
      "POST",
      "lunch menu",
      "Bearer made-up",
    ]);
    expect(put()).toEqual({
      body: "The menu",
      filename: "menu.png",
      info: { mimetype: "image/png", size: 10 },
      msgtype: "m.image",
      url: "mxc://life.local/abc",
    });
    await path.send(
      { chat: ROOM_, files: [file("lunch menu")] },
      "dec_000000000014"
    );
    expect(put().body).toBe("menu.png");
    // Several files: the text rides on the first, each next goes alone, its own transaction; every event comes back.
    const before = home.seen.length;
    expect(
      await path.send(
        {
          chat: ROOM_,
          files: [
            file("lunch menu"),
            file("the bill", "text/plain", "bill.txt"),
          ],
          onMessage: ref(7),
          text: "The menu",
        },
        "dec_000000000018"
      )
    ).toEqual([ref(101), ref(101)]);
    const puts = home.seen.slice(before).filter((r) => r.method === "PUT");
    expect(puts.map((r) => r.path.split("/").at(-1))).toEqual([
      "dec_000000000018",
      "dec_000000000018.f1",
    ]);
    expect(JSON.parse(puts[0]?.body ?? "")).toMatchObject({
      body: "The menu",
      "m.relates_to": { "m.in_reply_to": { event_id: "$t1" } },
    });
    expect(JSON.parse(puts[1]?.body ?? "")).toEqual({
      body: "bill.txt",
      filename: "bill.txt",
      info: { mimetype: "text/plain", size: 8 },
      msgtype: "m.file",
      url: "mxc://life.local/abc",
    });
    // Both uploads come before the first event.
    expect(
      home.seen.slice(before).map((r) => {
        if (r.method === "PUT") {
          return "put";
        }
        return r.path.endsWith("upload") ? "upload" : "join";
      })
    ).toEqual(["join", "upload", "upload", "put", "put"]);
    // A reaction is its own event type, confirmed by the bridge's own reaction record.
    expect(
      await path.send(
        { chat: ROOM_, onMessage: ref(7), reaction: "👍" },
        "dec_000000000015"
      )
    ).toEqual(["$ev1"]);
    expect(home.seen.at(-1)?.path).toBe(
      "/_matrix/client/v3/rooms/!full/send/m.reaction/dec_000000000015"
    );
    expect(put()).toEqual({
      "m.relates_to": { event_id: "$t1", key: "👍", rel_type: "m.annotation" },
    });
  } finally {
    await home.server.stop();
  }
});

test("a reaction the bridge never recorded may have gone, though a message of that event id exists; a refused upload sent nothing", async () => {
  const home = fakeHomeserver();
  const unconfirmed = pathWith({ "!full": FULL }, home);
  const refused = fakeHomeserver(200, 413);
  const big = pathWith({ "!full": FULL }, refused);
  try {
    await expect(
      unconfirmed.send(
        { chat: ROOM_, onMessage: ref(7), reaction: "👍" },
        "dec_000000000016"
      )
    ).rejects.toThrow("may have gone: the homeserver took it ($ev1)");
    await expect(
      big.send({ chat: ROOM_, files: [file("x")] }, "dec_000000000017")
    ).rejects.toThrow("not sent: the homeserver refused the file: 413");
    expect(refused.seen.some((r) => r.method === "PUT")).toBe(false);
  } finally {
    await home.server.stop();
    await refused.server.stop();
  }
});

test("several parts: each handed with its id as its PUT returns, before the bridge confirms it (regression `draft-shown-twice`); a later part the bridge never confirms may have gone, saying how far it got, never retried", async () => {
  const home = fakeHomeserver(200, 200, ["$ev1", "$ev2"]);
  const handed: [number, readonly string[] | undefined][] = [];
  try {
    await expect(
      pathWith({ "!full": FULL }, home).send(
        { chat: ROOM_, files: [file("a"), file("b")], text: "The menu" },
        "dec_000000000019",
        (ids) => {
          handed.push([home.seen.length, ids]);
        }
      )
    ).rejects.toThrow(
      "may have gone: 1 of its 2 parts were sent, the next may have gone (the homeserver took it ($ev2)"
    );
  } finally {
    await home.server.stop();
  }
  // join, two uploads, then each PUT: handed then, with Life's id of its event (the raw event where the homeserver
  // holds no number for it, as `idOf` gives it).
  expect(handed).toEqual([
    [4, [`fake:${ROOM_}/101`]],
    [5, ["$ev2"]],
  ]);
  expect(home.seen.filter((r) => r.method === "PUT")).toHaveLength(2);
  // Regression case (5 Dec 2026 review): the next refused, Life's ids of the parts that went ride on the error, for his
  // Undo (`unsend` finds no raw Matrix event); none above, where the next may have gone.
  const refused = fakeHomeserver(200, 200, ["$ev1"], 2);
  let e: unknown;
  try {
    e = await pathWith({ "!full": FULL }, refused)
      .send({ chat: ROOM_, files: [file("a"), file("b")] }, "dec_000000000020")
      .catch((error: unknown) => error);
  } finally {
    await refused.server.stop();
  }
  expect(e).toMatchObject({ sentIds: [`fake:${ROOM_}/101`] });
});

test("a bridged message's id is its homeserver number: a reply finds the event through the homeserver, and only one the bridge holds", async () => {
  const path = matrixSend("instagram", {
    at: {
      bridges: bridgeWith(["$held"], "instagram"),
      synapse: synapseWith({ "!AbCd": FULL }, [
        ["!AbCd", "$held", 1234],
        ["!AbCd", "$other", 1235],
      ]),
    },
    roomOf: (c) => c,
  });
  const refusal = (onMessage: string) =>
    path.refusal({ chat: "!AbCd", onMessage, text: "hi" });
  expect(await refusal("instagram:!AbCd/1234")).toBeUndefined();
  const refused = await Promise.all(
    [
      "instagram:!AbCd/1235",
      "instagram:!AbCd/9999",
      "instagram:!AbCd/$held",
      "instagram:!Other/1234",
    ].map(refusal)
  );
  for (const r of refused) {
    expect(r).toContain("isn't one this chat's bridge holds");
  }
});

/** The fake bridge's own config: its bot, and where it answers (nowhere without `port`). */
function fakeBot(port = 1) {
  mkdirSync(join(BRIDGES, "fake"), { recursive: true });
  writeFileSync(
    join(BRIDGES, "fake", "config.yaml"),
    `appservice:\n  bot:\n    username: linebot\n  port: ${port}\nprovisioning:\n  shared_secret: made-up\n`
  );
}

/** A send of one file that states `size`, into `!full`, the bridge's record of it written after `confirmedIn` ms (never without one). */
async function sendSized(
  size: number,
  {
    blockMs,
    confirmedIn,
    notices = [],
    port,
  }: {
    blockMs?: number;
    confirmedIn?: number;
    notices?: Notice[];
    port?: number;
  }
) {
  fakeBot(port);
  const home = fakeHomeserver();
  const bridges = bridgeWith([]);
  const timer =
    confirmedIn === undefined
      ? undefined
      : setTimeout(() => {
          const db = new Database(join(bridges, "fake", "fake.db"));
          db.run("insert into message (mxid) values ('$ev1')");
          db.close();
        }, confirmedIn);
  const path = matrixSend("fake", {
    at: {
      ...(blockMs === undefined ? {} : { blockMs }),
      bridges,
      confirmMs: 500,
      homeserver: home.server.url.origin,
      synapse: synapseWith({ "!full": FULL }, [[ROOM_, "$ev1", 101]], {
        notices,
      }),
      token: "made-up",
    },
    roomOf: (c) => c,
  });
  const started = performance.now();
  try {
    const answer = await path
      .send(
        {
          chat: ROOM_,
          files: [{ ...file("a film", "video/mp4", "film.mp4"), size }],
        },
        "dec_000000000030"
      )
      .catch((e: unknown) => thrownErrorOf(e).message);
    return { answer, ms: performance.now() - started };
  } finally {
    clearTimeout(timer);
    await home.server.stop();
  }
}
type Notice = Parameters<typeof synapseWith>[2] extends
  | { notices?: (infer N)[] }
  | undefined
  ? N
  : never;

test("slow-large-send: a file's confirmation is waited for as long as its size takes on a slow line, and the send's limit counts the same wait", async () => {
  // Confirmed past the wait of a small file, within a large one's.
  expect((await sendSized(1_000_000, { confirmedIn: 1500 })).answer).toEqual([
    ref(101),
  ]);
  expect((await sendSized(10, { confirmedIn: 1500 })).answer).toContain(
    "may have gone"
  );
  const path = matrixSend("fake", { roomOf: (c) => c });
  const limit = (size: number) =>
    path.limitMs({
      chat: ROOM_,
      files: [{ mime: "video/mp4", name: "film.mp4", path: "", size }],
    });
  // The slow line counts once, for the bridge's own upload: the homeserver is on this machine (10 MB/s at worst).
  expect(limit(100_000_000) - limit(0)).toBe(400_000 + 10_000);
});

test("a send the bridge says failed is told at once, whatever the file's size: not sent when it is certain, else may have gone; anyone else's words are not its answer", async () => {
  const notice = (body: string, more: Partial<Notice> = {}): Notice => ({
    body,
    on: "$ev1",
    room: ROOM_,
    ...more,
  });
  const gigabyte = 1_000_000_000;
  const failed = await sendSized(gigabyte, {
    notices: [
      notice("\u26A0\uFE0F Your message was not bridged: media too large"),
    ],
  });
  expect(failed.answer).toBe(
    "not sent: the fake bridge couldn't send it: media too large"
  );
  expect(failed.ms).toBeLessThan(3000);
  const unsure = await sendSized(gigabyte, {
    notices: [
      notice("\u26A0\uFE0F Your message may not have been bridged: timed out"),
    ],
  });
  expect(unsure.answer).toContain("may have gone: the fake bridge");
  // Another message's failure, a plain message quoting it, his own words: the bridge still confirms it.
  const words = "\u26A0\uFE0F Your message was not bridged: no";
  const others = await sendSized(gigabyte, {
    confirmedIn: 700,
    notices: [
      notice(words, { on: "$other" }),
      notice(words, { msgtype: "m.text" }),
      notice(words, { sender: OWNER }),
      // A contact's forged ones: the bridge's own bot alone answers for it.
      notice(words, { sender: "@fake_ana:life.local" }),
      notice("no", {
        sender: "@fake_ana:life.local",
        status: "FAIL_PERMANENT",
      }),
      notice("no", { on: "$other", status: "FAIL_PERMANENT" }),
      notice("", { status: "PENDING" }),
      notice("Call ended"),
    ],
  });
  expect(others.answer).toEqual([ref(101)]);
});

test("silent-bridge-failure: a failed status with no notice may have gone, at once; with its notice, the notice's words", async () => {
  const failed = (status: string): Notice => ({
    body: "failed to reach Telegram",
    on: "$ev1",
    room: ROOM_,
    status,
  });
  for (const status of ["FAIL_RETRIABLE", "FAIL_PERMANENT"]) {
    const silent = await sendSized(1_000_000_000, {
      notices: [failed(status)],
    });
    expect(silent.answer).toBe(
      "may have gone: the fake bridge says it failed (failed to reach Telegram): read the chat"
    );
    expect(silent.ms).toBeLessThan(3000);
  }
  const said = await sendSized(1_000_000_000, {
    notices: [
      failed("FAIL_PERMANENT"),
      {
        body: "\u26A0\uFE0F Your message was not bridged: media too large",
        on: "$ev1",
        room: ROOM_,
      },
    ],
  });
  expect(said.answer).toContain("not sent: the fake bridge");
});

test("stopped-bridge-ends-the-wait: a bridge that stays stopped or signed out ends a large send's wait; one that comes back, or says it fails only once, does not", async () => {
  // Nothing answers for the bridge.
  const stopped = await sendSized(1_000_000_000, { blockMs: 100 });
  expect(stopped.answer).toContain("may have gone");
  expect(stopped.answer).toContain("fake isn't connected right now");
  expect(stopped.ms).toBeLessThan(20_000);
  let asked = 0;
  let states: string[] = [];
  const bridge = Bun.serve({
    fetch: () => {
      asked += 1;
      return Response.json({
        logins: [
          { state: { state_event: states[asked - 1] ?? states.at(-1) } },
        ],
      });
    },
    hostname: "127.0.0.1",
    port: 0,
  });
  try {
    states = ["BAD_CREDENTIALS"];
    const signedOut = await sendSized(1_000_000_000, {
      blockMs: 100,
      port: bridge.port,
    });
    expect(signedOut.answer).toContain("fake bridge BAD_CREDENTIALS");
    asked = 0;
    states = ["UNKNOWN_ERROR", "UNKNOWN_ERROR", "CONNECTED"];
    const back = await sendSized(1_000_000_000, {
      blockMs: 100,
      confirmedIn: 3500,
      port: bridge.port,
    });
    expect(back.answer).toEqual([ref(101)]);
    expect(asked).toBeGreaterThan(3);
  } finally {
    await bridge.stop(true);
  }
}, 30_000); // three real waits: seconds more on a busy machine

test("a large file goes to the homeserver from disk, whole, never held in memory", async () => {
  const size = 300_000_000;
  const path = join(FILES, "film.mp4");
  writeFileSync(path, "");
  truncateSync(path, size);
  let got = 0;
  const lengths: (string | null)[] = [];
  const server = Bun.serve({
    fetch: async (req) => {
      const { pathname } = new URL(req.url);
      if (pathname.endsWith("/upload")) {
        lengths.push(req.headers.get("content-length"));
        for await (const chunk of req.body ?? []) {
          got += chunk.length;
        }
        return Response.json({ content_uri: "mxc://life.local/film" });
      }
      return Response.json({ event_id: "$ev1", room_id: "!full" });
    },
    hostname: "127.0.0.1",
    maxRequestBodySize: 2 * size,
    port: 0,
  });
  let peak = 0;
  Bun.gc(true);
  const before = process.memoryUsage().rss;
  const timer = setInterval(() => {
    peak = Math.max(peak, process.memoryUsage().rss - before);
  }, 5);
  try {
    await matrixSend("fake", {
      at: {
        bridges: bridgeWith(["$ev1"]),
        homeserver: server.url.origin,
        synapse: synapseWith({ "!full": FULL }, [[ROOM_, "$ev1", 101]]),
        token: "made-up",
      },
      roomOf: (c) => c,
    }).send(
      { chat: ROOM_, files: [{ mime: "video/mp4", name: "f", path, size }] },
      "dec_000000000031"
    );
  } finally {
    clearInterval(timer);
    await server.stop();
  }
  expect(got).toBe(size);
  expect(lengths).toEqual([String(size)]);
  expect(peak).toBeLessThan(size / 2);
});

test("matrix-send formatting: sends formatted captions, edits with capability intersection, and reports emitted wire bodies", async () => {
  const home = fakeHomeserver();
  const waFeatures = {
    ...FULL,
    edit: 2,
    formatting: {
      blockquote: 2,
      bold: 2,
      code_block: 2,
      headers: 1,
      inline_code: 2,
      inline_link: 1,
      italic: 2,
      ordered_list: 2,
      strikethrough: 2,
      unordered_list: 2,
      user_link: 2,
    },
  };
  const bridge = bridgeWith(["$ev1", "$t1"], "whatsapp");
  const bridgeDb = new Database(join(bridge, "whatsapp", "whatsapp.db"));
  bridgeDb.run("alter table message add column edit_count integer default 0");
  bridgeDb.close();
  const synapse = synapseWith({ "!full": waFeatures }, [
    [ROOM_, "$t1", 7],
    [ROOM_, "$ev1", 101],
  ]);
  const path = matrixSend("whatsapp", {
    at: {
      bridges: bridge,
      confirmMs: 1000,
      homeserver: home.server.url.origin,
      synapse,
      token: "made-up",
    },
    eventOf: (chat, id) =>
      chat === ROOM_ && id === ref(7) ? "$t1" : undefined,
    roomOf: (c) => (c === ROOM_ ? ROOM_ : undefined),
  });
  const bodies: string[] = [];
  try {
    // Formatted caption on a file
    await path.send(
      {
        chat: ROOM_,
        files: [file("pic")],
        formatting: ["bold", "italic"],
        preserveLiteral: false,
        text: "**Lunch** _special_",
      },
      "dec_fmt_1",
      undefined,
      (b) => {
        bodies.push(b);
      }
    );
    const parsePut = (): Record<string, unknown> => {
      const raw: unknown = JSON.parse(
        home.seen.findLast((r) => r.method === "PUT")?.body ?? "{}"
      );
      return typeof raw === "object" && raw !== null
        ? Object.fromEntries(Object.entries(raw))
        : {};
    };
    const captionPut = parsePut();
    expect(captionPut.body).toBe("*Lunch* _special_");
    expect(captionPut.format).toBe("org.matrix.custom.html");
    expect(captionPut.formatted_body).toBe(
      "<strong>Lunch</strong> <em>special</em>"
    );
    expect(bodies).toEqual(["*Lunch* _special_"]);

    // Formatted edit (m.replace) with narrowed approved formatting (bold only, italic omitted)
    const editBodies: string[] = [];
    await path
      .edit?.(ROOM_, ref(7), "**Updated** _plain_", {
        formatting: ["bold"],
        onBody: (b) => {
          editBodies.push(b);
        },
        preserveLiteral: false,
      })
      .catch(() => undefined);
    const editPut = parsePut();
    expect(editPut.body).toBe("* *Updated* plain");
    expect(editPut.formatted_body).toBe("* <strong>Updated</strong> plain");
    expect(editPut["m.new_content"]).toEqual({
      body: "*Updated* plain",
      format: "org.matrix.custom.html",
      formatted_body: "<strong>Updated</strong> plain",
      msgtype: "m.text",
    });
    expect(editBodies).toEqual(["*Updated* plain"]);
  } finally {
    await home.server.stop();
  }
});
