import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { DAY, HOUR, iso } from "../core/clock";
import { setSettings, settings } from "../core/settings";
import { readPeople } from "../memory/people/read-people";
import { sourceOf } from "../memory/units/sources";
import type { SourceEvent } from "../records/source";
import { openBridged } from "../sources/archive/archive-store";
import { ARCHIVE, archiveDb } from "../sources/archive/archived";
import { readEndedBridgedCalls } from "../sources/bridges/bridged-reads";
import { NETWORKS } from "../sources/shared/networks";
import { toAppleS } from "../sources/shared/normalize";
import { readEndedWhatsappCalls } from "../sources/whatsapp/whatsapp";
import { copyWhatsapp } from "../sources/whatsapp/whatsapp-copy";
import { proto, whatsappFixture } from "../test-data/store-fixtures";
import { callMatchableOf, readEndedCalls } from "./ended-calls";
import { matcherOf } from "./event-match";
import type { ListenedSource } from "./events";
import {
  isWaitable,
  MESSAGE_RECEIVED,
  pollMessagesReceived,
  readMessageEvents,
} from "./events";

/** A source whose store holds `list`, row by row from 1, as `incoming` and `read` see it. */
function fake(
  name: "line" | "mail" | "telegram" | "whatsapp",
  list: SourceEvent[]
) {
  return {
    incoming: (from: number) => ({
      end: list.length + 1,
      rows: list
        .map((e, i) => ({ at: e.at, id: e.id, row: i + 1 }))
        .filter((r) => r.row >= from),
    }),
    kind: name === "mail" ? "mail" : "chat",
    label: name,
    name,
    read: (since: Date) => list.filter((e) => e.at >= since.toISOString()),
    silentAfter: 0,
  } as ListenedSource;
}

let n = 0;
function message(
  source: SourceEvent["source"],
  over: Partial<SourceEvent> = {}
): SourceEvent {
  n += 1;
  return {
    at: new Date(Date.UTC(2026, 10, 8, 9, n)).toISOString(),
    chat: "Test Ana",
    fromMe: false,
    id: `${source}:m${n}`,
    sender: "Test Ana",
    source,
    text: "hello",
    ...over,
  };
}

/** Three stores and the cursor a first poll gives: now, before anything below is written. */
async function stores() {
  const lists = { mail: [], telegram: [], whatsapp: [] } as Record<
    "mail" | "telegram" | "whatsapp",
    SourceEvent[]
  >;
  lists.whatsapp.push(message("whatsapp", { text: "old news" }));
  const sources = (["mail", "telegram", "whatsapp"] as const).map((s) =>
    fake(s, lists[s])
  );
  const first = await pollMessagesReceived(
    { arguments: {}, cursor: null, name: MESSAGE_RECEIVED },
    sources
  );
  return { cursor: first.cursor, first, lists, sources };
}

const at = (
  args: Record<string, unknown>,
  cursor: string,
  sources: ListenedSource[],
  maxEvents?: number,
  turnedOn?: ListenedSource[]
) =>
  pollMessagesReceived(
    {
      arguments: args,
      cursor,
      name: MESSAGE_RECEIVED,
      ...(maxEvents ? { maxEvents } : {}),
    },
    sources,
    turnedOn
  );

test("a first poll starts at now: nothing written before it comes", async () => {
  const { first } = await stores();
  expect(first.events).toEqual([]);
  expect(first.hasMore).toBe(false);
});

test("one person on mail, WhatsApp and Telegram, by name: both sides by default; someone else left out", async () => {
  const { cursor, lists, sources } = await stores();
  lists.mail.push(message("mail", { chat: "thread-1", sender: "Test Ana" }));
  lists.whatsapp.push(message("whatsapp"));
  lists.telegram.push(message("telegram"));
  lists.telegram.push(
    message("telegram", { chat: "Stranger", sender: "Stranger" })
  );
  lists.whatsapp.push(message("whatsapp", { fromMe: true, sender: "me" }));
  const page = await at({ person: "Test Ana" }, cursor, sources);
  expect(page.events.map((e) => [e.data.source, e.data.person])).toEqual([
    ["mail", "person:test-ana"],
    ["telegram", "person:test-ana"],
    ["whatsapp", "person:test-ana"],
    ["whatsapp", "person:test-ana"],
  ]);
  expect(Object.keys(page.events[0]?.data ?? {})).not.toContain("text");
});

