import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { clock } from "../../core/clock";
import {
  isAutomationStaleOf,
  provenActsOf,
  readImessageAutomation,
  writeImessageAutomation,
} from "../../core/imessage-automation";
import { toAppleNs } from "./imessage";
import { messagesAppSend, readImessageTyping } from "./imessage-app";
import { proveAutomation } from "./imessage-automation-proof";

const GOOD = { code: 0, killed: null, stderr: "" };
const dbs: Database[] = [];

afterEach(() => {
  while (dbs.length > 0) {
    dbs.pop()?.close();
  }
});

/** A chat.db of made-up chats: two services share the handle +15550100, and the SMS one has the newer message. */
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "imessage-app-"));
  const path = join(dir, "chat.db");
  const db = new Database(path);
  dbs.push(db);
  db.run(`create table message (ROWID integer primary key, guid text, date integer, is_from_me integer, text text,
    attributedBody blob, error integer default 0, is_sent integer default 0)`);
  db.run(
    "create table chat (ROWID integer primary key, guid text, chat_identifier text, service_name text)"
  );
  db.run(
    "create table chat_message_join (chat_id integer, message_id integer)"
  );
  db.run(
    "create table attachment (ROWID integer primary key, transfer_name text)"
  );
  db.run(
    "create table message_attachment_join (message_id integer, attachment_id integer)"
  );
  db.run("insert into chat values (1, 'SMS;-;+15550100', '+15550100', 'SMS')");
  db.run(
    "insert into chat values (2, 'iMessage;-;+15550100', '+15550100', 'iMessage')"
  );
  db.run("insert into chat values (3, null, 'ana@example.com', 'iMessage')");
  db.run("insert into chat values (4, 'SMS;-;+15550101', '+15550101', 'SMS')");
  const old = toAppleNs(new Date("2026-01-01T00:00:00Z"));
  db.run("insert into message values (1, 'old-sms', ?, 0, 'hi', null, 0, 1)", [
    old + 5n,
  ]);
  db.run("insert into message values (2, 'old-im', ?, 1, 'ok', null, 0, 1)", [
    old,
  ]);
  db.run("insert into message values (3, 'old-sms2', ?, 0, 'yo', null, 0, 1)", [
    old,
  ]);
  db.run("insert into chat_message_join values (1, 1), (2, 2), (4, 3)");
  return { db, dir, path };
}

/** Messages as the test plays it: after osascript runs, the row it would have written appears in chat 2. */
function messages(
  f: ReturnType<typeof fixture>,
  row?: {
    error?: number;
    file?: string;
    // What Messages does a moment later: it marks the row sent, or sets an error.
    later?: { error?: number; sent?: number };
    sent?: number;
    text?: string;
  }
) {
  const calls: string[][] = [];
  const run = (cmd: string[]) => {
    calls.push(cmd);
    if (row) {
      const id = 10 + calls.length;
      f.db.run("insert into message values (?, ?, ?, 1, ?, null, ?, ?)", [
        id,
        `new-${id}`,
        toAppleNs(new Date(clock().getTime() + 1000)),
        row.text ?? "",
        row.error ?? 0,
        row.sent ?? 1,
      ]);
      if (row.later) {
        const { later } = row;
        setTimeout(() => {
          f.db.run(
            "update message set error = ?, is_sent = ? where ROWID = ?",
            [later.error ?? 0, later.sent ?? 0, id]
          );
        }, 60);
      }
      f.db.run("insert into chat_message_join values (2, ?)", [id]);
      if (row.file !== undefined && row.file !== "") {
        f.db.run("insert into attachment values (?, ?)", [id, row.file]);
        f.db.run("insert into message_attachment_join values (?, ?)", [id, id]);
      }
    }
    return Promise.resolve(GOOD);
  };
  return { calls, run };
}

const path = (
  f: ReturnType<typeof fixture>,
  run: ReturnType<typeof messages>["run"],
  staging?: string
) => messagesAppSend({ confirmMs: 400, db: f.path, pollMs: 20, run, staging });

test("holds: only chats with a guid; block: readable chat.db", async () => {
  const f = fixture();
  const p = path(f, messages(f).run);
  expect(p.holds(["+15550100", "ana@example.com", "+15550199"])).toEqual([
    "+15550100",
  ]);
  expect(await p.block()).toBeUndefined();
  expect(
    await messagesAppSend({ db: join(f.dir, "none.db") }).block()
  ).toContain("Full Disk Access");
});

test("a chat's people are its handles, each address once whatever its service, and him", () => {
  const f = fixture();
  f.db.run(
    "create table handle (ROWID integer primary key, id text, service text)"
  );
  f.db.run(
    "create table chat_handle_join (chat_id integer, handle_id integer)"
  );
  f.db.run(
    "insert into chat values (5, 'iMessage;+;chat1', 'chat1', 'iMessage')"
  );
  f.db.run(
    "insert into handle values (1, '+15550100', 'iMessage'), (2, '+15550100', 'SMS'), (3, 'ana@example.com', 'iMessage')"
  );
  f.db.run(
    "insert into chat_handle_join values (5, 1), (5, 2), (5, 3), (2, 1)"
  );
  const p = messagesAppSend({ db: f.path });
  expect(p.people?.("chat1")).toBe(3);
  expect(p.people?.("+15550100")).toBe(2);
});

