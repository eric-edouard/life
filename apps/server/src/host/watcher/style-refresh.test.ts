import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { appendFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DAY, HOUR, MIN } from "../../core/clock";
import { writeWhole } from "../../core/files";
import {
  communicationStylePath,
  styleForChat,
} from "../../memory/communication-styles/communication-style-read";
import type { StyleMade } from "../../memory/communication-styles/communication-styles";
import { styleOrWant } from "../../memory/communication-styles/record-style-wants";
import type { StyleWant } from "../../memory/communication-styles/style-wants";
import { readStyleWants } from "../../memory/communication-styles/style-wants";
import { SubmittedRequestEvent } from "../../memory/owner-requests/submitted-request-events";
import { chatRefOf } from "../../memory/refs/refs";
import { COMMUNICATION_STYLES } from "../../memory/store/memory-paths";
import type { MessagingReads } from "../../sources/shared/chat-contract";
import type { ChatMessage, ChatSummary } from "../../wire/chat-message";
import { CHAT_CHANGES_SCHEMA } from "../messaging/chat-changes";
import type { StyleRefreshDeps } from "./style-refresh";
import { styleRefresher } from "./style-refresh";

// The one maker of wanted styles and the refresh on events (chats-tab spec §7.3), on a made-up clock, lock, model and
// WhatsApp: styles are made only under the lock, once per want, and refreshed on his sends and on 30 new messages, at
// most once a day per target and 20 an hour; a pass reads only what changed.

const T0 = new Date("2026-12-09T09:00:00.000Z").getTime();
let now = T0;
let dir = "";
let isHeld = false;
let inLock = false;
let made: string[] = [];
let pages: { chat: string; limit: number; rows: number }[] = [];
/** How many messages each chat has after its style was made. */
let newMessages: Record<string, number> = {};
let cards: ReturnType<StyleRefreshDeps["cards"]> = [];

const ref = (chat: string) => chatRefOf("whatsapp", chat);
const fakeMessage = (chat: string): ChatMessage => ({
  at: "2026-12-09T09:00:00.000Z",
  call: null,
  chat,
  deleted: null,
  delivery: null,
  edited: null,
  files: [],
  fromMe: false,
  id: `${chat}:1`,
  kind: "text",
  link: null,
  reactions: [],
  replyTo: null,
  sender: "+66800000001",
  senderName: null,
  sticker: null,
  text: "",
});
const messaging: MessagingReads = {
  changed: () => ({ chats: [], messages: [], to: {} }),
  chatList: (_s, _b, o) =>
    (o?.chats ?? []).map((chat): ChatSummary => ({
      chat,
      isGroup: true,
      last: fakeMessage(chat),
      lastIncoming: null,
      members: ["+66800000001", "+66800000002"],
      name: chat,
      reactionsToHim: [],
    })),
  end: () => ({}),
  fileOf: () => undefined,
  page: (chat, _at, limit) => {
    const rows = Math.min(limit, newMessages[chat] ?? 0);
    pages.push({ chat, limit, rows });
    return Array.from({ length: rows }, () => fakeMessage(chat));
  },
  readChatKeyOf: () => (key) => key,
  readThrough: () => new Map(),
  versions: () => [],
};

const writeStyle = (target: string, built: number) =>
  Bun.write(
    communicationStylePath(target),
    JSON.stringify({
      built: new Date(built).toISOString(),
      inputs: "a",
      lines: [{ kind: "chat", quotes: [], text: "Short.", writer: "owner" }],
      madeBy: { engine: "claude", model: "m", prompt: "p", run: "r" },
      page: target,
      schemaVersion: 2,
    })
  );

let make: (w: Pick<StyleWant, "ref" | "sample">) => Promise<StyleMade>;
const deps = (): StyleRefreshDeps => ({
  cards: () => cards,
  changesPath: join(dir, "chat-changes.sqlite"),
  ownerRequestsPath: join(dir, "requests-for-owner.jsonl"),
  locked: async (run) => {
    if (isHeld) {
      return null;
    }
    inLock = true;
    try {
      return await run();
    } finally {
      inLock = false;
    }
  },
  make: (w) => make(w),
  messagingOf: () => messaging,
  now: () => new Date(now),
  people: () => Promise.resolve({ paged: new Set(), resolve: () => undefined }),
  wantsPath: join(dir, "style-wants.jsonl"),
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "style-refresh-"));
  now = T0;
  isHeld = false;
  made = [];
  pages = [];
  newMessages = {};
  cards = [];
  make = async (w) => {
    expect(inLock).toBe(true);
    made.push(w.ref);
    await writeStyle(w.ref, now);
    return "made";
  };
  const db = new Database(join(dir, "chat-changes.sqlite"));
  db.run(CHAT_CHANGES_SCHEMA);
  db.close();
});
afterEach(() => {
  rmSync(dir, { force: true, recursive: true });
  rmSync(COMMUNICATION_STYLES, { force: true, recursive: true });
});