test("his own messages: `from_me`, the person the other side of the 1:1 chat", async () => {
  const { cursor, lists, sources } = await stores();
  lists.whatsapp.push(message("whatsapp", { fromMe: true, sender: "me" }));
  lists.whatsapp.push(message("whatsapp"));
  const page = await at({ from_me: true, person: "Test Ana" }, cursor, sources);
  expect(page.events.map((e) => e.data.id)).toEqual(
    lists.whatsapp.slice(1, 2).map((m) => m.id)
  );
});

test("`text_matches` is a regular expression, any case", async () => {
  const { cursor, lists, sources } = await stores();
  lists.whatsapp.push(message("whatsapp", { text: "the Invoice is attached" }));
  lists.whatsapp.push(message("whatsapp", { text: "lunch?" }));
  const page = await at({ text_matches: "invoice|contract" }, cursor, sources);
  expect(page.events.map((e) => e.data.id)).toEqual(
    lists.whatsapp.slice(1, 2).map((m) => m.id)
  );
});

test("a cursor resumes page by page: nothing skipped, nothing twice, and what came meanwhile next", async () => {
  const { cursor, lists, sources } = await stores();
  lists.mail.push(message("mail"), message("mail"));
  lists.whatsapp.push(message("whatsapp"));
  const seen: (string | undefined)[] = [];
  /** One page of one event from `c`: what it saw, and whether more waits. */
  const next = async (c: string, more: boolean) => {
    const page = await at({}, c, sources, 1);
    seen.push(...page.events.map((e) => e.eventId));
    expect(page.hasMore).toBe(more);
    return page.cursor;
  };
  const last = await next(await next(await next(cursor, true), true), false);
  lists.mail.push(message("mail"));
  seen.push(...(await at({}, last, sources)).events.map((e) => e.eventId));
  expect(seen).toEqual([
    lists.mail[0]?.id,
    lists.mail[1]?.id,
    lists.whatsapp[1]?.id,
    lists.mail[2]?.id,
  ]);
});

test("a store renumbered (Mail rebuilt its index) starts again at its end and says so", async () => {
  const { cursor, lists, sources } = await stores();
  lists.mail.push(message("mail"), message("mail"));
  const past = (await at({}, cursor, sources)).cursor;
  lists.mail.length = 0;
  const page = await at({}, past, sources);
  expect(page.truncated).toBe(true);
  lists.mail.push(message("mail"));
  expect((await at({}, page.cursor, sources)).events).toHaveLength(1);
});

test("an app not on, an unknown person or an unknown event is refused", async () => {
  const { cursor, sources } = await stores();
  await expect(
    at({ channels: ["imessage"] }, cursor, sources)
  ).rejects.toThrow();
  await expect(at({ person: "Nobody Known" }, cursor, sources)).rejects.toThrow(
    "No one goes by"
  );
  await expect(
    pollMessagesReceived(
      { arguments: {}, cursor, name: "no.such.event" },
      sources
    )
  ).rejects.toMatchObject({ code: -32_023 });
});

test("a retired chat source (GitHub) gets nothing new, so no wait names it; a live chat app can", () => {
  expect(isWaitable(sourceOf("github"))).toBe(false);
  expect(isWaitable(sourceOf("whatsapp"))).toBe(true);
});

test("his own message in a group: no person, however many others wrote in the same poll", async () => {
  const { cursor, lists, sources } = await stores();
  const group = { chat: "!room:team", chatName: "Team" };
  lists.telegram.push(
    message("telegram", { ...group, fromMe: true, sender: "me" })
  );
  lists.telegram.push(message("telegram", group));
  const page = await at({ from_me: true }, cursor, sources);
  expect(page.events.map((e) => e.data.person)).toEqual([null]);
});

test("a bad or overlong `text_matches`, or a window running backwards, is the client's error", async () => {
  const { cursor, sources } = await stores();
  const after = "2026-11-20T10:00:00.000Z";
  await Promise.all(
    [
      { text_matches: "(" },
      { text_matches: "a".repeat(201) },
      { after, before: after },
    ].map((args) =>
      expect(at(args, cursor, sources)).rejects.toMatchObject({
        code: -32_602,
      })
    )
  );
});