test("text goes into the newest chat of a handle, as argv only, and the matching row confirms", async () => {
  const f = fixture();
  const m = messages(f, { text: 'say "hi"; rm -rf /' });
  const handed: unknown[] = [];
  const id = await path(f, m.run).send(
    { chat: "+15550100", text: 'say "hi"; rm -rf /' },
    "t",
    (ids) => {
      handed.push(ids);
    }
  );
  expect(id).toEqual(["imessage:new-11"]);
  // Once after osascript exited 0, then once with its id, as its row shows.
  expect(handed).toEqual([undefined, ["imessage:new-11"]]);
  expect(m.calls[0]?.slice(-2)).toEqual([
    "iMessage;-;+15550100",
    'say "hi"; rm -rf /',
  ]);
  expect(m.calls[0]?.[0]).toBe("osascript");
});

// 19 Nov 2026: the text went into the SMS chat of a handle because that chat had the newest message.
/** Messages with no chat for a new handle: it makes the chat with the first message, then writes each row in it. */
function newChat(f: ReturnType<typeof fixture>, error = 0) {
  const calls: string[][] = [];
  const run = (cmd: string[]) => {
    calls.push(cmd);
    const id = 20 + calls.length;
    const [to = "", what = ""] = cmd.slice(-2);
    if (calls.length === 1) {
      f.db.run("insert into chat values (9, ?, ?, 'iMessage')", [
        `iMessage;-;${to}`,
        to,
      ]);
    }
    f.db.run("insert into message values (?, ?, ?, 1, ?, null, ?, ?)", [
      id,
      `new-${id}`,
      toAppleNs(new Date(clock().getTime() + 1000)),
      what,
      error,
      error ? 0 : 1,
    ]);
    f.db.run("insert into chat_message_join values (9, ?)", [id]);
    if (what.startsWith("/")) {
      f.db.run("insert into attachment values (?, ?)", [id, "plan.pdf"]);
      f.db.run("insert into message_attachment_join values (?, ?)", [id, id]);
    }
    return Promise.resolve(GOOD);
  };
  return { calls, run };
}

test("a first iMessage: only a full number or a lower-case address opens, it goes to that handle by iMessage alone, and the chat Messages makes confirms it", async () => {
  const f = fixture();
  const m = newChat(f);
  const p = path(f, m.run, join(f.dir, "staging"));
  expect(await p.opens?.("+15550177")).toBe("+15550177");
  expect(await p.opens?.("new@example.com")).toBe("new@example.com");
  for (const no of [
    "+1 555 0177",
    "15550177",
    "New@example.com",
    "Nina",
    "chat123",
    '+15550177" of x',
  ]) {
    expect(await p.opens?.(no)).toBeUndefined();
  }
  // An old thread by SMS alone would take it by SMS: it opens nothing. One that is iMessage too opens.
  expect(await p.opens?.("+15550101")).toBeUndefined();
  expect(await p.opens?.("+15550100")).toBe("+15550100");
  const file = join(f.dir, "plan.pdf");
  writeFileSync(file, "pdf");
  expect(
    await p.send(
      {
        chat: "+15550177",
        files: [
          { mime: "application/pdf", name: "plan.pdf", path: file, size: 3 },
        ],
        text: "here",
      },
      "t"
    )
  ).toEqual(["imessage:new-21", "imessage:new-22"]);
  // The first part goes to the handle, the next into the chat it made; the handle is never part of the script.
  expect(m.calls.map((c) => c[4])).toEqual([
    'tell application "Messages" to send (POSIX file t) to participant g of (1st account whose service type = iMessage)',
    'tell application "Messages" to send t to chat id g',
  ]);
  expect(m.calls.map((c) => c.at(-2))).toEqual([
    "+15550177",
    "iMessage;-;+15550177",
  ]);
});

test("a first iMessage to a number not on iMessage is not sent; one whose chat never shows may have gone; a name is never handed over", async () => {
  const f = fixture();
  await expect(
    path(f, newChat(f, 22).run).send({ chat: "+15550178", text: "hi" }, "t")
  ).rejects.toThrow("not sent: Messages reports error 22");
  const g = fixture();
  const m = messages(g);
  await expect(
    path(g, m.run).send({ chat: "+15550179", text: "hi" }, "t")
  ).rejects.toThrow("may have gone");
  expect(m.calls).toHaveLength(1);
  await expect(
    path(g, m.run).send({ chat: "Nina", text: "hi" }, "t")
  ).rejects.toThrow("not sent: Messages holds no chat");
  expect(m.calls).toHaveLength(1);
});

test("a handle's iMessage chat is chosen over its SMS one, though the SMS chat is newer; a handle with SMS only still sends, by SMS", async () => {
  const f = fixture();
  const m = messages(f, { text: "hi" });
  await path(f, m.run).send({ chat: "+15550100", text: "hi" }, "t");
  expect(m.calls[0]?.slice(-2)).toEqual(["iMessage;-;+15550100", "hi"]);
  const sms = messages(f);
  await expect(
    path(f, sms.run).send({ chat: "+15550101", text: "hi" }, "t")
  ).rejects.toThrow("may have gone");
  expect(sms.calls[0]?.slice(-2)).toEqual(["SMS;-;+15550101", "hi"]);
});

test("its limit counts one hand-over per tell, and the confirmations", () => {
  const f = fixture();
  const p = path(f, messages(f, {}).run);
  const text = p.limitMs({ chat: "+15550100", text: "hi" });
  const both = p.limitMs({
    chat: "+15550100",
    files: [{ mime: "text/plain", name: "a.txt", path: "", size: 0 }],
    text: "hi",
  });
  expect(both).toBeGreaterThan(text);
  expect(text).toBeGreaterThan(0);
});

