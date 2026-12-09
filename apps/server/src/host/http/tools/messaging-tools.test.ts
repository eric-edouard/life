import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AuthInfo } from "@modelcontextprotocol/server";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { parseChatFileToken } from "../../../core/chat-file-token";
import { digest } from "../../../core/hash";
import { OWNER_CHANGES } from "../../../core/owner-changes";
import { setSettings, settings } from "../../../core/settings";
import { CHAT_SEARCH, indexChatsOnce } from "../../../memory/chat-search-index";
import { cutOf, type Deletions, NO_DELETIONS } from "../../../memory/deletions";
import { chatRefOf } from "../../../memory/refs";
import { NO_MESSAGE_ACTS } from "../../../sources/chat-takes";
import type { ChatTakes, SendPath } from "../../../sources/contract";
import { toAppleNs } from "../../../sources/imessage";
import { imessageMessaging } from "../../../sources/imessage-chats";
import { whatsappSource } from "../../../sources/whatsapp-source";
import { expectWire } from "../../../test-data/connector/wire-fixture";
import { fakeMessaging, fakePeople } from "../../../test-data/messaging-fake";
import type { ChatReadDeps, MessagingSource } from "../../chat-fold";
import { CHAT_MARKS, CHAT_READ_THROUGH } from "../../chat-marks";
import {
  type SuggestionChat,
  type SuggestionDeps,
  suggestionPushIdOf,
  suggestionsFor,
} from "../../quick-suggestions";
import { recordSuggestionPush } from "../../suggestion-sync";
import type { TranslateDeps } from "../../translate-text";
import { lifeServerOf, NOT_HIS, tool } from "../mcp-tool";
import { messagingToolsOf } from "./messaging-tools";

// The Messaging tools (host/http/tools/messaging-tools.ts) on made-up chats: his token only, every app on it served;
// a page's files as sealed chat file tokens; search never answers his hidden messages; and with no messaging source,
// only the chat list, empty. Each answer is the wire fixture Kit decodes.

const KEY = "33".repeat(32);
const BEN = "33600000001@s.whatsapp.net";
const id = (n: string) => `whatsapp:${BEN}/${n}`;
const AT = "2026-12-09T09:12:00.000Z";

let wa: ReturnType<typeof fakeMessaging>;
let sources: MessagingSource[];
let deletions: Deletions;
let cards: ReturnType<ChatReadDeps["cards"]>;
/** One answered card his phone sent into Ben's chat: the page names the message it sent (`sentByCard`). */
const SENT_CARDS = [
  {
    draft: { channel: "whatsapp", chat: BEN, text: "Dinner on friday?" },
    id: "dec_00000000000c",
    send: {
      at: "2026-12-09T09:11:00.000Z",
      eventId: id("1"),
      kind: "sent",
    },
    state: "answered",
  },
] as unknown as ReturnType<ChatReadDeps["cards"]>;

const deps: ChatReadDeps = {
  cards: () => cards,
  chatPictures: () => ({}),
  decisionsStamp: () => "d0",
  deletions: () => deletions,
  fileTexts: () =>
    new Map([[`${id("0")}#1`, { text: "On arrive dans 10 minutes" }]]),
  now: () => new Date("2026-12-09T12:00:00.000Z"),
  people: () =>
    Promise.resolve(
      fakePeople(
        {
          "@ben": "person:ben",
          "+33600000001": "person:ben",
          "+33600000002": "person:cleo",
        },
        {
          "person:ben": { languages: ["fr"], name: "Ben", picture: "p_ben" },
          "person:cleo": { name: "Cleo", picture: "p_cleo" },
        }
      )
    ),
  peopleStamp: () => "s0",
  sources: () => sources,
  sync: (_after, names) => ({
    moved: [],
    reach: new Map(names.map((n) => [n, { state: "ok" as const }])),
    seq: 0,
  }),
};

const REF = chatRefOf("whatsapp", BEN);
let modelDir: string;
let reply: unknown;
let translated: unknown[];
const chatNow = (ref: string) =>
  Promise.resolve(
    ref === REF
      ? {
          chat: {
            isGroup: false,
            languages: ["fr"],
            marks: undefined,
            matter: null,
            messages: wa.reads.page(BEN, {}, 30),
            name: "Ben",
            notify: "on",
            ownerNames: ["Tom"],
            person: "person:ben",
            ref,
            source: "whatsapp",
          } satisfies SuggestionChat,
          key: `whatsapp ${BEN}`,
        }
      : undefined
  );