test("a source that fails keeps its place; its messages come once it reads again", async () => {
  const { cursor, lists, sources } = await stores();
  lists.whatsapp.push(message("whatsapp"));
  const failing = sources.map((s) =>
    s.name === "whatsapp"
      ? {
          ...s,
          incoming: () => {
            throw new Error("store locked");
          },
        }
      : s
  );
  const page = await at({}, cursor, failing);
  expect(page.events).toEqual([]);
  expect(
    (await at({}, page.cursor, sources)).events.map((e) => e.eventId)
  ).toEqual([lists.whatsapp[1]?.id ?? ""]);
});

test("a poll reads at most 500 rows of a source: a backfill pages through", async () => {
  const { cursor, lists, sources } = await stores();
  for (let i = 0; i < 501; i += 1) {
    lists.whatsapp.push(message("whatsapp"));
  }
  const first = await at({}, cursor, sources, 500);
  expect([first.events.length, first.hasMore]).toEqual([500, true]);
  const second = await at({}, first.cursor, sources, 500);
  expect([second.events.length, second.hasMore]).toEqual([1, false]);
});

test("a source on but unreadable for a while is still a channel and keeps its place: what it wrote meanwhile comes once it is back", async () => {
  const { cursor, lists, sources } = await stores();
  lists.whatsapp.push(message("whatsapp"));
  const only = { channels: ["whatsapp"] };
  const readable = sources.filter((s) => s.name !== "whatsapp");
  const without = await at(only, cursor, readable, 0, sources);
  expect(
    (await at(only, without.cursor, sources)).events.map((e) => e.eventId)
  ).toEqual([lists.whatsapp[1]?.id ?? ""]);
});

/** An hour after `e`: the call has ended and is looked at. */
const soon = (e: SourceEvent) => Date.parse(e.at) + HOUR;
const GROUP = { chat: "!room:team", chatName: "Team" };

/** A call of his own in a made-up chat, `seconds` long (null: no end seen). */
const call = (
  over: Partial<SourceEvent> = {},
  seconds: number | null = 600
) => {
  const event = message("whatsapp", {
    fromMe: true,
    sender: "me",
    text: "",
    ...over,
  });
  event.phoneCall =
    seconds === null
      ? { video: true }
      : { history: { at: event.at, seconds }, seconds, video: true };
  return event;
};

test("the Phone recovery horizon starts at hangup even after a long FaceTime call", async () => {
  const began = "2026-11-08T23:30:00.250Z";
  const seconds = (26 * HOUR) / 1000 + 1;
  const hangup = Date.parse(began) + seconds * 1000;
  const phone = message("phone", {
    at: began,
    phoneCall: { seconds, video: true },
  });
  const sources = [
    {
      name: "phone" as const,
      read: () => [],
      readEnded: (since: Date, through: Date) =>
        hangup >= since.getTime() && hangup <= through.getTime() ? [phone] : [],
    },
  ];
  const people = await readPeople();
  const poll = (now: number) => readEndedCalls(people, sources, now);
  expect(poll(hangup - 1)).toEqual([]);
  expect(poll(hangup + 7 * DAY - HOUR)).toMatchObject([
    {
      at: began,
      id: phone.id,
      until: new Date(hangup).toISOString(),
      video: true,
    },
  ]);
  expect(poll(hangup + 7 * DAY)).toHaveLength(1);
  expect(poll(hangup + 7 * DAY + 1)).toEqual([]);
});