test("a row of mine with other text does not confirm; none in time may have gone", async () => {
  const f = fixture();
  await expect(
    path(f, messages(f, { text: "something else" }).run).send(
      { chat: "+15550100", text: "hello" },
      "t"
    )
  ).rejects.toThrow("may have gone");
  await expect(
    path(f, messages(f).run).send({ chat: "+15550100", text: "hello" }, "t")
  ).rejects.toThrow("may have gone");
});

test("an error row is not sent", async () => {
  const f = fixture();
  await expect(
    path(f, messages(f, { error: 22, text: "hello" }).run).send(
      { chat: "+15550100", text: "hello" },
      "t"
    )
  ).rejects.toThrow("not sent: Messages reports error 22");
});

/** A made-up picture in `dir`: its path. */
function pictureIn(dir: string) {
  const at = join(dir, "picture");
  writeFileSync(at, new Uint8Array([1, 2]));
  return at;
}

test("slow-large-send: Messages marking a large file sent long after a small one's wait confirms it, and the limit counts that wait", async () => {
  const sendOf = (size: number) => {
    const f = fixture();
    const m = messages(f, { file: "a.png", sent: 0 });
    const run = (cmd: string[]) => {
      setTimeout(() => {
        f.db.run("update message set is_sent = 1");
      }, 1800);
      return m.run(cmd);
    };
    const p = path(f, run, join(f.dir, "s"));
    const d = {
      chat: "+15550100",
      files: [
        { mime: "image/png", name: "a.png", path: pictureIn(f.dir), size },
      ],
    };
    const handed: unknown[] = [];
    const sent = p.send(d, "t", (ids, isLast) => {
      handed.push([ids, isLast]);
    });
    return { handed, limit: p.limitMs(d), sent };
  };
  const small = sendOf(2);
  await expect(small.sent).rejects.toThrow("may have gone");
  const large = sendOf(1_000_002);
  await expect(large.sent).resolves.toEqual(["imessage:new-11"]);
  expect(large.limit - small.limit).toBe(4000);
  // Its id is told once, as Messages writes its row, before it is sent: this one never was in time.
  expect(small.handed).toEqual([
    [undefined, undefined],
    [["imessage:new-11"], true],
  ]);
});

test("a file is staged, sent first, confirmed by its name, and removed; then the text", async () => {
  const f = fixture();
  const staging = join(f.dir, "staging");
  const seen: string[] = [];
  const m = messages(f, { file: "a.png", text: "caption" });
  const run = (cmd: string[]) => {
    // The staged file is there while Messages reads it.
    seen.push(existsSync(cmd.at(-1) ?? "") ? "there" : "missing");
    return m.run(cmd);
  };
  // The second call's row has the text, not a file: play both rows from one stub.
  const p = path(f, run, staging);
  await expect(
    p.send(
      {
        chat: "+15550100",
        files: [
          {
            mime: "image/png",
            name: "a.png",
            path: pictureIn(f.dir),
            size: 2,
          },
        ],
        text: "caption",
      },
      "t"
    )
  ).resolves.toEqual(["imessage:new-11", "imessage:new-11"]);
  expect(seen[0]).toBe("there");
  expect(m.calls).toHaveLength(2);
  expect(m.calls[0]?.[4]).toContain("POSIX file");
  expect(readdirSync(staging)).toEqual([]);
});

test("a reply, a reaction and mentions are refused; an osascript error cannot prove nothing went", async () => {
  const f = fixture();
  const p = path(f, () =>
    Promise.resolve({
      code: 1,
      killed: null,
      stderr: "Not authorized (-1743)",
    })
  );
  const refused = await Promise.all(
    [
      { chat: "+15550100", onMessage: "imessage:g", text: "x" },
      { chat: "+15550100", onMessage: "imessage:g", reaction: "👍" },
      {
        chat: "+15550100",
        mentions: [{ name: "Ana", sender: "ana@example.com" }],
        text: "@Ana",
      },
    ].map((d) => p.refusal(d))
  );
  expect(refused).toEqual([
    "this chat takes no replies",
    "this chat takes no reactions",
    "this chat takes no mentions",
  ]);
  expect(await p.refusal({ chat: "+15550100", text: "x" })).toBeUndefined();
  await expect(
    p.send({ chat: "+15550100", text: "x" }, "t")
  ).rejects.toMatchObject({
    kind: "may_have_gone",
    message: "may have gone: Messages didn't answer: read the chat",
  });
});

test("a failed check before sending keeps the draft open without permission advice", async () => {
  const f = fixture();
  const calls: string[][] = [];
  const p = messagesAppSend({
    db: f.path,
    run: (cmd) => {
      calls.push(cmd);
      return Promise.resolve({ ...GOOD, stdout: "preparation_failed\n" });
    },
  });
  const result = p.send({ chat: "+15550100", text: "test" }, "t");
  await expect(result).rejects.toMatchObject({
    kind: "not_sent",
    message: "not sent: Messages didn't answer",
  });
  await expect(result).rejects.not.toHaveProperty(
    "reason",
    "messages_automation"
  );
  expect(calls).toHaveLength(1);
  expect(calls[0]?.[2]).toContain('return "preparation_failed"');
});