const SHORT = {
  kind: "chat" as const,
  quotes: [],
  text: "Short.",
  writer: "owner" as const,
};
const style = () => Promise.resolve({ digest: "s1", lines: [SHORT] });
const suggestions = (): SuggestionDeps => ({
  ask: () => Promise.resolve(reply),
  cards: () => [],
  chat: chatNow,
  dir: modelDir,
  now: deps.now,
  owner: () => ({ languages: ["en"], translateInto: "en" }),
  style,
});
const translate: TranslateDeps = {
  ask: (input) => {
    translated.push(input);
    return Promise.resolve({ text: "ส่งให้แล้วนะครับ" });
  },
  chat: chatNow,
  style,
};
const model = () => ({
  pushes: join(modelDir, "pushes.json"),
  suggestions: suggestions(),
  translate,
});

beforeEach(() => {
  cards = SENT_CARDS;
  modelDir = mkdtempSync(join(tmpdir(), "suggestions-"));
  reply = {
    needed: true,
    suggestions: [
      {
        bubbles: ["Parfait", "à 8h alors"],
        translations: ["Perfect", "8 then"],
      },
    ],
  };
  translated = [];
  deletions = NO_DELETIONS;
  wa = fakeMessaging([{ chat: BEN, members: ["+33600000001"] }]);
  wa.add(BEN, {
    at: "2026-12-09T09:10:00.000Z",
    fromMe: true,
    id: id("1"),
    sender: "me",
    text: "Dinner on friday?",
  });
  wa.add(BEN, {
    at: AT,
    files: [
      {
        kind: "photo",
        mime: "image/jpeg",
        name: "IMG_1.jpg",
        path: "/made/up/IMG_1.jpg",
        present: true,
        ref: `${id("2")}#1`,
        size: 182_000,
      },
    ],
    id: id("2"),
    kind: "photo",
    link: {
      description: "A table for two",
      hasImage: true,
      title: "Chez Made-up",
      url: "https://example.com",
    },
    sender: "+33600000001",
    senderName: "Ben",
    text: "See you at dinner at 8",
  });
  wa.add(BEN, {
    at: "2026-12-09T09:13:00.000Z",
    id: id("3"),
    kind: "sticker",
    sender: "+33600000001",
    sticker: { alt: "😊", animated: true, format: "lottie" },
    text: "",
  });
  // A voice note Life heard: the page's `voice` (his "Dinner on friday?" is the card's send, its `sentByCard`).
  wa.add(BEN, {
    at: "2026-12-09T09:05:00.000Z",
    files: [
      {
        kind: "voice",
        mime: "audio/ogg",
        path: "/made/up/note.opus",
        present: true,
        ref: `${id("0")}#1`,
      },
    ],
    id: id("0"),
    kind: "voice",
    sender: "+33600000001",
    senderName: "Ben",
    text: "",
  });
  sources = [
    {
      appOpenUrl: whatsappSource.appOpenUrl,
      chatOpenOf: whatsappSource.chatOpenOf,
      label: "WhatsApp",
      messaging: {
        ...wa.reads,
        versions: (_chat, m) =>
          m === id("2")
            ? [
                { at: AT, text: "See you at 8" },
                {
                  at: "2026-12-09T09:14:00.000Z",
                  text: "See you at dinner at 8",
                },
              ]
            : [],
      },
      name: "whatsapp",
      send: { takes: () => TAKES } as unknown as SendPath,
    },
  ];
});
const TAKES: ChatTakes = {
  edit: { maxAgeS: 900 },
  file: true,
  mentions: false,
  reaction: true,
  readReceipts: true,
  reply: true,
  typing: true,
  unsend: { maxAgeS: 172_800 },
};
afterEach(() => {
  for (const f of [CHAT_MARKS, CHAT_READ_THROUGH, OWNER_CHANGES, CHAT_SEARCH]) {
    rmSync(f, { force: true });
  }
});

const META = {
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" },
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
};
const HIS_APP: AuthInfo = {
  clientId: "made-up-claude-connector",
  extra: {},
  scopes: [],
  token: "t",
};
const AGENT: AuthInfo = { ...HIS_APP, extra: { agent: "agt_madeup" } };

/** A connector of the Messaging tools over `deps`, and one call to it as `auth`. */
async function call(
  name: string,
  args: Record<string, unknown>,
  auth = HIS_APP
) {
  const server = lifeServerOf(
    "connector",
    new McpServer({ name: "test", version: "1" })
  );
  for (const t of messagingToolsOf(deps, KEY, model())) {
    tool(server, t);
  }
  const res = await createMcpHandler(() => server.mcp).fetch(
    new Request("https://life.example.test/mcp", {
      body: JSON.stringify({
        id: 1,
        jsonrpc: "2.0",
        method: name === "tools/list" ? name : "tools/call",
        params:
          name === "tools/list"
            ? { _meta: META }
            : { _meta: META, arguments: args, name },
      }),
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        "mcp-method": name === "tools/list" ? name : "tools/call",
        ...(name === "tools/list" ? {} : { "mcp-name": name }),
        "mcp-protocol-version": "2026-07-28",
      },
      method: "POST",
    }),
    { authInfo: auth }
  );
  const body = await res.text();
  const data = body.split("\n").find((l) => l.startsWith("data:"));
  const parsed = JSON.parse(data ? data.slice(5) : body);
  if (!parsed.result) {
    throw new Error(body);
  }
  return parsed.result;
}