const want = (chat: string, path = join(dir, "style-wants.jsonl")) =>
  styleOrWant(ref(chat), ref(chat), new Date(now), () => new Set(), {
    hasWriting: () => true,
    path,
  });
const messageMoved = (...chats: string[]) => {
  const db = new Database(join(dir, "chat-changes.sqlite"));
  const insert = db.query(
    "insert into changes (at, chat, source, changes) values (?, ?, 'whatsapp', ?)"
  );
  for (const chat of chats) {
    insert.run(
      new Date(now).toISOString(),
      ref(chat),
      JSON.stringify(["message"])
    );
  }
  db.close();
};
const ownerRequestLine = (line: {
  id: string;
  kind: "sent" | "draft-edited";
  [field: string]: unknown;
}) => {
  const fields =
    line.kind === "sent"
      ? { eventId: "made-up-message" }
      : { bubblesByOwner: [0] };
  const stored = SubmittedRequestEvent.parse({
    at: new Date(now).toISOString(),
    schemaVersion: 3,
    ...fields,
    ...line,
    ...(typeof line.draft === "object" && line.draft !== null
      ? { draft: { to: "Avery", ...line.draft } }
      : {}),
  });
  appendFileSync(
    join(dir, "requests-for-owner.jsonl"),
    `${JSON.stringify(stored)}\n`
  );
};

test("styles-written-only-under-lock: a want is made only under the lock, once, however many asked; a want appended while the file is rewritten is kept", async () => {
  const pass = styleRefresher(deps());
  await want("g1");
  // A second process's read of the same chat: one want line, read as being made.
  await want("g1");
  expect(readStyleWants(deps().wantsPath)).toHaveLength(1);
  isHeld = true;
  await pass();
  expect(made).toEqual([]);
  isHeld = false;
  // Another process appends a want for another chat while this one is being made.
  const first = make;
  make = async (w) => {
    await want("g2");
    return await first(w);
  };
  await Promise.all([pass(), pass()]);
  expect(made).toEqual([ref("g1")]);
  expect(readStyleWants(deps().wantsPath).map((w) => w.ref)).toEqual([
    ref("g2"),
  ]);
  make = first;
  await pass();
  expect(made).toEqual([ref("g1"), ref("g2")]);
  expect(readStyleWants(deps().wantsPath)).toEqual([]);
});

test("a want whose call keeps failing is tried three times in all, stops holding drafts after 30 minutes, is wanted no more until it is dropped a day on", async () => {
  const pass = styleRefresher(deps());
  const path = deps().wantsPath;
  make = (w) => {
    made.push(w.ref);
    return Promise.resolve("failed");
  };
  await want("g1");
  for (let i = 0; i < 6; i += 1) {
    await pass();
    now += 10 * MIN;
  }
  expect(made).toEqual([ref("g1"), ref("g1"), ref("g1")]);
  // Past 30 minutes, drafts take "none" and a read appends no other want.
  const readWants = () => readStyleWants(path);
  expect(styleForChat(ref("g1"), readWants, new Date(now))).toEqual({
    digest: "none",
    lines: [],
  });
  expect(await want("g1")).toEqual({ digest: "none", lines: [] });
  expect(readWants()).toHaveLength(1);
  now = T0 + DAY;
  await pass();
  expect(readWants()).toEqual([]);
  expect(made).toHaveLength(3);
});