test("only a refusal before sending offers Automation access for Messages", async () => {
  for (const [result, denied] of [
    [{ ...GOOD, stdout: "automation_refused\n" }, true],
    [{ ...GOOD, stdout: "automation_refused", code: 1 }, false],
    [{ ...GOOD, stdout: "automation_refused", killed: "SIGTERM" }, false],
    [{ ...GOOD, stderr: "Not authorized (-1743)", stdout: "", code: 1 }, false],
  ] as const) {
    const f = fixture();
    const calls: string[][] = [];
    const p = messagesAppSend({
      db: f.path,
      run: (cmd) => {
        calls.push(cmd);
        return Promise.resolve(result);
      },
    });
    let handed = 0;
    const d = { chat: "+15550100", text: "x" };
    expect(await p.refusal(d)).toBeUndefined();
    expect(calls).toEqual([]);
    await expect(
      p.send(d, "t", () => {
        handed += 1;
      })
    ).rejects.toMatchObject(
      denied
        ? {
            kind: "not_sent",
            message:
              "not sent: Life isn’t allowed to use Messages on your computer",
            reason: "messages_automation",
          }
        : { kind: "may_have_gone" }
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]?.[2]).toContain(
      'if n is -1743 then return "automation_refused"'
    );
    expect(calls[0]?.[4]).toContain("to send t");
    expect(handed).toBe(0);
  }
});

test("when chat id returns chat_not_found (-1728), a 1:1 iMessage handle falls back to participant and confirms across guids; SMS-only, group, and signed-out iMessage fail cleanly with plain words", async () => {
  // 1:1 handle whose chat.db row is `any;-;+15550188` (iMessage): Messages refuses `chat id g`,
  // fallback sends via `participant g of (1st account whose service type = iMessage)` and Messages writes to `iMessage;-;+15550188`.
  const f = fixture();
  f.db.run(
    "insert into chat values (6, 'any;-;+15550188', '+15550188', 'iMessage')"
  );
  const calls: string[][] = [];
  const p = path(f, (cmd) => {
    calls.push(cmd);
    if (calls.length === 1) {
      return Promise.resolve({ ...GOOD, stdout: "chat_not_found\n" });
    }
    f.db.run(
      "insert into chat values (7, 'iMessage;-;+15550188', '+15550188', 'iMessage')"
    );
    f.db.run(
      "insert into message values (50, 'new-50', ?, 1, 'daily line', null, 0, 1)",
      [toAppleNs(new Date(clock().getTime() + 1000))]
    );
    f.db.run("insert into chat_message_join values (7, 50)");
    return Promise.resolve({ ...GOOD, stdout: "handed\n" });
  });
  await expect(
    p.send({ chat: "+15550188", text: "daily line" }, "t")
  ).resolves.toEqual(["imessage:new-50"]);
  expect(calls).toHaveLength(2);
  expect(calls[0]?.[2]).toContain('if n is -1728 then return "chat_not_found"');
  expect(calls[0]?.slice(-2)).toEqual(["any;-;+15550188", "daily line"]);
  expect(calls[1]?.[4]).toContain(
    "participant g of (1st account whose service type = iMessage)"
  );
  expect(calls[1]?.slice(-2)).toEqual(["+15550188", "daily line"]);

  // SMS-only chat (+15550101): must NOT fall back to iMessage; plain-English notSent and handed = 0.
  const smsCalls: string[][] = [];
  let smsHanded = 0;
  const smsPath = path(f, (cmd) => {
    smsCalls.push(cmd);
    return Promise.resolve({ ...GOOD, stdout: "chat_not_found\n" });
  });
  await expect(
    smsPath.send({ chat: "+15550101", text: "hi" }, "t", () => {
      smsHanded += 1;
    })
  ).rejects.toMatchObject({
    kind: "not_sent",
    message:
      "not sent: Messages couldn't find this chat on your Mac. Open the conversation in Messages and try again.",
  });
  expect(smsCalls).toHaveLength(1);
  expect(smsHanded).toBe(0);

  // Group chat: must NOT fall back; plain-English notSent.
  f.db.run(
    "insert into chat values (8, 'iMessage;+;chat99', 'chat99', 'iMessage')"
  );
  const groupCalls: string[][] = [];
  const groupPath = path(f, (cmd) => {
    groupCalls.push(cmd);
    return Promise.resolve({ ...GOOD, stdout: "chat_not_found\n" });
  });
  await expect(
    groupPath.send({ chat: "chat99", text: "hi" }, "t")
  ).rejects.toMatchObject({
    kind: "not_sent",
    message:
      "not sent: Messages couldn't find this chat on your Mac. Open the conversation in Messages and try again.",
  });
  expect(groupCalls).toHaveLength(1);

  // Signed-out iMessage on fallback: plain-English notSent and handed = 0.
  const unavailCalls: string[][] = [];
  let unavailHanded = 0;
  const unavailPath = path(f, (cmd) => {
    unavailCalls.push(cmd);
    return Promise.resolve({
      ...GOOD,
      stdout:
        unavailCalls.length === 1
          ? "chat_not_found\n"
          : "imessage_unavailable\n",
    });
  });
  await expect(
    unavailPath.send({ chat: "+15550188", text: "hi" }, "t", () => {
      unavailHanded += 1;
    })
  ).rejects.toMatchObject({
    kind: "not_sent",
    message:
      "not sent: iMessage isn't signed in in Messages on your Mac. Sign in to Messages and try again.",
  });
  expect(unavailCalls).toHaveLength(2);
  expect(unavailHanded).toBe(0);
});

test("a row not yet sent waits: then sent confirms, then an error is not sent, never marked may have gone", async () => {
  const f = fixture();
  const d = { chat: "+15550100", text: "hello" };
  await expect(
    path(
      f,
      messages(f, { later: { sent: 1 }, sent: 0, text: "hello" }).run
    ).send(d, "t")
  ).resolves.toEqual(["imessage:new-11"]);
  const g = fixture();
  await expect(
    path(
      g,
      messages(g, { later: { error: 5 }, sent: 0, text: "hello" }).run
    ).send(d, "t")
  ).rejects.toThrow("not sent: Messages reports error 5");
  const h = fixture();
  await expect(
    path(h, messages(h, { sent: 0, text: "hello" }).run).send(d, "t")
  ).rejects.toThrow("may have gone");
});