const answerOf = async (name: string, args: Record<string, unknown>) => {
  const r = await call(name, args);
  expect(r.isError, r.content?.[0]?.text).toBe(false);
  return JSON.parse(r.content[0].text);
};

/** An answer with each sealed token as one placeholder (each seal takes a fresh IV). */
const steadyTokens = (a: unknown) =>
  JSON.parse(JSON.stringify(a).replace(/cf_[\w-]+/g, "cf_token"));

const ARGS: Record<string, Record<string, unknown>> = {
  change_chat_marks: {
    chats: [{ chat: chatRefOf("whatsapp", BEN) }],
    pinned: 1,
  },
  read_chat_list: {},
  read_chat_page: { chat: chatRefOf("whatsapp", BEN) },
  read_message_versions: { message: `msg:whatsapp|${id("2")}` },
  read_quick_suggestions: { chat: chatRefOf("whatsapp", BEN) },
  read_voice_note_words: { message: `msg:whatsapp|${id("1")}` },
  search_chat_messages: { q: "dinner" },
  translate_text: {
    chat: chatRefOf("whatsapp", BEN),
    into: "th",
    text: "I sent it",
  },
};

test("messaging-his-only: every Messaging tool refuses an agent's token and serves any app on his token, a model's connector included", async () => {
  for (const [name, args] of Object.entries(ARGS)) {
    // biome-ignore lint/performance/noAwaitInLoops: one tool at a time, each its own server
    const agent = await call(name, args, AGENT);
    expect(agent.isError).toBe(true);
    expect(agent.content[0].text).toBe(NOT_HIS);
    const his = await call(name, args);
    expect(his.isError, name).toBe(false);
  }
});

// typed-card-only-from-his-app: his phone's sign-in alone sends from Messaging; any other app on his token reads only.
test("read_chat_list says sendsFromHere only to his phone's token (the `phone` claim)", async () => {
  const phone = { ...HIS_APP, extra: { phone: true } };
  // His made-up entry has no languages: null, nothing translated.
  expect((await answerOf("read_chat_list", {})).owner).toEqual({
    languages: null,
    sendsFromHere: false,
    translateInto: "en",
  });
  const fromPhone = JSON.parse(
    (await call("read_chat_list", {}, phone)).content[0].text
  );
  expect(fromPhone.owner.sendsFromHere).toBe(true);
  // Paired again as his phone (same client), a cached version from before is no longer current.
  const before = await answerOf("read_chat_list", {});
  const again = JSON.parse(
    (await call("read_chat_list", { ifNot: before.version }, phone)).content[0]
      .text
  );
  expect(again.owner.sendsFromHere).toBe(true);
});

test("chat-list-offered-with-no-source: with no messaging source only read_chat_list is offered, and it answers no chats", async () => {
  sources = [];
  const listed = await call("tools/list", {});
  expect(listed.tools.map((t: { name: string }) => t.name)).toEqual([
    "read_chat_list",
  ]);
  const answer = await answerOf("read_chat_list", {});
  expect(answer).toMatchObject({
    archivedCount: 0,
    chats: [],
    earlier: null,
    networkReach: [],
    unreadChats: 0,
  });
  expectWire("read_chat_list_no_source", answer);
});

test("read_chat_page gives every file, link image and sticker as a sealed token naming its message and part, never a Mac path", async () => {
  const page = await answerOf("read_chat_page", ARGS.read_chat_page as never);
  const text = JSON.stringify(page);
  expect(text).not.toContain("/made/up");
  const [sticker, photo] = page.messages;
  const named = (t: string) => parseChatFileToken(t, KEY);
  expect(named(photo.files[0].token)).toEqual({
    c: BEN,
    i: id("2"),
    p: { file: 0 },
    s: "whatsapp",
  });
  expect(photo.files[0]).not.toContainKey("part");
  expect(named(photo.link.image)?.p).toBe("preview");
  expect(photo.link).not.toContainKey("hasImage");
  expect(named(sticker.sticker.token)?.p).toBe("sticker");
  // Sealed under another key, a token opens to nothing.
  expect(
    parseChatFileToken(photo.files[0].token, "44".repeat(32))
  ).toBeUndefined();
  expectWire("read_chat_page", steadyTokens(page));
  expectWire("read_chat_list", await answerOf("read_chat_list", {}));
});