test("style-refresh-on-events: his sends debounce 10 min after the last, the 30th new message 10 min after it, once a day per target, 20 an hour", async () => {
  const pass = styleRefresher(deps());
  await writeStyle(ref("typed"), T0 - 2 * DAY);
  await writeStyle(ref("busy"), T0 - 2 * DAY);
  await pass(); // The first pass takes where the files end: history is no news.
  // Two typed sends 5 minutes apart: one refresh, 10 minutes after the last.
  cards = [1, 2].map((n) => ({
    draft: { channel: "whatsapp", chat: "typed", to: "x" },
    id: `dec_00000000000${n}`,
    origin: "typed" as const,
  }));
  ownerRequestLine({ id: "dec_000000000001", kind: "sent" });
  await pass();
  now = T0 + 5 * MIN;
  ownerRequestLine({ id: "dec_000000000002", kind: "sent" });
  await pass();
  now = T0 + 10 * MIN;
  await pass();
  expect(made).toEqual([]);
  now = T0 + 15 * MIN;
  await pass();
  expect(made).toEqual([ref("typed")]);
  // A hand edit the same day: none, the style is a day from being made again.
  ownerRequestLine({
    draft: {
      channel: "whatsapp",
      chat: "typed",
      text: "My own made-up words",
      to: "A made-up chat",
    },
    id: "dec_000000000003",
    kind: "draft-edited",
  });
  await pass();
  now = T0 + 30 * MIN;
  await pass();
  expect(made).toEqual([ref("typed")]);
  // 29 new messages: nothing; the 30th: one refresh 10 minutes after it.
  newMessages.busy = 29;
  messageMoved("busy");
  await pass();
  newMessages.busy = 30;
  messageMoved("busy");
  await pass();
  now = T0 + 39 * MIN;
  await pass();
  expect(made).toEqual([ref("typed")]);
  now = T0 + 40 * MIN;
  await pass();
  expect(made).toEqual([ref("typed"), ref("busy")]);
  // 21 chats due at once: 18 more this hour beside the two above (20), the rest as the hour moves on.
  const many = Array.from({ length: 21 }, (_, i) => `c${i}`);
  for (const c of many) {
    await writeStyle(ref(c), T0 - 2 * DAY);
    newMessages[c] = 30;
  }
  messageMoved(...many);
  await pass();
  now = T0 + 50 * MIN;
  await pass();
  expect(made).toHaveLength(20);
  // An hour on from the first of them, room for one; from the last, for the rest.
  now = T0 + 16 * MIN + HOUR;
  await pass();
  expect(made).toHaveLength(21);
  now = T0 + 51 * MIN + HOUR;
  await pass();
  expect(made).toHaveLength(23);
});

test("style-refresh-on-events: a pass at 10 years of history reads only the chats that changed, at most 30 rows each", async () => {
  const pass = styleRefresher(deps());
  // Ten years of facts behind the cursor.
  const db = new Database(join(dir, "chat-changes.sqlite"));
  const insert = db.query(
    "insert into changes (at, chat, source, changes) values (?, 'chat:whatsapp|old', 'whatsapp', '[\"message\"]')"
  );
  db.transaction(() => {
    for (let i = 0; i < 50_000; i += 1) {
      insert.run(new Date(T0 - 10 * 365 * DAY + i * HOUR).toISOString());
    }
  })();
  db.close();
  for (const c of ["a", "b"]) {
    await writeStyle(ref(c), T0 - 2 * DAY);
    newMessages[c] = 10 * 365 * 40;
  }
  await pass();
  expect(pages).toEqual([]);
  messageMoved("a", "b");
  await pass();
  expect(pages).toEqual([
    { chat: "a", limit: 30, rows: 30 },
    { chat: "b", limit: 30, rows: 30 },
  ]);
});

test("style-refresh-cursor-reset: replacing requests-for-owner.jsonl takes EOF and triggers no historical model re-run", async () => {
  await writeStyle(ref("a"), T0 - 2 * DAY);
  cards = [
    {
      draft: { channel: "whatsapp", chat: "a", to: "Avery" },
      id: "dec_0123456789ab",
      origin: "typed",
    },
  ];
  const pass = styleRefresher(deps());
  const sent = SubmittedRequestEvent.parse({
    at: new Date(now).toISOString(),
    eventId: "made-up-message",
    id: "dec_0123456789ab",
    kind: "sent",
    schemaVersion: 3,
  });
  const { ownerRequestsPath } = deps();
  const line = JSON.stringify(sent);
  // Parsing even one historical line would throw, both at startup and on replacement.
  const historicalRows = 10_000;
  const history = "invalid history\n".repeat(historicalRows);
  writeWhole(ownerRequestsPath, `${history}${line}\n`);
  await pass();
  writeWhole(ownerRequestsPath, `${history}${line}\n${line}\n`);
  await pass();
  now += 10 * MIN;
  await pass();
  expect(made).toEqual([]);

  await appendFile(ownerRequestsPath, "invalid append\n");
  await expect(pass()).rejects.toThrow("line 10003");
  // Truncate in place and finish the new event on the next pass.
  await Bun.write(ownerRequestsPath, `old\n${line.slice(0, -1)}`);
  await pass();
  await appendFile(ownerRequestsPath, "}\n");
  await pass();
  now += 10 * MIN;
  await pass();
  expect(made).toStrictEqual([ref("a")]);
});