test("after a file, a failed text says how many parts went, and that the next was not sent, or may have gone", async () => {
  const f = fixture();
  const file = {
    mime: "image/png",
    name: "a.png",
    path: pictureIn(f.dir),
    size: 2,
  };
  const d = { chat: "+15550100", files: [file], text: "hello" };
  const row = { error: 0, file: "a.png", text: "" };
  const m = messages(f, row);
  const failing = (cmd: string[]) => {
    if (m.calls.length === 1) {
      row.text = "hello";
      row.error = 22;
    }
    return m.run(cmd);
  };
  await expect(path(f, failing, join(f.dir, "s")).send(d, "t")).rejects.toThrow(
    "1 of its 2 parts were sent, the next was not sent"
  );
  const g = fixture();
  const k = messages(g, { file: "a.png", text: "" });
  const silent = (cmd: string[]) =>
    k.calls.length === 0 ? k.run(cmd) : Promise.resolve({ ...GOOD, code: 0 });
  await expect(path(g, silent, join(g.dir, "s")).send(d, "t")).rejects.toThrow(
    "1 of its 2 parts were sent, the next may have gone"
  );
});

/**
 * Messages as iMessage automation plays it, over `fixture()` widened to the columns automation reads: Messages is in
 * front when `inFront`; each `imessage-cli` act writes the row Messages would (a tapback, a reply, an edit, an unsend,
 * a read), and osascript a sent row; every call recorded.
 */
function automated(f: ReturnType<typeof fixture>, inFront = false) {
  for (const c of [
    "associated_message_guid text",
    "associated_message_type integer default 0",
    "thread_originator_guid text",
    "date_edited integer default 0",
    "date_retracted integer default 0",
    "is_read integer default 1",
    "message_summary_info blob",
  ]) {
    f.db.run(`alter table message add column ${c}`);
  }
  f.db.run("alter table chat add column style integer default 45");
  const calls: string[][] = [];
  let n = 100;
  const row = (
    chat: number,
    text: string,
    more: Record<string, string> = {}
  ) => {
    n += 1;
    const guid = `row-${n}`;
    f.db.run(
      `insert into message (ROWID, guid, date, is_from_me, text, is_sent${Object.keys(
        more
      )
        .map((k) => `, ${k}`)
        .join("")})
       values (?, ?, ?, 1, ?, 1${Object.keys(more)
         .map(() => ", ?")
         .join("")})`,
      [
        n,
        guid,
        toAppleNs(new Date(clock().getTime() + 1000)),
        text,
        ...Object.values(more),
      ]
    );
    f.db.run("insert into chat_message_join values (?, ?)", [chat, n]);
    return guid;
  };
  const chatOf = (guid: string) =>
    f.db
      .query<{ id: number }, [string]>(
        "select ROWID as id from chat where guid = ?"
      )
      .get(guid)?.id ?? 0;
  const run = (cmd: string[], stdin?: string) => {
    calls.push(stdin === undefined ? cmd : [...cmd, `<${stdin}`]);
    const [program] = cmd;
    if (program === "/bin/sh") {
      return Promise.resolve({
        ...GOOD,
        stdout: `bundleID=${inFront ? '"com.apple.MobileSMS"' : '"com.example.other"'}`,
      });
    }
    if (program === "pbpaste") {
      return Promise.resolve({ ...GOOD, stdout: "his clipboard" });
    }
    if (program === "osascript") {
      const [guid = "", text = ""] = cmd.slice(-2);
      row(chatOf(guid), text);
    }
    if (program === "imessage-cli") {
      const [verb = "", chat = "", target = "", last = ""] = cmd.slice(5);
      const c = chat ? chatOf(chat) : 0;
      if (verb === "react" || verb === "unreact") {
        row(c, `Liked "${target}"`, {
          associated_message_guid: `p:0/${target}`,
          associated_message_type: verb === "react" ? "2000" : "3000",
        });
      } else if (verb === "reply") {
        row(c, last, { thread_originator_guid: target });
      } else if (verb === "edit") {
        f.db.run(
          "update message set date_edited = 1, text = ? where guid = ?",
          [last, target]
        );
      } else if (verb === "undo-send") {
        f.db.run(
          "update message set date_retracted = 1, text = '' where guid = ?",
          [target]
        );
      } else if (verb === "activity-status") {
        return Promise.resolve({
          ...GOOD,
          stdout: '[00001] ok activity-status\n{"activityType": "typing"}',
        });
      }
    }
    return Promise.resolve(GOOD);
  };
  return { calls, run };
}

const ALL = ["reaction", "reply", "edit", "unsend", "read", "typing"] as const;
const cliCalls = (calls: string[][]) =>
  calls.filter((c) => c[0] === "imessage-cli").map((c) => c.slice(5));
const automatedPath = (
  f: ReturnType<typeof fixture>,
  run: ReturnType<typeof automated>["run"],
  acts: readonly (typeof ALL)[number][] = ALL
) =>
  messagesAppSend({
    acts: () => acts,
    cli: "imessage-cli",
    confirmMs: 400,
    db: f.path,
    pollMs: 20,
    run,
  });