test("chat-file-part-after-deleted-sibling: a file's token names its stored file when a file before it was deleted on its own", async () => {
  const photo = (n: number) => ({
    kind: "photo" as const,
    mime: "image/jpeg",
    name: `IMG_${n}.jpg`,
    path: `/made/up/IMG_${n}.jpg`,
    present: true,
    ref: `${id("4")}#${n}`,
    size: 1000,
  });
  wa.add(BEN, {
    at: "2026-12-09T09:14:00.000Z",
    files: [photo(0), photo(1), photo(2)],
    id: id("4"),
    kind: "photo",
    sender: "+33600000001",
    text: "",
  });
  deletions = { ...NO_DELETIONS, refs: new Set([`file:${id("4")}#1`]) };
  const page = await answerOf("read_chat_page", ARGS.read_chat_page as never);
  const shown = page.messages.find(
    (m: { id: string }) => m.id === `msg:whatsapp|${id("4")}`
  );
  expect(shown.files.map((f: { name: string }) => f.name)).toEqual([
    "IMG_0.jpg",
    "IMG_2.jpg",
  ]);
  expect(
    shown.files.map(
      (f: { token: string }) => parseChatFileToken(f.token, KEY)?.p
    )
  ).toEqual([{ file: 0 }, { file: 2 }]);
});

test("read_message_versions gives an edited message's texts oldest first, none once he deleted it", async () => {
  const versions = await answerOf(
    "read_message_versions",
    ARGS.read_message_versions as never
  );
  expect(versions.versions.map((v: { text: string }) => v.text)).toEqual([
    "See you at 8",
    "See you at dinner at 8",
  ]);
  expectWire("read_message_versions", versions);
  deletions = { ...NO_DELETIONS, refs: new Set([`msg:whatsapp|${id("2")}`]) };
  expect(
    await answerOf("read_message_versions", ARGS.read_message_versions as never)
  ).toEqual({ versions: [] });
});

test("search_chat_messages never answers his hidden messages; change_chat_marks answers the marks now", async () => {
  indexChatsOnce(sources, NO_DELETIONS);
  const found = await answerOf("search_chat_messages", { q: "dinner" });
  expect(
    found.hits.map((h: { message: { id: string } }) => h.message.id)
  ).toEqual([`msg:whatsapp|${id("2")}`, `msg:whatsapp|${id("1")}`]);
  expect(found.hits[0].chat).toMatchObject({
    name: "Ben",
    ref: chatRefOf("whatsapp", BEN),
  });
  expectWire("search_chat_messages", found);
  const marks = await answerOf("change_chat_marks", {
    chats: [{ chat: chatRefOf("whatsapp", BEN) }],
    hide: [`msg:whatsapp|${id("2")}`],
  });
  expectWire("change_chat_marks", marks);
  const after = await answerOf("search_chat_messages", { q: "dinner" });
  expect(
    after.hits.map((h: { message: { id: string } }) => h.message.id)
  ).toEqual([`msg:whatsapp|${id("1")}`]);
});

// The chat wire as Kit decodes it: merged rows, archived rows, a person's page, a page around a message, every kind of
// message on one page and a name match in search, each a fixture.

const GROUP = "120360000000000001@g.us";
const BEN_TG = "4400000001";
const MUTED = "2026-12-10T09:00:00.000Z";

/** Ben's WhatsApp chat beside a group that never merges, and Ben on Telegram too. */
function addOtherChats() {
  const group = fakeMessaging([
    {
      chat: GROUP,
      isGroup: true,
      members: ["+33600000001", "+33600000002"],
      name: "Dinner club",
    },
  ]);
  group.add(GROUP, {
    at: "2026-12-09T08:00:00.000Z",
    id: `whatsapp:${GROUP}/1`,
    sender: "+33600000002",
    senderName: "Cleo",
    text: "Who's in for dinner?",
  });
  const tg = fakeMessaging([{ chat: BEN_TG, members: ["@ben"] }]);
  tg.add(BEN_TG, {
    at: "2026-12-09T09:20:00.000Z",
    id: `telegram:${BEN_TG}/7`,
    sender: "@ben",
    senderName: "Ben",
    text: "On my way",
  });
  tg.through(BEN_TG, {
    mine: { at: "2026-12-09T09:20:00.000Z", id: `telegram:${BEN_TG}/7` },
    unread: 0,
  });
  wa.through(BEN, {
    mine: { at: AT, id: id("2") },
    unread: 1,
  });
  const [whatsapp] = sources as [MessagingSource];
  const reads = whatsapp.messaging;
  sources = [
    {
      ...whatsapp,
      messaging: {
        ...reads,
        chatList: (since, before, options) =>
          [
            ...reads.chatList(since, before, options),
            ...group.reads.chatList(since, before, options),
          ].sort((a, b) => b.last.at.localeCompare(a.last.at)),
        page: (chat, at, limit) =>
          chat === GROUP
            ? group.reads.page(chat, at, limit)
            : reads.page(chat, at, limit),
      },
    },
    { label: "Telegram", messaging: tg.reads, name: "telegram" },
  ];
}