test("default LINE poll recovers a long call by hangup and keeps its chat participants", async () => {
  const end = Date.parse("2026-11-18T12:00:00.250Z");
  const start = end - 26 * HOUR;
  const pollAt = end + 7 * DAY - HOUR;
  const on = settings().sources;
  const db = openBridged("line", ARCHIVE);
  try {
    setSettings({ sources: ["line"] });
    const add = (
      id: number,
      instant: number,
      type: string,
      text: string,
      fromMe = false,
      chat = "!team"
    ) =>
      db.run(
        "insert into messages values (?, ?, ?, 'Team', 'Test Ana', null, ?, ?, ?, ?, 0, ?)",
        [id, String(id), chat, +fromMe, iso(instant), type, text, iso(instant)]
      );
    add(1, start, "m.notice", "Video call (26h0s)", true);
    add(2, end, "m.text", "identity context");
    add(3, end, "m.notice", "Missed voice call", true);
    add(4, end, "m.notice", "Voice call", true);
    add(5, end, "m.text", "Voice call (1s)", true);
    add(6, start, "m.notice", "Voice call (26h0s)");
    add(6, start, "m.notice", "corrected notice");
    add(7, start, "m.notice", "Voice call (26h0s)", false, "!incoming");
    add(8, start, "m.text", "old ordinary message");
    add(9, end, "m.text", "unrelated chat", false, "!elsewhere");
    add(10, pollAt + 1, "m.text", "after the poll");
    const line = NETWORKS.find((net) => net.name === "line");
    if (!line) {
      throw new Error("missing line network");
    }
    const rows = readEndedBridgedCalls(
      line,
      new Date(pollAt - 7 * DAY),
      new Date(pollAt)
    );
    expect(
      rows
        .filter((e) => e.phoneCall?.seconds)
        .map((e) => [e.id, e.fromMe])
        .sort()
    ).toEqual([
      ["line:!incoming/7", false],
      ["line:!team/1", true],
    ]);
    expect(rows.filter((e) => e.id === "line:!team/2")).toMatchObject([
      { sender: "Test Ana", text: "" },
    ]);
    expect(
      rows.some((e) =>
        ["line:!team/8", "line:!elsewhere/9", "line:!team/10"].includes(e.id)
      )
    ).toBe(false);
    const people = await readPeople();
    const poll = (now: number) => readEndedCalls(people, undefined, now);
    expect(poll(end - 1)).toEqual([]);
    const calls = poll(pollAt).sort((a, b) => a.id.localeCompare(b.id));
    expect(calls).toMatchObject([
      { id: "line:!incoming/7", person: "person:test-ana", video: false },
      { id: "line:!team/1", person: null, video: true },
    ]);
    for (const c of calls) {
      expect([c.at, c.until, c.people]).toEqual([
        iso(start),
        iso(end),
        ["person:test-ana"],
      ]);
    }
    expect(poll(end)).toHaveLength(2);
    expect(poll(end + 7 * DAY)).toHaveLength(2);
    expect(poll(end + 7 * DAY + 1)).toEqual([]);
  } finally {
    db.close();
    rmSync(archiveDb("line"), { force: true });
    setSettings({ sources: on });
  }
});

test("line-long-call-before-context-read-once: a long LINE call that began before the context window is read once", async () => {
  const pollAt = Date.parse("2026-11-25T12:00:00Z");
  const since = pollAt - 7 * DAY;
  const contextStart = since - DAY;
  const on = settings().sources;
  const db = openBridged("line", ARCHIVE);
  try {
    setSettings({ sources: ["line"] });
    const add = (id: number, instant: number, text: string) =>
      db.run(
        "insert into messages values (?, ?, '!team', 'Team', 'Test Ana', null, 1, ?, 'm.notice', ?, 0, ?)",
        [id, String(id), iso(instant), text, iso(instant)]
      );
    add(1, since - 26 * HOUR, "Voice call (28h0s)");
    add(2, contextStart + 2 * HOUR, "Missed voice call");
    add(3, since + 3 * HOUR, "Missed voice call");
    const people = await readPeople();
    expect(readEndedCalls(people, undefined, pollAt).map((c) => c.id)).toEqual([
      "line:!team/1",
    ]);
  } finally {
    db.close();
    rmSync(archiveDb("line"), { force: true });
    setSettings({ sources: on });
  }
});

test("a LINE call recovered outside the chat window cannot name people on a recent call", async () => {
  const now = Date.parse("2026-11-25T12:00:00Z");
  const on = settings().sources;
  const db = openBridged("line", ARCHIVE);
  try {
    setSettings({ sources: ["line"] });
    const add = (
      id: number,
      instant: number,
      sender: string,
      type: string,
      text: string,
      fromMe = 0
    ) =>
      db.run(
        "insert into messages values (?, ?, '!team', 'Team', ?, null, ?, ?, ?, ?, 0, ?)",
        [id, String(id), sender, fromMe, iso(instant), type, text, iso(instant)]
      );
    add(1, now - 8 * DAY - HOUR, "Test Ana", "m.notice", "Voice call (26h0s)");
    add(2, now - DAY, "unknown", "m.text", "identity context");
    add(3, now - HOUR, "me", "m.notice", "Voice call (1m0s)", 1);
    expect(
      readEndedCalls(await readPeople(), undefined, now).map((c) => [
        c.id,
        c.people,
      ])
    ).toEqual([
      ["line:!team/3", []],
      ["line:!team/1", ["person:test-ana"]],
    ]);
  } finally {
    db.close();
    rmSync(archiveDb("line"), { force: true });
    setSettings({ sources: on });
  }
});

