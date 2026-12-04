import { Database } from "bun:sqlite";
import { expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DAY, HOUR, iso } from "../core/clock";
import { setSettings, settings } from "../core/settings";
import { withdrawDraftsAnsweredInChat } from "../memory/answered-himself";
import { DECISIONS } from "../memory/decision-lines";
import { answerDecision, requestDecision } from "../memory/decisions";
import { readPeople } from "../memory/who";
import type { SourceEvent } from "../records/source";
import { ARCHIVE, archiveDb } from "../sources/archived";
import { openBridged, readEndedBridgedCalls } from "../sources/bridged";
import { toAppleS } from "../sources/imessage";
import { readEndedLineCalls } from "../sources/line-calls";
import { NETWORKS } from "../sources/networks";
import { proto, whatsappFixture } from "../sources/store-fixtures";
import { copyWhatsapp, readEndedWhatsappCalls } from "../sources/whatsapp";
import { callMatchableOf, readEndedCalls } from "./ended-calls";
import { matcherOf } from "./event-match";
import { pollEvents } from "./event-poll";
import {
  DECISION_ANSWERED,
  DECISION_LAPSED,
  DECISION_WITHDRAWN,
  MESSAGE_RECEIVED,
  type Messaging,
  pollMessagesReceived,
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
  } as Messaging;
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
  sources: Messaging[],
  maxEvents?: number,
  turnedOn?: Messaging[]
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

test("one person on mail, WhatsApp and Telegram, by name; someone else and his own messages left out", async () => {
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
  ]);
  // No text in an event: the agent reads it by its id.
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

test("a decision that lapsed wakes its own asker once, with what it said it takes on silence; another agent or a plain app gets nothing", async () => {
  rmSync(DECISIONS, { force: true });
  const start = new Date("2026-11-18T09:00:00.000Z");
  setSystemTime(start);
  try {
    const { id } = await requestDecision("planner", {
      context: "A made-up reason to ask.",
      deadline: new Date(start.getTime() + HOUR).toISOString(),
      onSilence: "wait",
      options: [
        { id: "yes", label: "Book Kit" },
        { id: "wait", label: "Wait" },
      ],
      question: "Book Kit?",
      title: "Cheapest.",
    });
    const poll = (agent: string | undefined, cursor: string | null) =>
      pollEvents({ arguments: {}, cursor, name: DECISION_LAPSED }, agent);
    const first = await poll("planner", null);
    expect(first.events).toEqual([]);
    setSystemTime(new Date(start.getTime() + 2 * HOUR));
    const lapsed = await poll("planner", first.cursor);
    expect(lapsed.events).toMatchObject([
      { data: { id, onSilence: "wait" }, name: DECISION_LAPSED },
    ]);
    expect((await poll("planner", lapsed.cursor)).events).toEqual([]);
    expect((await poll("atlas", first.cursor)).events).toEqual([]);
    await expect(poll(undefined, first.cursor)).rejects.toThrow("paired agent");
  } finally {
    setSystemTime();
    rmSync(DECISIONS, { force: true });
  }
});

test("his answer that sends a card's draft wakes its asker with the send's outcome", async () => {
  rmSync(DECISIONS, { force: true });
  const start = new Date("2026-11-18T09:00:00.000Z");
  setSystemTime(start);
  try {
    const { id } = await requestDecision(
      "planner",
      {
        context: "A made-up reason to ask.",
        deadline: new Date(start.getTime() + 2 * HOUR).toISOString(),
        draft: { channel: "whatsapp", text: "Friday works", to: "Kit" },
        onSilence: null,
        options: [
          { id: "send", label: "Send it", outgoing: true },
          { id: "no", label: "Don't" },
        ],
        question: "Send Kit this?",
        title: "Confirm Friday",
      },
      start,
      () =>
        Promise.resolve({
          channel: "whatsapp",
          chat: "155@s.whatsapp.net",
          text: "Friday works",
          to: "Kit",
        })
    );
    const first = await pollEvents(
      { arguments: {}, cursor: null, name: DECISION_ANSWERED },
      "planner"
    );
    await answerDecision(id, ["send"], undefined, {
      deliver: () => Promise.resolve(["$event1"]),
      via: "connector",
    });
    setSystemTime(new Date(start.getTime() + 1000));
    const answered = await pollEvents(
      { arguments: {}, cursor: first.cursor, name: DECISION_ANSWERED },
      "planner"
    );
    expect(answered.events).toMatchObject([
      { data: { id, send: { eventId: "$event1" } } },
    ]);
  } finally {
    setSystemTime();
    rmSync(DECISIONS, { force: true });
  }
});

test("a draft card withdrawn because he answered in its chat wakes its asker once, with why; its asker's own withdrawal makes no event", async () => {
  rmSync(DECISIONS, { force: true });
  const start = new Date("2026-11-18T09:00:00.000Z");
  setSystemTime(start);
  const card = (
    asker: string,
    draft?: { channel: "whatsapp"; text: string; to: string }
  ) =>
    requestDecision(
      asker,
      {
        context: "A made-up reason to ask.",
        deadline: new Date(start.getTime() + 2 * HOUR).toISOString(),
        ...(draft ? { draft } : {}),
        onSilence: null,
        options: [
          {
            id: "send",
            label: "Send it",
            ...(draft ? { outgoing: true as const } : {}),
          },
          { id: "no", label: "Don't" },
        ],
        question: "Send Kit this?",
        title: "Confirm Friday",
      },
      start,
      () =>
        Promise.resolve({
          channel: "whatsapp",
          chat: "155@s.whatsapp.net",
          text: "Friday works",
          to: "Kit",
        })
    );
  try {
    const { id } = await card("planner", {
      channel: "whatsapp",
      text: "Friday works",
      to: "Kit",
    });
    const own = await card("atlas");
    await requestDecision(
      "atlas",
      { why: "not needed", withdraw: own.id },
      start
    );
    const poll = (agent: string, cursor: string | null) =>
      pollEvents({ arguments: {}, cursor, name: DECISION_WITHDRAWN }, agent);
    const first = await poll("planner", null);
    const atlas = await poll("atlas", null);
    const mine = message("whatsapp", {
      at: new Date(start.getTime() + 60_000).toISOString(),
      chat: "155@s.whatsapp.net",
      fromMe: true,
    });
    setSystemTime(new Date(start.getTime() + 2 * 60_000));
    withdrawDraftsAnsweredInChat(undefined, (cards) =>
      cards.map(({ since }) => [mine].filter((e) => e.at > since.toISOString()))
    );
    setSystemTime(new Date(start.getTime() + 3 * 60_000));
    const withdrawn = await poll("planner", first.cursor);
    expect(withdrawn.events).toMatchObject([
      {
        data: { id, why: "he answered in the chat himself" },
        eventId: `${id}.withdrawn`,
        name: DECISION_WITHDRAWN,
      },
    ]);
    expect((await poll("planner", withdrawn.cursor)).events).toEqual([]);
    expect((await poll("atlas", atlas.cursor)).events).toEqual([]);
  } finally {
    setSystemTime();
    rmSync(DECISIONS, { force: true });
  }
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
    const rows = readEndedLineCalls(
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