test("the chat list's wire: merged rows (one per person, a group never merged), and the archived rows", async () => {
  addOtherChats();
  const merged = await answerOf("read_chat_list", { merged: true });
  expect(
    merged.chats.map((r: { name: string; ref: string | null }) => [
      r.name,
      r.ref,
    ])
  ).toEqual([
    ["Ben", null],
    ["Dinner club", chatRefOf("whatsapp", GROUP)],
  ]);
  expect(merged.chats[0].merged).toHaveLength(2);
  expectWire("read_chat_list_merged", merged);
  await answerOf("change_chat_marks", {
    archived: true,
    chats: [{ chat: chatRefOf("whatsapp", GROUP) }],
    mutedUntil: MUTED,
  });
  const archived = await answerOf("read_chat_list", { archived: true });
  expect(archived.archivedCount).toBe(1);
  expect(archived.chats.map((r: { name: string }) => r.name)).toEqual([
    "Dinner club",
  ]);
  expectWire("read_chat_list_archived", archived);
});

test("a chat page's head carries its Life-only marks, whether or not a list row of it is loaded: a merged page's folded as its row's", async () => {
  addOtherChats();
  await answerOf("change_chat_marks", {
    archived: true,
    chats: [{ chat: chatRefOf("whatsapp", BEN) }],
    mutedUntil: MUTED,
    pinned: 1,
  });
  await answerOf("change_chat_marks", {
    chats: [{ chat: chatRefOf("telegram", BEN_TG) }],
    markedUnread: true,
  });
  await answerOf("change_chat_marks", {
    chats: [{ chat: chatRefOf("whatsapp", BEN) }],
    notify: "quiet",
  });
  await answerOf("change_chat_marks", { notify: "off", person: "person:ben" });
  // A network's pick answers its scope's marks as they now stand: the phone's proof it was kept.
  expectWire(
    "change_chat_marks_source",
    await answerOf("change_chat_marks", { notify: "quiet", source: "whatsapp" })
  );
  const chat = await answerOf("read_chat_page", {
    chat: chatRefOf("whatsapp", BEN),
  });
  expect(chat.chat.marks).toEqual({
    archived: true,
    markedUnread: false,
    mutedUntil: MUTED,
    notify: "quiet",
    pinned: 1,
  });
  // notify-settings-scoped: a 1:1's sheet shows his notify mark on its person too.
  expect(chat.chat.personNotify).toEqual({
    notify: "off",
    person: "person:ben",
  });
  const person = await answerOf("read_chat_page", { person: "person:ben" });
  expect(person.chat.marks).toEqual({
    archived: false,
    markedUnread: true,
    mutedUntil: MUTED,
    notify: "quiet",
    pinned: 1,
  });
  expect(person.chat.personNotify).toEqual({
    notify: "off",
    person: "person:ben",
  });
});

test("the chat page's wire: a person's chats merged, and a page around one message with both cursors", async () => {
  addOtherChats();
  const person = await answerOf("read_chat_page", { person: "person:ben" });
  expect(
    person.chat.merged.map((m: { mine: string | null; ref: string }) => [
      m.ref,
      m.mine,
    ])
  ).toEqual([
    [chatRefOf("telegram", BEN_TG), `msg:telegram|telegram:${BEN_TG}/7`],
    [chatRefOf("whatsapp", BEN), `msg:whatsapp|${id("2")}`],
  ]);
  expectWire("read_chat_page_person", steadyTokens(person));
  for (const n of ["4", "5", "6"]) {
    wa.add(BEN, {
      at: `2026-12-09T09:1${n}:00.000Z`,
      id: id(n),
      sender: "+33600000001",
      text: `Message ${n}`,
    });
  }
  const around = await answerOf("read_chat_page", {
    around: `msg:whatsapp|${id("3")}`,
    chat: chatRefOf("whatsapp", BEN),
    limit: 3,
  });
  expect(around.earlier).not.toBeNull();
  expect(around.later).not.toBeNull();
  expectWire("read_chat_page_around", steadyTokens(around));
});