test("imessage-draft-routes-by-part: a reaction runs imessage-cli react, a reply reply (his clipboard put back), text and files osascript", async () => {
  const f = fixture();
  const m = automated(f);
  const p = automatedPath(f, m.run);
  const reacted = await p.send(
    { chat: "+15550100", onMessage: "imessage:old-im", reaction: "👍" },
    "t"
  );
  const replied = await p.send(
    { chat: "+15550100", onMessage: "imessage:old-im", text: "sure" },
    "t"
  );
  const plain = await p.send({ chat: "+15550100", text: "hello" }, "t");
  expect(cliCalls(m.calls)).toEqual([
    ["react", "iMessage;-;+15550100", "old-im", "like"],
    ["reply", "iMessage;-;+15550100", "old-im", "sure"],
  ]);
  expect(reacted).toEqual(["imessage:row-101"]);
  expect(replied).toEqual(["imessage:row-102"]);
  expect(plain).toEqual(["imessage:row-103"]);
  expect(m.calls.findLast((c) => c[0] === "osascript")?.at(-1)).toBe("hello");
  // The reply carried words: the clipboard is read first and put back after.
  expect(m.calls.filter((c) => c[0] === "pbcopy")).toEqual([
    ["pbcopy", "<his clipboard"],
  ]);
  expect(
    await p.refusal({
      chat: "+15550100",
      files: [{ mime: "image/png", name: "a.png", path: "", size: 0 }],
      onMessage: "imessage:old-im",
    })
  ).toBe("Messages replies carry text only");
});

test("imessage-automation-unproven: TAKES stay text and files, the card is refused at ask, and nothing runs imessage-cli", async () => {
  const f = fixture();
  const m = automated(f);
  const p = automatedPath(f, m.run, []);
  expect(p.takes("+15550100")).toMatchObject({
    edit: false,
    reaction: false,
    readReceipts: false,
    reply: false,
    typing: false,
    unsend: false,
  });
  expect(
    await p.refusal({
      chat: "+15550100",
      onMessage: "imessage:old-im",
      reaction: "👍",
    })
  ).toBe("this chat takes no reactions");
  expect(
    await p.refusal({
      chat: "+15550100",
      onMessage: "imessage:old-im",
      text: "x",
    })
  ).toBe("this chat takes no replies");
  await expect(
    p.send(
      { chat: "+15550100", onMessage: "imessage:old-im", reaction: "👍" },
      "t"
    )
  ).rejects.toThrow(
    "not sent: Messages automation can't do this on this Mac yet"
  );
  await expect(p.typing?.("+15550100", true)).rejects.toThrow("not done:");
  expect(cliCalls(m.calls)).toEqual([]);
  // Only what was proven widens it.
  expect(
    automatedPath(f, m.run, ["reaction"]).takes("+15550100")
  ).toMatchObject({ reaction: true, reply: false });
});

test("every imessage-cli act while Messages is in front is refused before hand-over; osascript text still goes", async () => {
  const f = fixture();
  const m = automated(f, true);
  const p = automatedPath(f, m.run);
  await expect(
    p.send(
      { chat: "+15550100", onMessage: "imessage:old-im", reaction: "👍" },
      "t"
    )
  ).rejects.toThrow("not sent: Messages is in use on your Mac");
  f.db.run("update message set date = ? where guid = 'old-im'", [
    toAppleNs(clock()),
  ]);
  await expect(p.edit?.("+15550100", "imessage:old-im", "x")).rejects.toThrow(
    "not sent: Messages is in use on your Mac"
  );
  await expect(p.markRead?.("+15550100", "imessage:old-im")).rejects.toThrow(
    "not done: Messages is in use on your Mac"
  );
  expect(
    await readImessageTyping("+15550100", {
      acts: () => ALL,
      cli: "imessage-cli",
      db: f.path,
      run: m.run,
    })
  ).toBeUndefined();
  expect(cliCalls(m.calls)).toEqual([]);
  expect(await p.send({ chat: "+15550100", text: "hi" }, "t")).toEqual([
    "imessage:row-101",
  ]);
});