test("WhatsApp call-only context cannot infer a person from the display name", async () => {
  const { add, dir, now, source, wa } = whatsappFixture();
  try {
    wa.run(
      "update ZWACHATSESSION set ZCONTACTJID = '888@lid', ZPARTNERNAME = 'Test Ana'"
    );
    add(1, "answered", 59, null);
    add(2, "missed", 59, null, 90);
    for (const [id, seconds] of [
      [1, 30],
      [2, 0],
    ] as const) {
      wa.run("insert into ZWAMEDIAITEM (Z_PK, ZMETADATA) values (?, ?)", [
        id,
        proto([87, proto([1, proto([3, seconds])])]),
      ]);
    }
    wa.run(
      "update ZWAMESSAGE set ZMEDIAITEM = Z_PK, ZISFROMME = Z_PK = 1, ZGROUPMEMBER = null, ZFROMJID = '888@lid'"
    );
    copyWhatsapp(source, dir, now);
    const history = new Database(join(source, "CallHistory.sqlite"));
    history.run(
      "create table ZWACDCALLEVENT (ZCALLIDSTRING text, ZDATE real, ZDURATION real)"
    );
    history.run("insert into ZWACDCALLEVENT values ('answered', ?, 30)", [
      toAppleS(now) - 60,
    ]);
    history.close();
    const readers = [
      {
        name: "whatsapp" as const,
        read: () => [],
        readEnded: (since: Date, through: Date) =>
          readEndedWhatsappCalls(since, through, dir, source),
      },
    ];
    const people = await readPeople();
    const participants = () =>
      readEndedCalls(people, readers, now).map((c) => [c.id, c.people]);
    const expected = [["whatsapp:888@lid/answered", []]];
    expect(participants()).toEqual(expected);
    const archive = new Database(archiveDb("whatsapp", dir));
    try {
      archive.run("update phone_calls set details = x'09' where id = 'missed'");
    } finally {
      archive.close();
    }
    expect(participants()).toEqual(expected);
  } finally {
    wa.close();
  }
});

test("only a picked-up call that ended is a call: a missed one and one with no end seen are not", async () => {
  const list = [call(), call({}, 0), call({}, null), message("whatsapp")];
  const first = list[0] as SourceEvent;
  const found = readEndedCalls(
    await readPeople(),
    [fake("whatsapp", list)],
    soon(first)
  );
  expect(found.map((c) => c.id)).toEqual([first.id]);
  const [one] = found;
  expect([one?.until, one?.video]).toEqual([
    new Date(Date.parse(first.at) + 600_000).toISOString(),
    true,
  ]);
  const readAt = (instant: number) =>
    readEndedCalls(people, [fake("whatsapp", list)], instant);
  const people = await readPeople();
  expect(readAt(Date.parse(first.at) + 599_999)).toEqual([]);
  expect(readAt(Date.parse(first.at) + 600_000)).toHaveLength(1);
  expect(readAt(soon(first) + 12 * HOUR)).toHaveLength(1);
  // No recovery after seven days from the recorded end.
  expect(
    readEndedCalls(
      await readPeople(),
      [fake("whatsapp", list)],
      soon(first) + 7 * 24 * HOUR
    )
  ).toEqual([]);
});

test("a call matches by chat, app and person against who was on it, whoever placed it; his own or text filters match no call", async () => {
  const people = await readPeople();
  const placed = call();
  const joined = call(GROUP);
  const list = [
    message("whatsapp", { ...GROUP, sender: "Test Ana" }),
    placed,
    joined,
  ];
  const [group, one] = readEndedCalls(
    people,
    [fake("whatsapp", list)],
    soon(joined)
  );
  if (!(one && group)) {
    throw new Error("two calls expected");
  }
  const match = (f: Parameters<typeof matcherOf>[0], c = one) =>
    matcherOf(f, people)?.(callMatchableOf(c));
  // His own call to Ana, by the chat (a `from_me: false` filter, as an agent's wait has) and by the person.
  expect(match({ chat: "Test Ana", from_me: false })).toBe(true);
  expect(match({ from_me: false, person: "Test Ana" })).toBe(true);
  // A group call he placed, with Ana in the group: by chat, and by the person who was on it.
  expect(match({ chat: GROUP.chat, from_me: false }, group)).toBe(true);
  expect(match({ from_me: false, person: "Test Ana" }, group)).toBe(true);
  expect(match({ chat: GROUP.chat, from_me: false })).toBe(false);
  expect(match({ channels: ["telegram"], from_me: false })).toBe(false);
  // His own messages and their words are not a call.
  expect(match({ chat: "Test Ana", from_me: true })).toBe(false);
  expect(
    matcherOf(
      { chat: "Test Ana", from_me: false, text_matches: "hi" },
      people
    )?.(callMatchableOf(one))
  ).toBe(false);
  expect(
    matcherOf({ from_me: false, person: "Nobody Madeup" }, people)
  ).toBeNull();
  // Facts only: no text of a message rides on a call.
  expect(Object.keys(one).sort()).toEqual([
    "at",
    "chat",
    "id",
    "people",
    "person",
    "source",
    "until",
    "video",
  ]);
});