test("the chat page's wire holds every kind: files, stickers of each format, a call, deleted, edited, hidden, reactions, a reply, a voice note", async () => {
  const ben = (n: string, at: string, m: Record<string, unknown>) =>
    wa.add(BEN, {
      at: `2026-12-09T10:${at}:00.000Z`,
      id: id(n),
      sender: "+33600000001",
      senderName: "Ben",
      text: "",
      ...m,
    });
  const sticker = (n: string, format: string, mime: string, name: string) =>
    ben(n, n, {
      files: [
        {
          kind: "sticker",
          mime,
          name,
          path: `/made/up/${name}`,
          present: true,
          ref: `${id(n)}#0`,
        },
      ],
      kind: "sticker",
      sticker: { alt: "🎉", animated: format !== "image", format },
    });
  sticker("10", "image", "image/webp", "s.webp");
  sticker("11", "video", "video/webm", "s.webm");
  sticker("12", "lottie", "application/x-tgsticker", "s.tgs");
  sticker("13", "unknown", "application/octet-stream", "s.bin");
  ben("14", "14", {
    call: { missed: false, seconds: 125, video: true },
    kind: "call",
  });
  ben("15", "15", {
    deleted: { at: "2026-12-09T10:16:00.000Z" },
    text: "Forget what I said",
  });
  ben("17", "17", {
    edited: { approximate: false, at: "2026-12-09T10:18:00.000Z", versions: 2 },
    reactions: [
      { fromMe: true, key: "❤️", sender: "me" },
      { fromMe: false, key: "❤️", sender: "+33600000002" },
      { fromMe: false, key: "😂", sender: "+33600000001" },
    ],
    replyTo: id("1"),
    text: "Friday works, see you at 8",
  });
  ben("19", "19", { text: "Not for you to see" });
  ben("20", "20", {
    files: [
      {
        kind: "voice",
        mime: "audio/ogg",
        name: "voice.ogg",
        path: "/made/up/voice.ogg",
        present: true,
        ref: `${id("20")}#0`,
        size: 9000,
      },
    ],
    kind: "voice",
  });
  await answerOf("change_chat_marks", {
    chats: [{ chat: chatRefOf("whatsapp", BEN) }],
    hide: [`msg:whatsapp|${id("19")}`],
  });
  const page = await answerOf("read_chat_page", {
    chat: chatRefOf("whatsapp", BEN),
  });
  const byId = (n: string) =>
    page.messages.find((m: { id: string }) => m.id === `msg:whatsapp|${id(n)}`);
  expect(byId("13").sticker.format).toBe("unknown");
  expect(byId("15").deleted).not.toBeNull();
  expect(byId("15").text).toBe("Forget what I said");
  expect(byId("17").reactions).toEqual([
    { count: 2, key: "❤️", mine: true, names: ["You", "Cleo"] },
    { count: 1, key: "😂", mine: false, names: ["Ben"] },
  ]);
  expect(byId("17").replyTo).toMatchObject({
    id: `msg:whatsapp|${id("1")}`,
    senderName: "You",
  });
  expect(byId("19").hidden).toBe(true);
  expectWire("read_chat_page_kinds", steadyTokens(page));
});

test("search's wire names the chats called like the words", async () => {
  addOtherChats();
  indexChatsOnce(sources, NO_DELETIONS);
  const found = await answerOf("search_chat_messages", { q: "dinner" });
  expect(found.chats.map((c: { name: string }) => c.name)).toEqual([
    "Dinner club",
  ]);
  expectWire("search_chat_messages_names", found);
});

test("the chat page's wire: what a chat takes from its send path, and its open card replying to a message", async () => {
  const takes: ChatTakes = {
    ...NO_MESSAGE_ACTS,
    file: true,
    mentions: false,
    reaction: ["👍", "❤️"],
    reply: true,
  };
  sources = sources.map((s) => ({
    ...s,
    send: { takes: () => takes } as unknown as SendPath,
  }));
  cards = [
    {
      draft: {
        channel: "whatsapp",
        chat: BEN,
        onMessage: id("2"),
        text: "Perfect, see you there",
        to: "Ben",
      },
      id: "dec_000000000001",
      matter: "mat_000000000001",
      options: [
        { id: "send", label: "Send", outgoing: true },
        { icon: "drop", id: "drop", label: "Don't send" },
      ],
      state: "open",
    } as unknown as (typeof cards)[number],
  ];
  const page = await answerOf("read_chat_page", ARGS.read_chat_page as never);
  expect(page.chat.takes).toEqual(takes);
  expect(page.draft).toEqual({
    bubbles: ["Perfect, see you there"],
    by: "agent",
    decision: "dec_000000000001",
    matter: "mat_000000000001",
    notSent: null,
    onMessage: id("2"),
    options: [
      { id: "send", label: "Send", outgoing: true },
      { id: "drop", label: "Don't send", outgoing: null },
    ],
    reaction: null,
    remainderOf: null,
    translations: null,
  });
  expectWire("read_chat_page_draft", steadyTokens(page));
});