test("imessage-automation-test-only-on-tap: an OS change empties the acts and nothing runs imessage-cli; his tap runs the test in his note-to-self chat, recording each row before the next act", async () => {
  const f = fixture();
  const m = automated(f);
  // Proven for another build: nothing is proven now, so no read, no act runs the CLI.
  const stale = { acts: [...ALL], provenFor: "0.26.5 25A100", testRows: [] };
  expect(provenActsOf(stale, "0.26.6 25B200")).toEqual([]);
  expect(isAutomationStaleOf(stale, "0.26.6 25B200")).toBe(true);
  const acts = () => provenActsOf(stale, "0.26.6 25B200");
  expect(
    await readImessageTyping("+15550100", {
      acts,
      cli: "imessage-cli",
      db: f.path,
      run: m.run,
    })
  ).toBeUndefined();
  expect(cliCalls(m.calls)).toEqual([]);
  // No chat of his own: refused, nothing sent.
  const o = {
    cli: "imessage-cli",
    confirmMs: 400,
    db: f.path,
    install: () => Promise.resolve(),
    pollMs: 20,
    run: m.run,
  };
  await expect(proveAutomation(["owner@example.com"], o)).rejects.toThrow(
    "Not done: Messages has no chat with yourself yet"
  );
  expect(m.calls).toEqual([]);
  // His tap, with his note-to-self chat: every act tried, each row recorded as it was read.
  f.db.run(
    "insert into chat values (9, 'iMessage;-;owner@example.com', 'owner@example.com', 'iMessage', 45)"
  );
  const seen: string[][] = [];
  const watching = (cmd: string[], stdin?: string) => {
    if (cmd[0] === "imessage-cli") {
      seen.push(readImessageAutomation().testRows);
    }
    return m.run(cmd, stdin);
  };
  const proof = await proveAutomation(["Owner@example.com"], {
    ...o,
    run: watching,
  });
  expect(proof).toEqual(ALL.map((act) => ({ act })));
  expect(cliCalls(m.calls).map((c) => c[0])).toEqual([
    "react",
    "unreact",
    "reply",
    "edit",
    "undo-send",
    "undo-send",
    "mark-read",
    "activity-status",
  ]);
  // The react ran after the message was recorded; the unreact after the tapback.
  expect(seen[0]).toEqual(["imessage:row-101"]);
  expect(seen[1]).toEqual(["imessage:row-101", "imessage:row-102"]);
  const written = readImessageAutomation();
  expect(written.acts).toEqual([...ALL]);
  expect(written.testRows.sort()).toEqual([
    "imessage:row-101",
    "imessage:row-102",
    "imessage:row-103",
    "imessage:row-104",
  ]);

  // osascript killed past its hand-over, the message landing a moment later: still recorded and unsent, never his.
  writeImessageAutomation({ acts: [], provenFor: "", testRows: [] });
  const g = fixture();
  const l = automated(g);
  g.db.run(
    "insert into chat values (9, 'iMessage;-;owner@example.com', 'owner@example.com', 'iMessage', 45)"
  );
  const killed = (cmd: string[], stdin?: string) => {
    if (cmd[0] !== "osascript") {
      return l.run(cmd, stdin);
    }
    // It lands after the kill was handed back, on the next turn: a later poll reads it.
    setImmediate(() => {
      void l.run(cmd, stdin);
    });
    return Promise.resolve({ ...GOOD, killed: true });
  };
  await expect(
    proveAutomation(["owner@example.com"], { ...o, db: g.path, run: killed })
  ).rejects.toThrow("may have gone");
  expect(readImessageAutomation().testRows).toEqual(["imessage:row-101"]);
  expect(cliCalls(l.calls)).toEqual([
    ["undo-send", "iMessage;-;owner@example.com", "row-101"],
  ]);
  writeImessageAutomation({ acts: [], provenFor: "", testRows: [] });
});

test("imessage-automation-test-net: text only in attributedBody and a received copy are recorded; every act failing keeps a stale proof; a second check at once is refused", async () => {
  const body = (text: string) => {
    const b = Buffer.from(text, "utf8");
    return Buffer.concat([
      Buffer.from("NSString"),
      Buffer.from([1, 0x94, 0x84, 1, 0x2b, b.length]),
      b,
    ]);
  };
  const stale = { acts: [...ALL], provenFor: "0.26.5 25A100", testRows: [] };
  writeImessageAutomation(stale);
  const f = fixture();
  const m = automated(f);
  f.db.run(
    "insert into chat values (9, 'iMessage;-;owner@example.com', 'owner@example.com', 'iMessage', 45)"
  );
  // Current macOS: the sent row's text only in attributedBody, and the copy he receives, its own guid, the same.
  let sends = 0;
  const run = async (cmd: string[], stdin?: string) => {
    const done = await m.run(cmd, stdin);
    if (cmd[0] === "osascript") {
      sends += 1;
    }
    if (cmd[0] === "osascript" && sends === 1) {
      f.db.run(
        "update message set text = null, attributedBody = ? where guid = 'row-101'",
        [body("Life automation check")]
      );
      f.db.run(
        "insert into message (ROWID, guid, date, is_from_me, text, attributedBody, is_sent) values (500, 'copy-500', ?, 0, null, ?, 0)",
        [
          toAppleNs(new Date(clock().getTime() + 1000)),
          body("Life automation check"),
        ]
      );
      f.db.run("insert into chat_message_join values (9, 500)");
    }
    // Every act fails, as when Messages comes to the front mid-test.
    return cmd[0] === "imessage-cli"
      ? { ...GOOD, code: 1, stderr: "Messages is in use" }
      : done;
  };
  const o = {
    cli: "imessage-cli",
    confirmMs: 400,
    db: f.path,
    install: () => Promise.resolve(),
    pollMs: 20,
    run,
  };
  const first = proveAutomation(["owner@example.com"], o);
  // One check at a time on this Mac: a second tap is refused before anything runs.
  expect(() => proveAutomation(["owner@example.com"], o)).toThrow(
    "Not done: a check of Messages is already running"
  );
  const proof = await first;
  expect(proof.every((p) => p.why !== undefined && p.why !== "")).toBe(true);
  expect(sends).toBe(1);
  const written = readImessageAutomation();
  expect(written.testRows).toContain("imessage:copy-500");
  expect(written.testRows).toContain("imessage:row-101");
  // Nothing passed: the stale proof stays, so his Mac still asks him to check again.
  expect(written.provenFor).toBe(stale.provenFor);
  expect(isAutomationStaleOf(written, "0.26.6 25B200")).toBe(true);
  // The check ended: another may run.
  await proveAutomation(["owner@example.com"], o);
  expect(sends).toBe(2);
  writeImessageAutomation({ acts: [], provenFor: "", testRows: [] });
});