test("Instagram call recovery finds a 10-hour start almost seven days after hangup and preserves exact end", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-ig-ended-"));
  try {
    const startAt = "2026-10-01T10:00:00.000Z";
    const endAt = "2026-10-01T20:00:01.600Z";
    const pollNow = Date.parse(endAt) + 7 * DAY - 1000;
    const db = openBridged("instagram", dir);
    db.run(
      "insert into messages values (1, '1', '!r:life', 'Test Ana', 'Test Ana', null, 0, ?, 'm.notice', 'Test Ana started an audio call', 0, ?)",
      [startAt, startAt]
    );
    db.run(
      "insert into messages values (2, '2', '!r:life', 'Test Ana', 'Test Ana', null, 0, ?, 'm.notice', 'Audio call ended', 0, ?)",
      [endAt, endAt]
    );
    db.close();
    const ig = NETWORKS.find((net) => net.name === "instagram");
    if (!ig) {
      throw new Error("missing instagram network");
    }
    const calls = readEndedCalls(
      await readPeople(),
      [
        {
          name: "instagram",
          read: () => [],
          readEnded: (since: Date, through: Date) =>
            readEndedBridgedCalls(
              ig,
              since,
              through,
              dir,
              join(dir, "no-homeserver.db")
            ),
        },
      ],
      pollNow
    );
    expect(calls).toMatchObject([
      { at: startAt, id: "instagram:!r:life/1", until: endAt },
    ]);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("in a replayed copy a message past the clock waits for it, and is no page left", async () => {
  const { cursor, lists, sources } = await stores();
  lists.mail.push(message("mail"), message("mail"));
  const dir = mkdtempSync(join(tmpdir(), "replay-clock-"));
  const file = join(dir, "clock");
  writeFileSync(file, lists.mail[0]?.at ?? "");
  process.env.LIFE_REPLAY_CLOCK = file;
  try {
    const page = await at({}, cursor, sources);
    expect(page.events.map((e) => e.eventId)).toEqual([
      lists.mail[0]?.id ?? "",
    ]);
    expect(page.hasMore).toBe(false);
    writeFileSync(file, lists.mail[1]?.at ?? "");
    const next = await at({}, page.cursor, sources);
    expect(next.events.map((e) => e.eventId)).toEqual([
      lists.mail[1]?.id ?? "",
    ]);
  } finally {
    delete process.env.LIFE_REPLAY_CLOCK;
    rmSync(dir, { recursive: true });
  }
});

/** Decodes a base64url cursor payload to inspect backward-compatibility and `__replay` presence. */
const decodeRawCursor = (cursor: string): Record<string, unknown> =>
  z
    .record(z.string(), z.unknown())
    .parse(JSON.parse(Buffer.from(cursor, "base64url").toString()));

test("fallbackSince zero-end replay delivers replayed rows, does not loop on next poll, then delivers live row at rowid 0", async () => {
  const people = await readPeople();
  const since = "2026-11-08T09:00:00.000Z";
  const replayed = [
    message("whatsapp", { at: "2026-11-08T09:01:00.000Z", id: "wa:r1" }),
    message("whatsapp", { at: "2026-11-08T09:02:00.000Z", id: "wa:r2" }),
  ];
  const live: SourceEvent[] = [];
  const source = {
    incoming: (from?: number) => ({
      end: live.length,
      rows:
        from === undefined
          ? []
          : live
              .map((e, i) => ({ at: e.at, id: e.id, row: i }))
              .filter((r) => r.row >= from),
    }),
    kind: "chat",
    label: "whatsapp",
    name: "whatsapp",
    read: (s: Date) =>
      [...replayed, ...live].filter((e) => e.at >= s.toISOString()),
    silentAfter: 0,
  } as ListenedSource;

  const first = await readMessageEvents(
    null,
    10,
    people,
    (m) => m.id,
    [source],
    since
  );
  expect(first.items).toEqual(["wa:r1", "wa:r2"]);
  expect(first.hasMore).toBe(false);
  expect(decodeRawCursor(first.cursor)).toEqual({ whatsapp: 0 });

  // Next poll with no live arrivals must not loop or re-deliver replayed rows.
  const second = await readMessageEvents(
    first.cursor,
    10,
    people,
    (m) => m.id,
    [source],
    since
  );
  expect(second.items).toEqual([]);
  expect(second.hasMore).toBe(false);

  // Live row arriving at rowid 0 is delivered once.
  live.push(
    message("whatsapp", { at: "2026-11-08T09:03:00.000Z", id: "wa:live0" })
  );
  const third = await readMessageEvents(
    second.cursor,
    10,
    people,
    (m) => m.id,
    [source],
    since
  );
  expect(third.items).toEqual(["wa:live0"]);
  expect(third.hasMore).toBe(false);
  expect(decodeRawCursor(third.cursor)).toEqual({ whatsapp: 1 });
});

test("fallbackSince multi-page replay handles filtered rows and removes __replay when done", async () => {
  const people = await readPeople();
  const since = "2026-11-08T09:00:00.000Z";
  const list = [
    message("whatsapp", {
      at: "2026-11-08T09:01:00.000Z",
      id: "wa:1",
      text: "keep",
    }),
    message("whatsapp", {
      at: "2026-11-08T09:02:00.000Z",
      id: "wa:2",
      text: "skip",
    }),
    message("whatsapp", {
      at: "2026-11-08T09:03:00.000Z",
      id: "wa:3",
      text: "keep",
    }),
    message("whatsapp", {
      at: "2026-11-08T09:04:00.000Z",
      id: "wa:4",
      text: "skip",
    }),
    message("whatsapp", {
      at: "2026-11-08T09:05:00.000Z",
      id: "wa:5",
      text: "keep",
    }),
    message("whatsapp", {
      at: "2026-11-08T09:06:00.000Z",
      id: "wa:6",
      text: "skip",
    }),
  ];
  const source = fake("whatsapp", list);

  const p1 = await readMessageEvents(
    null,
    2,
    people,
    (m, e) => (e.text === "keep" ? m.id : null),
    [source],
    since
  );
  expect(p1.items).toEqual(["wa:1", "wa:3"]);
  expect(p1.hasMore).toBe(true);
  expect(decodeRawCursor(p1.cursor).__replay).toEqual({
    whatsapp: {
      afterAt: "2026-11-08T09:03:00.000Z",
      afterId: "wa:3",
      realEnd: list.length + 1,
    },
  });

  const p2 = await readMessageEvents(
    p1.cursor,
    2,
    people,
    (m, e) => (e.text === "keep" ? m.id : null),
    [source],
    since
  );
  expect(p2.items).toEqual(["wa:5"]);
  expect(p2.hasMore).toBe(false);
  expect(decodeRawCursor(p2.cursor)).toEqual({ whatsapp: list.length + 1 });
});

test("fallbackSince replay orders mixed-case IDs consistently across page boundaries", async () => {
  const people = await readPeople();
  const atSame = "2026-11-08T09:05:00.000Z";
  const list = [
    message("whatsapp", { at: atSame, id: "wa:z1" }),
    message("whatsapp", { at: atSame, id: "wa:B1" }),
    message("whatsapp", { at: atSame, id: "wa:a1" }),
    message("whatsapp", { at: atSame, id: "wa:Z1" }),
  ];
  const source = fake("whatsapp", list);

  const p1 = await readMessageEvents(
    null,
    2,
    people,
    (m) => m.id,
    [source],
    "2026-11-08T09:00:00.000Z"
  );
  const p2 = await readMessageEvents(
    p1.cursor,
    2,
    people,
    (m) => m.id,
    [source],
    "2026-11-08T09:00:00.000Z"
  );
  expect(p1.items).toEqual(["wa:B1", "wa:Z1"]);
  expect(p1.hasMore).toBe(true);
  expect(p2.items).toEqual(["wa:a1", "wa:z1"]);
  expect(p2.hasMore).toBe(false);
  expect(decodeRawCursor(p2.cursor)).toEqual({ whatsapp: list.length + 1 });
});

test("fallbackSince replay excludes a late-arriving older-timestamp live message so live read delivers it once", async () => {
  const people = await readPeople();
  const since = "2026-11-08T09:00:00.000Z";
  const list = [
    message("whatsapp", { at: "2026-11-08T09:01:00.000Z", id: "wa:r1" }),
    message("whatsapp", { at: "2026-11-08T09:05:00.000Z", id: "wa:r2" }),
    message("whatsapp", { at: "2026-11-08T09:15:00.000Z", id: "wa:r3" }),
  ];
  const source = fake("whatsapp", list);

  const p1 = await readMessageEvents(
    null,
    1,
    people,
    (m) => m.id,
    [source],
    since
  );
  expect(p1.items).toEqual(["wa:r1"]);
  expect(p1.hasMore).toBe(true);

  // Late-arriving message with an older timestamp between r2 and r3 lands at rowid = realEnd (4).
  list.push(
    message("whatsapp", { at: "2026-11-08T09:10:00.000Z", id: "wa:late" })
  );

  const p2 = await readMessageEvents(
    p1.cursor,
    1,
    people,
    (m) => m.id,
    [source],
    since
  );
  expect(p2.items).toEqual(["wa:r2"]);

  const p3 = await readMessageEvents(
    p2.cursor,
    1,
    people,
    (m) => m.id,
    [source],
    since
  );
  expect(p3.items).toEqual(["wa:r3"]);
  expect(decodeRawCursor(p3.cursor)).toEqual({ whatsapp: 4 });

  // Live read picks up the late arrival once.
  const p4 = await readMessageEvents(
    p3.cursor,
    10,
    people,
    (m) => m.id,
    [source],
    since
  );
  expect(p4.items).toEqual(["wa:late"]);
  expect(p4.hasMore).toBe(false);
});

test("fallbackSince replay pages incoming() past the 501-row cap so >501 live arrivals during replay never duplicate", async () => {
  const people = await readPeople();
  const since = "2026-11-08T09:00:00.000Z";
  const baseMs = Date.parse("2026-11-08T09:01:00.000Z");
  const list: SourceEvent[] = [
    message("whatsapp", { at: iso(baseMs), id: "wa:r1" }),
    message("whatsapp", { at: iso(baseMs + 1000), id: "wa:r2" }),
    message("whatsapp", { at: iso(baseMs + 2000), id: "wa:r3" }),
  ];
  const cappedSource = {
    incoming: (from?: number) => ({
      end: list.length + 1,
      rows:
        from === undefined
          ? []
          : list
              .map((e, i) => ({ at: e.at, id: e.id, row: i + 1 }))
              .filter((r) => r.row >= from)
              .slice(0, 501),
    }),
    kind: "chat",
    label: "whatsapp",
    name: "whatsapp",
    read: (s: Date) => list.filter((e) => e.at >= s.toISOString()),
    silentAfter: 0,
  } as ListenedSource;

  const delivered: string[] = [];
  const p1 = await readMessageEvents(
    null,
    1,
    people,
    (m) => m.id,
    [cappedSource],
    since
  );
  delivered.push(...p1.items);
  expect(p1.items).toEqual(["wa:r1"]);

  // 550 newer live messages arrive while replay is in progress (exceeding the 501-row incoming cap).
  for (let i = 0; i < 550; i += 1) {
    list.push(
      message("whatsapp", {
        at: iso(baseMs + 10_000 + i * 1000),
        id: `wa:live-${String(i).padStart(3, "0")}`,
      })
    );
  }

  let cur = p1.cursor;
  let hasMore = p1.hasMore;
  for (let steps = 0; hasMore && steps < 20; steps += 1) {
    const max = steps < 2 ? 1 : 500;
    const page = await readMessageEvents(
      cur,
      max,
      people,
      (m) => m.id,
      [cappedSource],
      since
    );
    delivered.push(...page.items);
    cur = page.cursor;
    hasMore = page.hasMore;
  }

  expect(hasMore).toBe(false);
  expect(delivered).toHaveLength(553);
  expect(new Set(delivered).size).toBe(553);
  expect(delivered.slice(0, 3)).toEqual(["wa:r1", "wa:r2", "wa:r3"]);
  expect(delivered[3]).toBe("wa:live-000");
  expect(delivered.at(-1)).toBe("wa:live-549");
  expect(decodeRawCursor(cur)).toEqual({ whatsapp: list.length + 1 });
});