test("multi-bubble-remainder-never-resends: the page's draft names a remainder card's original (`remainderOf`) and why its bubbles stopped (`notSent`), so a phone that lost the answer still draws its Not sent bubbles", async () => {
  const draft = { channel: "whatsapp", chat: BEN, to: "Ben" };
  const cards = [
    {
      draft: { ...draft, bubbles: ["Hi", "On my way", "5 min"] },
      id: "dec_00000000000a",
      send: {
        error:
          "may have gone: 1 of its 3 parts were sent, the next was not sent (Ben wrote since you started typing)",
        kind: "send-failed",
        stopped: { of: 3, sent: 1, why: "Ben wrote since" },
      },
      state: "answered",
    },
    {
      draft: { ...draft, bubbles: ["On my way", "5 min"] },
      id: "dec_00000000000b",
      options: [
        { id: "send", label: "Send", outgoing: true },
        { id: "later", label: "Later" },
      ],
      remainderOf: "dec_00000000000a",
      state: "open",
    },
  ] as unknown as ReturnType<ChatReadDeps["cards"]>;
  const was = { cards: deps.cards, stamp: deps.decisionsStamp };
  deps.cards = () => cards;
  deps.decisionsStamp = () => "d-remainder";
  try {
    const page = await answerOf("read_chat_page", ARGS.read_chat_page as never);
    expect(page.draft).toMatchObject({
      bubbles: ["On my way", "5 min"],
      decision: "dec_00000000000b",
      notSent: "Ben wrote since",
      // A remainder card is in no `read_thread`: its answers come with it.
      options: [
        { id: "send", label: "Send", outgoing: true },
        { id: "later", label: "Later", outgoing: null },
      ],
      remainderOf: "dec_00000000000a",
    });
    expectWire("read_chat_page_remainder", page.draft);
  } finally {
    deps.cards = was.cards;
    deps.decisionsStamp = was.stamp;
  }
});

test("voice-note-words-timed: read_voice_note_words gives the voice server's words and times as they are, his token only; a note he deleted or cut calls nothing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "voice-note-"));
  const path = join(dir, "note.ogg");
  writeFileSync(path, "OggS made-up");
  wa.add(BEN, {
    at: "2026-12-09T09:20:00.000Z",
    files: [
      {
        kind: "voice",
        mime: "audio/ogg",
        name: "note.ogg",
        path,
        present: true,
        ref: `${id("5")}#1`,
        size: 12,
      },
    ],
    id: id("5"),
    kind: "voice",
    sender: "+33600000001",
    senderName: "Ben",
    text: "",
  });
  const heard = {
    text: "Bonjour Ben",
    words: [
      [0, 420, 7],
      [430, 910, 4],
    ],
  };
  const asked: string[] = [];
  const old = settings().voice;
  const token = process.env.VOICE_TOKEN;
  setSettings({ voice: { url: "https://voice.example" } });
  process.env.VOICE_TOKEN = "made-up-token";
  const fetch = spyOn(globalThis, "fetch").mockImplementation(((
    input: string | URL | Request
  ) => {
    const url = new URL(String(input));
    asked.push(url.searchParams.get("key") ?? "");
    return Promise.resolve(Response.json(heard));
  }) as typeof globalThis.fetch);
  try {
    const args = { message: `msg:whatsapp|${id("5")}` };
    const agent = await call("read_voice_note_words", args, AGENT);
    expect(agent.content[0].text).toBe(NOT_HIS);
    const words = await answerOf("read_voice_note_words", args);
    expect(words).toEqual(heard);
    expect(asked).toEqual([digest("sha256", "OggS made-up", 64)]);
    expectWire("read_voice_note_words", words);
    const ref = `msg:whatsapp|${id("5")}`;
    deletions = {
      ...NO_DELETIONS,
      cuts: new Map([[ref, [cutOf(ref, "Bonjour Ben", 8, 11)]]]),
    };
    expect(await answerOf("read_voice_note_words", args)).toEqual({
      text: "",
      words: [],
    });
    deletions = { ...NO_DELETIONS, refs: new Set([ref]) };
    expect(await answerOf("read_voice_note_words", args)).toEqual({
      text: "",
      words: [],
    });
    expect(asked).toHaveLength(1);
  } finally {
    fetch.mockRestore();
    setSettings({ voice: old });
    process.env.VOICE_TOKEN = token;
    rmSync(dir, { force: true, recursive: true });
  }
});