test("imessage-app error prefixes match the send contract: missing chat on edit is not sent, on unsend is not deleted, unconfirmed unsend is may not be deleted", async () => {
  const f = fixture();
  const m = automated(f);
  const p = messagesAppSend({
    acts: () => ALL,
    cli: "imessage-cli",
    confirmMs: 40,
    db: f.path,
    pollMs: 10,
    // Hand-over succeeds, but Messages never writes date_retracted.
    run: (cmd, stdin) =>
      cmd[0] === "imessage-cli" && cmd[5] === "undo-send"
        ? Promise.resolve(GOOD)
        : m.run(cmd, stdin),
  });
  await expect(
    p.edit?.("+15559999", "imessage:old-im", "fixed")
  ).rejects.toThrow("not sent: Messages holds no chat for this handle");
  await expect(p.unsend?.("+15559999", "imessage:old-im")).rejects.toThrow(
    "not deleted: Messages holds no chat for this handle"
  );
  await expect(p.unsend?.("+15550100", "imessage:old-im")).rejects.toThrow(
    "may not be deleted: Messages didn't show it unsent in time: read the chat"
  );
});

// Made up with `plutil -convert binary1`: `ec` holding every version of a message, first to current.
const EDITED_5_TIMES = Buffer.from(
  "YnBsaXN0MDDRAQJSZWPRAwRRMKYFCg0QExbSBgcICVFkUXQjQchwGoAAAABPEA9OU1N0cmluZwGUhAErAWHSBgcLDCNByHAangAAAE8QD05TU3RyaW5nAZSEASsBYtIGBw4PI0HIcBq8AAAATxAPTlNTdHJpbmcBlIQBKwFj0gYHERIjQchwGtoAAABPEA9OU1N0cmluZwGUhAErAWTSBgcUFSNByHAa+AAAAE8QD05TU3RyaW5nAZSEASsBZdIGBxcYI0HIcBsWAAAATxAPTlNTdHJpbmcBlIQBKwFmCAsOERMaHyEjLD5DTF5jbH6DjJ6jrL7DzAAAAAAAAAEBAAAAAAAAABkAAAAAAAAAAAAAAAAAAADe",
  "base64"
);
const EDITED_4_TIMES = Buffer.from(
  "YnBsaXN0MDDRAQJSZWPRAwRRMKUFCg0QE9IGBwgJUWRRdCNByHAagAAAAE8QD05TU3RyaW5nAZSEASsBYdIGBwsMI0HIcBqeAAAATxAPTlNTdHJpbmcBlIQBKwFi0gYHDg8jQchwGrwAAABPEA9OU1N0cmluZwGUhAErAWPSBgcREiNByHAa2gAAAE8QD05TU3RyaW5nAZSEASsBZNIGBxQVI0HIcBr4AAAATxAPTlNTdHJpbmcBlIQBKwFlCAsOERMZHiAiKz1CS11ia32Ci52iqwAAAAAAAAEBAAAAAAAAABYAAAAAAAAAAAAAAAAAAAC9",
  "base64"
);

test("imessage-edit-window-at-send: an edit past Apple's 15 minutes or 5 edits, or of a message not his, is refused before imessage-cli runs; a fresh one goes", async () => {
  const f = fixture();
  const m = automated(f);
  const p = automatedPath(f, m.run);
  await expect(p.edit?.("+15550100", "imessage:old-im", "x")).rejects.toThrow(
    "not sent: this chat allows editing for 15 minutes after it was sent"
  );
  await expect(p.edit?.("+15550100", "imessage:old-sms", "x")).rejects.toThrow(
    "not sent: Messages holds no message of yours with that id"
  );
  expect(cliCalls(m.calls)).toEqual([]);
  f.db.run(
    "update message set date = ?, message_summary_info = ? where guid = 'old-im'",
    [toAppleNs(clock()), EDITED_5_TIMES]
  );
  await expect(p.edit?.("+15550100", "imessage:old-im", "x")).rejects.toThrow(
    "not sent: this chat allows 5 edits of a message"
  );
  expect(cliCalls(m.calls)).toEqual([]);
  f.db.run(
    "update message set message_summary_info = ? where guid = 'old-im'",
    [EDITED_4_TIMES]
  );
  await p.edit?.("+15550100", "imessage:old-im", "fixed");
  expect(cliCalls(m.calls)).toEqual([
    ["edit", "iMessage;-;+15550100", "old-im", "fixed"],
  ]);
});

test("imessage-formatting-delivery-paths: plain-text takes stay omitted and tell/reply/edit send exact approved or literal text", async () => {
  const f = fixture();
  const m = automated(f);
  const p = automatedPath(f, m.run);
  expect(p.takes("+15550100").formatting).toBeUndefined();

  // Normal send (osascript + confirmed) with literal owner punctuation
  expect(
    await p.send(
      { chat: "+15550100", preserveLiteral: true, text: "Use *literal* text" },
      "t-lit"
    )
  ).toEqual(["imessage:row-101"]);

  // Reply path (imessage-cli reply)
  expect(
    await p.send(
      {
        chat: "+15550100",
        onMessage: "imessage:old-im",
        text: "Normalized reply (https://example.com)",
      },
      "t-rep"
    )
  ).toEqual(["imessage:row-102"]);

  // Edit path (imessage-cli edit)
  f.db.run("update message set date = ? where guid = 'old-im'", [
    toAppleNs(clock()),
  ]);
  await p.edit?.(
    "+15550100",
    "imessage:old-im",
    "Normalized edit (https://example.com)",
    { preserveLiteral: false }
  );
  expect(cliCalls(m.calls)).toEqual([
    [
      "reply",
      "iMessage;-;+15550100",
      "old-im",
      "Normalized reply (https://example.com)",
    ],
    [
      "edit",
      "iMessage;-;+15550100",
      "old-im",
      "Normalized edit (https://example.com)",
    ],
  ]);
});