test("read_voice_note_words resolves an iMessage voice note's chat from its guid", async () => {
  const dir = mkdtempSync(join(tmpdir(), "imessage-voice-note-"));
  const notePath = join(dir, "note.ogg");
  writeFileSync(notePath, "OggS imessage made-up");
  const dbPath = join(dir, "chat.db");
  const db = new Database(dbPath);
  const atNs = toAppleNs(new Date("2026-12-09T09:20:00.000Z"));
  db.run(`create table message (ROWID integer primary key, guid text, date integer, is_from_me integer default 0,
      text text, attributedBody blob, handle_id integer default 1, item_type integer default 0,
      associated_message_type integer default 0, associated_message_guid text, associated_message_emoji text,
      thread_originator_guid text, date_edited integer default 0, date_retracted integer default 0,
      message_summary_info blob, is_audio_message integer default 0, balloon_bundle_id text, payload_data blob,
      date_read integer default 0, date_delivered integer default 0, is_delivered integer default 0,
      is_read integer default 1);
    create table handle (ROWID integer primary key, id text);
    create table chat (ROWID integer primary key, chat_identifier text, display_name text, is_archived integer default 0,
      last_read_message_timestamp integer default 0);
    create table chat_message_join (chat_id integer, message_id integer, message_date integer);
    create table chat_handle_join (chat_id integer, handle_id integer);
    create table attachment (ROWID integer primary key, guid text, filename text, mime_type text, transfer_name text,
      total_bytes integer, is_sticker integer default 0, hide_attachment integer default 0,
      ck_sync_state integer default 0);
    create table message_attachment_join (message_id integer, attachment_id integer);
    insert into handle values (1, '+33600000001');
    insert into chat (ROWID, chat_identifier, display_name) values (1, '+33600000001', '');
    insert into chat_handle_join values (1, 1);`);
  db.run(
    "insert into message (ROWID, guid, date, is_audio_message) values (1, 'v1', ?, 1)",
    [atNs]
  );
  db.run("insert into chat_message_join values (1, 1, ?)", [atNs]);
  db.run(
    "insert into attachment (ROWID, guid, filename, mime_type, transfer_name, total_bytes) values (1, 'att1', ?, 'audio/ogg', 'note.ogg', 21)",
    [notePath]
  );
  db.run("insert into message_attachment_join values (1, 1)");
  db.close();
  sources.push({
    label: "iMessage",
    messaging: imessageMessaging({ path: dbPath }),
    name: "imessage",
  });
  const heard = {
    text: "Salut",
    words: [[0, 380, 5]],
  };
  const old = settings().voice;
  const token = process.env.VOICE_TOKEN;
  setSettings({ voice: { url: "https://voice.example" } });
  process.env.VOICE_TOKEN = "made-up-token";
  const fetch = spyOn(globalThis, "fetch").mockImplementation((() =>
    Promise.resolve(
      Response.json(heard)
    )) as unknown as typeof globalThis.fetch);
  try {
    expect(
      await answerOf("read_voice_note_words", {
        message: "msg:imessage|imessage:v1",
      })
    ).toEqual(heard);
    expect(
      await answerOf("read_voice_note_words", {
        message: "msg:imessage|imessage:missing",
      })
    ).toEqual({ text: "", words: [] });
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    fetch.mockRestore();
    setSettings({ voice: old });
    process.env.VOICE_TOKEN = token;
    rmSync(dir, { force: true, recursive: true });
  }
});

test("read_quick_suggestions answers a chat's suggestions, or its notification's by pushId with the last three messages; gone once the chat moved on", async () => {
  const ready = await answerOf("read_quick_suggestions", { chat: REF });
  expect(ready.state).toBe("ready");
  const made = await suggestionsFor(REF, model().suggestions);
  if (made.state !== "ready" || !made.file) {
    throw new Error("not made");
  }
  await recordSuggestionPush(made, made.file, deps.now(), model().pushes);
  const pushId = suggestionPushIdOf(REF, made.forMessage);
  const pushed = await answerOf("read_quick_suggestions", { pushId });
  expect(pushed.recent).toHaveLength(3);
  expectWire("read_quick_suggestions_ready", steadyTokens(pushed));
  // The list shows Life's suggestion as the chat's draft while no card holds it and its message is still the newest.
  const listed = await answerOf("read_chat_list", {});
  expect(listed.chats[0].draft).toEqual({
    by: "suggestion",
    decision: null,
    preview: "Parfait à 8h alors",
  });
  expectWire("read_chat_list_suggestion", listed);
  expectWire(
    "read_quick_suggestions_gone",
    await answerOf("read_quick_suggestions", { pushId: "p_unknown" })
  );
  wa.add(BEN, {
    at: "2026-12-09T09:30:00.000Z",
    id: id("9"),
    sender: "+33600000001",
    senderName: "Ben",
    text: "Actually 9?",
  });
  expect((await answerOf("read_quick_suggestions", { pushId })).state).toBe(
    "gone"
  );
  expect((await answerOf("read_chat_list", {})).chats[0].draft).toBeNull();
  reply = { needed: false };
  expectWire(
    "read_quick_suggestions_none",
    await answerOf("read_quick_suggestions", { chat: REF })
  );
});

test("translate_text writes his words in the chat's language from its style and last messages, storing nothing", async () => {
  const answer = await answerOf("translate_text", ARGS.translate_text as never);
  expect(translated).toHaveLength(1);
  expect(translated[0]).toMatchObject({
    into: "th",
    style: { lines: [SHORT] },
    text: "I sent it",
  });
  expectWire("translate_text", answer);
});
