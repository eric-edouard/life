import { describe, expect, it, setSystemTime, test } from "bun:test";

import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { parseChatFileToken } from "../../../core/chat-file-token";
import { NO_DELETIONS } from "../../../memory/corrections/deletions";
import { chatRefOf } from "../../../memory/refs/refs";
import { indexChatsOnce } from "../../../memory/search/chat-search-index";
import type {
  ChatTakes,
  SendPath,
} from "../../../sources/shared/chat-contract";
import { NO_MESSAGE_ACTS } from "../../../sources/shared/chat-takes";
import { expectWire } from "../../../test-data/connector/wire-fixture";
import { fakeMessaging } from "../../../test-data/messaging-fake";
import type { cards } from "../../../test-data/messaging-tools-test-harness";
import {
  AGENT,
  ARGS,
  AT,
  BEN,
  callTool,
  deps,
  HIS_APP,
  id,
  KEY,
  set,
  sources,
  steadyTokens,
  toolAnswerOf,
  useMessagingToolsSetup,
  wa,
} from "../../../test-data/messaging-tools-test-harness";
import { chatPushIdOf } from "../../messaging/message-notify";
import { lifeServerOf, notHis } from "../mcp-tool";
import { messagingToolsOf } from "./messaging-tools";

const CARD_VERSION_HEX = /^[0-9a-f]{16}$/;

const setupMessagingTools = useMessagingToolsSetup;
setupMessagingTools();

const ToolCallResult = z.object({
  content: z.array(z.object({ text: z.string() })),
  isError: z.boolean().default(false),
});
const ToolsListResult = z.object({
  tools: z.array(z.object({ name: z.string() })),
});
const ChatListAnswer = z
  .object({
    archivedCount: z.number().optional(),
    chats: z.array(
      z
        .object({
          merged: z.array(z.unknown()).nullish(),
          name: z.string(),
          ref: z.string().nullable(),
        })
        .loose()
    ),
    filters: z.array(z.unknown()).optional(),
    owner: z
      .object({
        languages: z.unknown(),
        sendsFromHere: z.boolean(),
        translateInto: z.string(),
      })
      .optional(),
    version: z.string().optional(),
  })
  .loose();
const ChatPageAnswer = z
  .object({
    chat: z
      .object({
        marks: z.unknown().optional(),
        merged: z
          .array(
            z
              .object({
                mine: z.string().nullable(),
                ref: z.string(),
                takes: z.unknown().optional(),
              })
              .loose()
          )
          .optional(),
        personNotify: z.unknown().optional(),
        takes: z.unknown().optional(),
      })
      .loose(),
    drafts: z.array(
      z
        .object({
          cardVersion: z.string().optional(),
          draft: z
            .object({ mentions: z.unknown().optional() })
            .loose()
            .optional(),
          edits: z.unknown().optional(),
          notSent: z.unknown().optional(),
          revision: z.unknown().optional(),
        })
        .loose()
    ),
    earlier: z.string().nullable().optional(),
    later: z.string().nullable().optional(),
    messages: z.array(
      z
        .object({
          deleted: z.unknown().optional(),
          files: z.array(z.object({ token: z.string() }).loose()),
          hidden: z.boolean().optional(),
          id: z.string(),
          link: z
            .object({ image: z.string().nullable().optional() })
            .loose()
            .nullable()
            .optional(),
          reactions: z.unknown().optional(),
          replyTo: z.unknown().optional(),
          sticker: z
            .object({ format: z.string().optional(), token: z.string() })
            .loose()
            .nullable()
            .optional(),
          text: z.string(),
        })
        .loose()
    ),
  })
  .loose();
const VersionsAnswer = z
  .object({
    versions: z.array(z.object({ text: z.string() }).loose()),
  })
  .loose();
const SearchAnswer = z
  .object({
    chats: z.array(z.object({ name: z.string() }).loose()),
    hits: z.array(
      z
        .object({
          chat: z.unknown(),
          message: z.object({ id: z.string() }).loose(),
        })
        .loose()
    ),
  })
  .loose();

const callParsed = async (
  name: string,
  args: Record<string, unknown>,
  auth?: typeof HIS_APP
) => ToolCallResult.parse(await callTool(name, args, auth));

const answerOf = async <S extends z.ZodType>(
  name: string,
  args: Record<string, unknown>,
  schema: S
): Promise<z.infer<S>> => schema.parse(await toolAnswerOf(name, args));

const makeCard = (
  over: Partial<(typeof cards)[number]> = {}
): (typeof cards)[number] => ({
  asker: "agent_service",
  at: "2020-01-01T00:00:00.000Z",
  context: "A made-up reason.",
  deadline: "2099-01-01T00:00:00.000Z",
  draft: {
    bubbles: ["Hi", "On my way now"],
    channel: "whatsapp",
    chat: BEN,
    to: "Ben",
  },
  id: "dec_00000000000c",
  kind: "asked",
  links: [],
  onSilence: "wait",
  options: [{ id: "send", label: "Send", outgoing: true }],
  question: "Send this to Ben?",
  schemaVersion: 3,
  state: "open",
  title: "Reply to Ben",
  ...over,
});

test("messaging-his-only: every Messaging tool refuses an agent's token and serves any app on his token, a model's connector included", async () => {
  for (const [name, args] of Object.entries(ARGS)) {
    const agent = await callParsed(name, args, AGENT);
    expect(agent.isError).toBe(true);
    expect(agent.content[0]?.text).toBe(notHis().message);
    const his = await callParsed(name, args);
    expect(his.isError, name).toBe(false);
  }
});

// typed-card-only-from-his-app: his phone's sign-in alone sends from Messaging; any other app on his token reads only.
test("read_chat_list says sendsFromHere only to his phone's token (the `phone` claim)", async () => {
  const phone = { ...HIS_APP, extra: { phone: true } };
  // His made-up entry has no languages: null, nothing translated.
  expect((await answerOf("read_chat_list", {}, ChatListAnswer)).owner).toEqual({
    languages: null,
    sendsFromHere: false,
    translateInto: "en",
  });
  const fromPhone = ChatListAnswer.parse(
    JSON.parse(
      (await callParsed("read_chat_list", {}, phone)).content[0]?.text ?? "{}"
    )
  );
  expect(fromPhone.owner?.sendsFromHere).toBe(true);
  // Paired again as his phone (same client), a cached version from before is no longer current.
  const before = await answerOf("read_chat_list", {}, ChatListAnswer);
  const again = ChatListAnswer.parse(
    JSON.parse(
      (await callParsed("read_chat_list", { ifNot: before.version }, phone))
        .content[0]?.text ?? "{}"
    )
  );
  expect(again.owner?.sendsFromHere).toBe(true);
});

test("chat-list-offered-with-no-source: with no messaging source only read_chat_list and adding/removing an app from his phone are offered, and the list answers no chats", async () => {
  set.sources([]);
  const listed = ToolsListResult.parse(await callTool("tools/list", {}));
  expect(listed.tools.map((t) => t.name)).toEqual([
    "read_chat_list",
    "reconnect_messaging_network",
    "remove_messaging_network",
  ]);
  const answer = await answerOf("read_chat_list", {}, ChatListAnswer);
  expect(answer).toMatchObject({
    archivedCount: 0,
    chats: [],
    earlier: null,
    networkReach: [],
    unreadChats: 0,
  });
  expectWire("read_chat_list_no_source", answer);
});

test("read_messaging_chat_page gives every file, link image and sticker as a sealed token naming its message and part, never a Mac path", async () => {
  const page = await readMessagingChatPage();
  const text = JSON.stringify(page);
  expect(text).not.toContain("/made/up");
  const [sticker, photo] = page.messages;
  const named = (t: string) => parseChatFileToken(t, KEY);
  const photoFile = photo?.files[0];
  expect(photoFile).toBeDefined();
  expect(named(photoFile?.token ?? "")).toEqual({
    c: BEN,
    i: id("2"),
    p: { file: 0 },
    s: "whatsapp",
  });
  expect(photoFile).not.toContainKey("part");
  expect(named(photo?.link?.image ?? "")?.p).toBe("preview");
  expect(photo?.link).not.toContainKey("hasImage");
  expect(named(sticker?.sticker?.token ?? "")?.p).toBe("sticker");
  // Sealed under another key, a token opens to nothing.
  expect(
    parseChatFileToken(photoFile?.token ?? "", "44".repeat(32))
  ).toBeUndefined();
  expectWire("read_messaging_chat_page", steadyTokens(page));
  expectWire(
    "read_chat_list",
    await answerOf("read_chat_list", {}, ChatListAnswer)
  );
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
  set.deletions({ ...NO_DELETIONS, refs: new Set([`file:${id("4")}#1`]) });
  const page = await readMessagingChatPage();
  const shown = page.messages.find((m) => m.id === `msg:whatsapp|${id("4")}`);
  expect(shown?.files).toHaveLength(2);
  expect(shown?.files.map((f) => parseChatFileToken(f.token, KEY)?.p)).toEqual([
    { file: 0 },
    { file: 2 },
  ]);
});

test("read_message_versions gives an edited message's texts oldest first, none once he deleted it", async () => {
  const versions = await answerOf(
    "read_message_versions",
    { ...ARGS.read_message_versions },
    VersionsAnswer
  );
  expect(versions.versions.map((v) => v.text)).toEqual([
    "See you at 8",
    "See you at dinner at 8",
  ]);
  expectWire("read_message_versions", versions);
  set.deletions({
    ...NO_DELETIONS,
    refs: new Set([`msg:whatsapp|${id("2")}`]),
  });
  expect(
    await answerOf(
      "read_message_versions",
      { ...ARGS.read_message_versions },
      VersionsAnswer
    )
  ).toEqual({ versions: [] });
});

test("search_chat_messages never answers his hidden messages; change_local_chat_state answers the marks now", async () => {
  indexChatsOnce(sources, NO_DELETIONS);
  const found = await answerOf(
    "search_chat_messages",
    { q: "dinner" },
    SearchAnswer
  );
  expect(found.hits.map((h) => h.message.id)).toEqual([
    `msg:whatsapp|${id("2")}`,
    `msg:whatsapp|${id("1")}`,
  ]);
  expect(found.hits[0]?.chat).toMatchObject({
    name: "Ben",
    ref: chatRefOf("whatsapp", BEN),
  });
  expectWire("search_chat_messages", found);
  const marks: unknown = await toolAnswerOf("change_local_chat_state", {
    chats: [{ chat: chatRefOf("whatsapp", BEN) }],
    hide: [`msg:whatsapp|${id("2")}`],
  });
  expectWire("change_local_chat_state", marks);
  const after = await answerOf(
    "search_chat_messages",
    { q: "dinner" },
    SearchAnswer
  );
  expect(after.hits.map((h) => h.message.id)).toEqual([
    `msg:whatsapp|${id("1")}`,
  ]);
});

// search-cursor-names-only-shown: "there is more" never points at, or hints at, a message he hid or deleted.
test("search_chat_messages pages over hidden and deleted messages without naming one", async () => {
  indexChatsOnce(sources, NO_DELETIONS);
  const Page = z.object({
    earlier: z.string().nullable(),
    hits: z.array(z.object({ message: z.object({ id: z.string() }) })),
  });
  const page = async (more: object) => {
    const { earlier, hits } = Page.parse(
      await toolAnswerOf("search_chat_messages", {
        limit: 1,
        q: "dinner",
        ...more,
      })
    );
    return { earlier, ids: hits.map((h) => h.message.id) };
  };
  const older = `msg:whatsapp|${id("1")}`;
  const newer = `msg:whatsapp|${id("2")}`;
  const first = await page({});
  expect(first.ids).toEqual([newer]);
  expect(first.earlier).toBeString();
  expect(await page({ before: first.earlier })).toEqual({
    earlier: null,
    ids: [older],
  });
  // The older one deleted, still in the index: the newer one is the last.
  set.deletions({ ...NO_DELETIONS, refs: new Set([older]) });
  expect(await page({})).toEqual({ earlier: null, ids: [newer] });
  set.deletions(NO_DELETIONS);
  const hide = (ref: string) =>
    toolAnswerOf("change_local_chat_state", {
      chats: [{ chat: chatRefOf("whatsapp", BEN) }],
      hide: [ref],
    });
  // The newer one hidden: the older one fills the page.
  await hide(newer);
  expect(await page({})).toEqual({ earlier: null, ids: [older] });
  // Both hidden: nothing, and no sign that something matched.
  await hide(older);
  expect(await page({})).toEqual({ earlier: null, ids: [] });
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
  const [whatsapp] = sources;
  if (whatsapp === undefined) {
    throw new Error("missing whatsapp source");
  }
  const reads = whatsapp.messaging;
  set.sources([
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
  ]);
}

test("the chat list's wire: merged rows (one per person, a group never merged), and the archived rows", async () => {
  addOtherChats();
  // Ben's reaction on a message of the owner's, since the last one.
  wa.react(BEN, [
    {
      at: "2026-12-09T11:59:00.000Z",
      key: "❤️",
      on: id("1"),
      sender: "+33600000001",
      senderName: null,
    },
  ]);
  const merged = await answerOf(
    "read_chat_list",
    { merged: true },
    ChatListAnswer
  );
  expect(merged.chats.map((r) => [r.name, r.ref])).toEqual([
    ["Ben", null],
    ["Dinner club", chatRefOf("whatsapp", GROUP)],
  ]);
  expect(merged.chats[0]?.merged).toHaveLength(2);
  expectWire("read_chat_list_merged", merged);
  // chat-filters: his filters are the list scope, alone; with another scope it is refused.
  const mixed = await callParsed("change_local_chat_state", {
    chats: [{ chat: chatRefOf("whatsapp", GROUP) }],
    filter: { words: "Football groups" },
  });
  expect(mixed.isError).toBe(true);
  expect(mixed.content[0]?.text).toContain(
    "name exactly one of chats, person, matter, source or filter"
  );
  expectWire(
    "change_local_chat_state_list",
    await toolAnswerOf("change_local_chat_state", {
      filter: { id: "cf_ads", words: "Ads and sales" },
    })
  );
  await toolAnswerOf("change_local_chat_state", {
    archived: true,
    chats: [{ chat: chatRefOf("whatsapp", GROUP) }],
    mutedUntil: MUTED,
  });
  const archived = await answerOf(
    "read_chat_list",
    { archived: true },
    ChatListAnswer
  );
  expect(archived.archivedCount).toBe(1);
  expect(archived.filters).toStrictEqual([
    { caught: 0, id: "cf_ads", on: true, toRead: 2, words: "Ads and sales" },
  ]);
  expect(archived.chats.map((r) => r.name)).toEqual(["Dinner club"]);
  expectWire("read_chat_list_archived", archived);
});

test("a chat page's head carries its Life-only marks, whether or not a list row of it is loaded: a merged page's folded as its row's", async () => {
  setSystemTime(new Date("2026-12-09T12:00:00.000Z"));
  try {
    addOtherChats();
    await toolAnswerOf("change_local_chat_state", {
      archived: true,
      chats: [{ chat: chatRefOf("whatsapp", BEN) }],
      mutedUntil: MUTED,
      pinned: 1,
    });
    await toolAnswerOf("change_local_chat_state", {
      chats: [{ chat: chatRefOf("telegram", BEN_TG) }],
      markedUnread: true,
    });
    await toolAnswerOf("change_local_chat_state", {
      chats: [{ chat: chatRefOf("whatsapp", BEN) }],
      notify: "quiet",
    });
    await toolAnswerOf("change_local_chat_state", {
      notify: "off",
      person: "person:ben",
    });
    // A network's pick answers its scope's marks as they now stand: the phone's proof it was kept.
    expectWire(
      "change_local_chat_state_source",
      await toolAnswerOf("change_local_chat_state", {
        notify: "quiet",
        source: "whatsapp",
      })
    );
    const chat = await answerOf(
      "read_messaging_chat_page",
      { chat: chatRefOf("whatsapp", BEN) },
      ChatPageAnswer
    );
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
    const person = await answerOf(
      "read_messaging_chat_page",
      { person: "person:ben" },
      ChatPageAnswer
    );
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
  } finally {
    setSystemTime();
  }
});

test("merged-member-open: each network of a merged page opens its own chat", async () => {
  addOtherChats();
  set.sources(
    sources.map((s) => ({
      ...s,
      chatOpenOf: ({ chat }) => `${s.name}:open?${chat}`,
    }))
  );
  const page: unknown = await toolAnswerOf("read_messaging_chat_page", {
    person: "person:ben",
  });
  expect(page).toMatchObject({
    chat: {
      merged: [
        { open: { label: "Open in Telegram", url: `telegram:open?${BEN_TG}` } },
        { open: { label: "Open in WhatsApp", url: `whatsapp:open?${BEN}` } },
      ],
    },
  });
});

test("the chat page's wire: a person's chats merged, and a page around one message with both cursors", async () => {
  addOtherChats();
  const person = await answerOf(
    "read_messaging_chat_page",
    { person: "person:ben" },
    ChatPageAnswer
  );
  expect(person.chat.merged?.map((m) => [m.ref, m.mine])).toEqual([
    [chatRefOf("telegram", BEN_TG), `msg:telegram|telegram:${BEN_TG}/7`],
    [chatRefOf("whatsapp", BEN), `msg:whatsapp|${id("2")}`],
  ]);
  // merged-page-acts-own-chat: full capabilities follow each member, never the merged page's head.
  expect(
    person.chat.merged?.find((m) => m.ref.startsWith("chat:whatsapp|"))?.takes
  ).toMatchObject({
    edit: { maxAgeS: 900 },
    file: true,
    reaction: true,
    reply: true,
    typing: true,
    unsend: { maxAgeS: 172_800 },
  });
  expect(
    person.chat.merged?.find((m) => m.ref.startsWith("chat:telegram|"))?.takes
  ).toBeNull();
  expectWire("read_messaging_chat_page_person", steadyTokens(person));
  for (const n of ["4", "5", "6"]) {
    wa.add(BEN, {
      at: `2026-12-09T09:1${n}:00.000Z`,
      id: id(n),
      sender: "+33600000001",
      text: `Message ${n}`,
    });
  }
  const around = await answerOf(
    "read_messaging_chat_page",
    {
      around: `msg:whatsapp|${id("3")}`,
      chat: chatRefOf("whatsapp", BEN),
      limit: 3,
    },
    ChatPageAnswer
  );
  expect(around.earlier).not.toBeNull();
  expect(around.later).not.toBeNull();
  expectWire("read_messaging_chat_page_around", steadyTokens(around));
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
  // What a bridge could not hand over, with its sentence; a reply quoting it; a shared post under its picture.
  ben("21", "21", {
    text: "This image can only be viewed once.",
    unavailable: { kind: "photo", reason: "view-once" },
  });
  ben("22", "22", { replyTo: id("21"), text: "What was it?" });
  ben("23", "23", {
    files: [
      {
        kind: "photo",
        mime: "image/jpeg",
        present: false,
        ref: `${id("23")}#0`,
      },
    ],
    kind: "photo",
    link: {
      description: null,
      hasImage: false,
      title: "Instagram post",
      url: "https://www.instagram.com/p/AbC123/",
    },
  });
  await toolAnswerOf("change_local_chat_state", {
    chats: [{ chat: chatRefOf("whatsapp", BEN) }],
    hide: [`msg:whatsapp|${id("19")}`],
  });
  const page = await answerOf(
    "read_messaging_chat_page",
    { chat: chatRefOf("whatsapp", BEN) },
    ChatPageAnswer
  );
  const byId = (n: string) =>
    page.messages.find((m) => m.id === `msg:whatsapp|${id(n)}`);
  expect(byId("13")?.sticker?.format).toBe("unknown");
  expect(byId("15")?.deleted).not.toBeNull();
  expect(byId("15")?.text).toBe("Forget what I said");
  expect(byId("17")?.reactions).toEqual([
    { count: 2, key: "❤️", mine: true, names: ["You", "Cleo"] },
    { count: 1, key: "😂", mine: false, names: ["Ben"] },
  ]);
  expect(byId("17")?.replyTo).toMatchObject({
    id: `msg:whatsapp|${id("1")}`,
    senderName: "You",
  });
  expect(byId("19")?.hidden).toBe(true);
  expect(byId("21")).toMatchObject({
    unavailable: { kind: "photo", reason: "view-once" },
  });
  expect(byId("22")).toMatchObject({ replyTo: { preview: "Photo" } });
  expectWire("read_messaging_chat_page_kinds", steadyTokens(page));
});

test("search's wire names the chats called like the words", async () => {
  addOtherChats();
  indexChatsOnce(sources, NO_DELETIONS);
  const found = await answerOf(
    "search_chat_messages",
    { q: "dinner" },
    SearchAnswer
  );
  expect(found.chats.map((c) => c.name)).toEqual(["Dinner club"]);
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
  const sendStub: SendPath = {
    block: () => Promise.resolve(undefined),
    holds: (chats) => chats,
    limitMs: () => 5000,
    refusal: () => Promise.resolve(undefined),
    send: () => Promise.resolve(["$ev1"]),
    takes: () => takes,
  };
  set.sources(
    sources.map((s) => ({
      ...s,
      send: sendStub,
    }))
  );
  const draftCard = makeCard({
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
  });
  // Match wire fixture read_messaging_chat_page_draft.json, which omits metadata fields.
  for (const key of ["at", "context", "deadline", "question", "title"]) {
    Reflect.deleteProperty(draftCard, key);
  }
  set.cards([draftCard]);
  const page = await readMessagingChatPage();
  expect(page.chat.takes).toEqual(takes);
  // Before the match: `toMatchObject` writes its matchers into the object it checks.
  expectWire("read_messaging_chat_page_draft", steadyTokens(page));
  expect(page.drafts[0]?.cardVersion).toMatch(CARD_VERSION_HEX);
  expect(page.drafts).toMatchObject([
    {
      draft: { onMessage: id("2"), text: "Perfect, see you there" },
      matter: "mat_000000000001",
      options: [
        {
          icon: "send",
          id: "send",
          label: "Send",
          outgoing: true,
          role: "send",
        },
        { icon: "drop", id: "drop", label: "Don't send", plainNo: true },
      ],
      requestForOwner: "dec_000000000001",
    },
  ]);
});

test("multi-bubble-remainder-never-resends: the page's draft card names a remainder card's original (`remainderOf`) and why its bubbles stopped (`notSent`), so a phone that lost the answer still draws its Not sent bubbles", async () => {
  const draft = { channel: "whatsapp", chat: BEN, to: "Ben" };
  const remainderCard = makeCard({
    draft: { ...draft, bubbles: ["On my way", "5 min"] },
    id: "dec_00000000000b",
    options: [
      { id: "send", label: "Send", outgoing: true },
      { id: "later", label: "Later" },
    ],
    remainderOf: "dec_00000000000a",
    state: "open",
  });
  // Match wire fixture read_messaging_chat_page_remainder.json, which omits metadata fields.
  for (const key of ["at", "context", "deadline", "question", "title"]) {
    Reflect.deleteProperty(remainderCard, key);
  }
  const remainderCards: typeof cards = [
    makeCard({
      draft: { ...draft, bubbles: ["Hi", "On my way", "5 min"] },
      id: "dec_00000000000a",
      send: {
        at: "2020-01-01T00:01:00.000Z",
        error:
          "may have gone: 1 of its 3 parts were sent, the next was not sent (someone wrote in Ben since this draft was written)",
        id: "dec_00000000000a",
        kind: "send-failed",
        schemaVersion: 3,
        stopped: { of: 3, sent: 1, why: "Ben wrote since" },
      },
      state: "answered",
    }),
    remainderCard,
  ];
  const was = { cards: deps.cards, stamp: deps.ownerRequestsStamp };
  deps.cards = () => remainderCards;
  deps.ownerRequestsStamp = () => "d-remainder";
  try {
    const page = await readMessagingChatPage();
    expect(page.drafts[0]).toMatchObject({
      draft: { bubbles: ["On my way", "5 min"] },
      notSent: "Ben wrote since",
      // A remainder card is in no `read_life_conversation`: its answers come with it.
      options: [
        { id: "send", label: "Send", outgoing: true },
        { id: "later", label: "Later" },
      ],
      remainderOf: "dec_00000000000a",
      requestForOwner: "dec_00000000000b",
    });
    expectWire("read_messaging_chat_page_remainder", page.drafts[0]);
  } finally {
    deps.cards = was.cards;
    deps.ownerRequestsStamp = was.stamp;
  }
});

test("failed-send-forgotten: the page's draft card says its last Send did not go, until he answers it again", async () => {
  const was = { cards: deps.cards, stamp: deps.ownerRequestsStamp };
  const failed: Partial<(typeof cards)[number]> = {
    bubblesByOwner: undefined,
    handEditedAt: undefined,
    notSent: {
      at: "2020-01-01T00:01:00.000Z",
      error: "not sent: WhatsApp isn't connected right now",
      id: "dec_00000000000c",
      kind: "send-failed",
      schemaVersion: 3,
    },
  };
  deps.cards = () => benCard(failed);
  deps.ownerRequestsStamp = () => "d-failed";
  try {
    const [card] = (await readMessagingChatPage()).drafts;
    expect(card).toMatchObject({
      failedSend: {
        canRetry: true,
        reason: "WhatsApp isn't connected right now",
        wrote: null,
      },
      notSent: null,
    });
    expectWire("read_messaging_chat_page_failed_send", card);
  } finally {
    deps.cards = was.cards;
    deps.ownerRequestsStamp = was.stamp;
  }
});

/** Ben's chat page, as the connector's tool answers it. */
function readMessagingChatPage() {
  return answerOf(
    "read_messaging_chat_page",
    { ...ARGS.read_messaging_chat_page },
    ChatPageAnswer
  );
}

/** A made-up open card into Ben's chat, as the store reads it, with `over`. */
const benCard = (over: Partial<(typeof cards)[number]>): typeof cards => [
  makeCard({
    bubblesByOwner: [1],
    handEditedAt: "2020-01-01T00:05:00.000Z",
    notSent: {
      at: "2020-01-01T00:01:00.000Z",
      error: "not sent: Ben wrote since",
      id: "dec_00000000000c",
      kind: "send-failed",
      schemaVersion: 3,
    },
    ...over,
  }),
];

/** A remainder of Ben's card `dec_00000000000a`, whose bubbles stopped because Ben wrote since: the page's `notSent` is its `stoppedWhy`. */
const remainderOfStopped = (
  over: Partial<(typeof cards)[number]>
): typeof cards => [
  makeCard({
    draft: {
      bubbles: ["Hi", "On my way now"],
      channel: "whatsapp",
      chat: BEN,
      to: "Ben",
    },
    id: "dec_00000000000a",
    send: {
      at: "2020-01-01T00:01:00.000Z",
      error:
        "may have gone: 1 of its 2 parts were sent, the next was not sent (someone wrote in Ben since this draft was written)",
      id: "dec_00000000000a",
      kind: "send-failed",
      schemaVersion: 3,
      stopped: { of: 2, sent: 1, why: "Ben wrote since" },
    },
    state: "answered",
  }),
  ...benCard({
    notSent: undefined,
    remainderOf: "dec_00000000000a",
    ...over,
  }),
];

test("chat-page-drafts-hand-edit: a remainder he edited by hand gives its edit time and his bubbles, and drops why its first send stopped (`notSent`)", async () => {
  set.cards(remainderOfStopped({ handEditedAt: undefined }));
  const before = await readMessagingChatPage();
  expect(before.drafts[0]?.notSent).toBe("Ben wrote since");
  set.cards(remainderOfStopped({}));
  const page = await readMessagingChatPage();
  expect(page.drafts[0]).toMatchObject({
    bubblesByOwner: [1],
    handEditedAt: "2020-01-01T00:05:00.000Z",
    notSent: null,
    requestForOwner: "dec_00000000000c",
  });
});

test("chat-page-drafts-edits: a draft on the chat page carries its card's quick edits and his ask to change it (decision 8)", async () => {
  set.cards(
    benCard({
      edits: ["Warmer", "Shorter"],
      revision: {
        at: new Date().toISOString(),
        id: "dec_00000000000c",
        kind: "revision-asked",
        schemaVersion: 3,
        words: "Say eight instead",
      },
    })
  );
  const page = await readMessagingChatPage();
  expect(page.drafts[0]?.edits).toEqual(["Warmer", "Shorter"]);
  expect(page.drafts[0]?.revision).toMatchObject({
    state: "redoing",
    words: "Say eight instead",
  });
  set.cards(benCard({}));
  const plain = await readMessagingChatPage();
  expect(plain.drafts[0]).toMatchObject({ edits: null, revision: null });
});

describe("chat-page-draft-mentions", () => {
  it("chat-page-draft-mentions: exposes resolved draft mentions on the chat's open draft card", async () => {
    const card: (typeof cards)[number] = {
      asker: "agent_service",
      at: AT,
      context: "Reply to Ben",
      deadline: "2026-12-10T09:00:00.000Z",
      draft: {
        channel: "whatsapp",
        chat: BEN,
        mentions: [{ name: "Ben", sender: "+33600000001" }],
        text: "Hi @Ben, see you at 8",
        to: "Ben",
      },
      id: "dec_00000000000c",
      kind: "asked",
      links: [],
      onSilence: "wait",
      options: [{ id: "send", label: "Send", outgoing: true }],
      question: "Send this?",
      schemaVersion: 3,
      state: "open",
      title: "Reply",
    };
    set.cards([card]);
    const page = await answerOf(
      "read_messaging_chat_page",
      { chat: chatRefOf("whatsapp", BEN) },
      ChatPageAnswer
    );
    expect(page.drafts[0]).toMatchObject({
      draft: { text: "Hi @Ben, see you at 8" },
      requestForOwner: "dec_00000000000c",
    });
    expect(page.drafts[0]?.draft?.mentions).toMatchObject([{ name: "Ben" }]);
  });
});

test("read_chat_list on /reads: refuses includeHidden, redacts sensitive previews, strips UI fields, and keeps owner cache intact", async () => {
  wa.add(BEN, {
    at: "2026-12-09T10:25:00.000Z",
    fromMe: false,
    id: id("99"),
    sender: "+33600000001",
    senderName: "Ben",
    text: "IBAN DE89370400440532013000 password: secret123",
  });
  const localTools = messagingToolsOf(deps, KEY);
  const readChatList = localTools.find((t) => t.name === "read_chat_list");
  expect(readChatList?.surfaces).toContain("reads");
  if (!readChatList) {
    throw new Error("read_chat_list tool missing");
  }

  const listSchema = z.object({
    chats: z.array(
      z
        .object({
          last: z.object({ preview: z.string() }),
        })
        .passthrough()
    ),
  });

  const ownerServer = lifeServerOf(
    "connector",
    new McpServer({ name: "owner", version: "1" })
  );
  const readsServer = lifeServerOf(
    "reads",
    new McpServer({ name: "reads", version: "1" })
  );
  const baseCaps = {
    actsOnHisTurnOnly: false,
    requiresSaid: false,
    writesQuietLine: false,
  };
  const ownerCaller = {
    can: { ...baseCaps, isHisRead: true, word: "his" as const },
    isBudgeted: false,
    isHisPhone: true,
    reader: { clientId: "phone", kind: "app" as const },
    report: () => undefined,
    server: ownerServer,
  };
  const budgetedCaller = {
    can: { ...baseCaps, isHisRead: false, word: "agent" as const },
    isBudgeted: true,
    isHisPhone: false,
    reader: { id: "agent-test", kind: "agent" as const },
    report: () => undefined,
    server: readsServer,
  };

  // Owner read populates cache with unredacted text + UI fields.
  const ownerList = listSchema.parse(
    await readChatList.run(readChatList.input.parse({}), ownerCaller)
  );
  const ownerRow = ownerList.chats[0];
  expect(ownerRow?.last.preview).toContain("DE89370400440532013000");
  expect("open" in (ownerRow ?? {})).toBe(true);
  expect("picture" in (ownerRow ?? {})).toBe(true);

  await expect(
    readChatList.run(
      readChatList.input.parse({ includeHidden: true }),
      budgetedCaller
    )
  ).rejects.toThrow();

  const agentList = listSchema.parse(
    await readChatList.run(
      readChatList.input.parse({ limit: 100 }),
      budgetedCaller
    )
  );
  const row = agentList.chats[0];
  expect(row).toBeDefined();
  expect(row?.last.preview).not.toContain("DE89370400440532013000");
  expect(row?.last.preview).not.toContain("secret123");
  expect("open" in (row ?? {})).toBe(false);
  expect("picture" in (row ?? {})).toBe(false);
  expect("signals" in (row ?? {})).toBe(false);
  expect("takes" in (row ?? {})).toBe(false);

  // Cached owner answer must remain untouched.
  const ownerListAgain = listSchema.parse(
    await readChatList.run(readChatList.input.parse({}), ownerCaller)
  );
  const ownerRowAgain = ownerListAgain.chats[0];
  expect(ownerRowAgain?.last.preview).toContain("DE89370400440532013000");
  expect("open" in (ownerRowAgain ?? {})).toBe(true);
});

test("read_chat_notification: phone/Mac reads compact rich context by pushId or chat ref; refuses non-owner apps and unknown pushId", async () => {
  const benRef = chatRefOf("whatsapp", BEN);
  const benPushId = chatPushIdOf(benRef);
  const phone = { ...HIS_APP, extra: { phone: true } };
  const rpcReply = z.object({
    content: z.array(z.object({ text: z.string() })),
    isError: z.boolean().optional(),
  });
  const callNotif = async (
    args: Record<string, unknown>,
    auth?: typeof HIS_APP
  ) => rpcReply.parse(await callTool("read_chat_notification", args, auth));

  // Non-phone/Mac owner token and agent token are refused.
  expect((await callNotif({ pushId: benPushId }, AGENT)).isError).toBe(true);
  expect((await callNotif({ pushId: benPushId }, HIS_APP)).isError).toBe(true);

  // Unknown pushId is refused.
  expect((await callNotif({ pushId: "0000000000000000" }, phone)).isError).toBe(
    true
  );

  // Lookup by opaque pushId (iPhone / Android) and by chat ref (Mac Catalyst) return matching rich payloads.
  const byPushIdRes = await callNotif({ pushId: benPushId }, phone);
  expect(byPushIdRes.isError).toBe(false);
  const notifSchema = z.object({
    canSend: z.boolean(),
    chatRef: z.string(),
    isGroup: z.boolean(),
    messages: z.array(
      z.object({
        fromMe: z.boolean(),
        id: z.string(),
        senderName: z.string(),
        text: z.string(),
      })
    ),
    name: z.string(),
    networkLabel: z.string(),
    pushId: z.string(),
    source: z.string(),
  });
  const byPushId = notifSchema.parse(
    JSON.parse(byPushIdRes.content[0]?.text ?? "{}")
  );
  expectWire(
    "read_chat_notification",
    byPushIdRes.content[0]?.text ?? "{}",
    true
  );
  expect(byPushId.chatRef).toBe(benRef);
  expect(byPushId.pushId).toBe(benPushId);
  expect(byPushId.name).toBe("Ben");
  expect(byPushId.networkLabel).toBe("WhatsApp");
  expect(byPushId.isGroup).toBe(false);
  expect(byPushId.messages.length).toBeGreaterThan(0);
  expect(byPushId.messages.length).toBeLessThanOrEqual(6);

  const byChatRes = await callNotif({ chat: benRef }, phone);
  expect(byChatRes.isError).toBe(false);
  const byChat = notifSchema.parse(
    JSON.parse(byChatRes.content[0]?.text ?? "{}")
  );
  expect(byChat.pushId).toBe(benPushId);
  expect(byChat.messages).toEqual(byPushId.messages);

  // The sound chosen for the network reaches the phone with the words; none chosen, none said.
  expect(byChatRes.content[0]?.text).not.toContain('"sound"');
  const setSound = (sound: string | null) =>
    callTool("change_local_chat_state", { sound, source: "whatsapp" }, phone);
  await setSound("Drop");
  const sounded = await callNotif({ chat: benRef }, phone);
  await setSound(null);
  expect(sounded.content[0]?.text).toMatch(/"sound":\s*"snd_/);

  // Individually hidden message is omitted and never leaks into replyToSnippet.
  const secretId = id("secret-parent");
  wa.add(BEN, {
    at: "2026-12-09T10:30:00.000Z",
    fromMe: false,
    id: secretId,
    sender: "+33600000001",
    senderName: "Ben",
    text: "Hidden secret text",
  });
  wa.add(BEN, {
    at: "2026-12-09T10:31:00.000Z",
    fromMe: false,
    id: id("reply-to-secret"),
    replyTo: secretId,
    sender: "+33600000001",
    senderName: "Ben",
    text: "Replying to hidden",
  });
  await callTool(
    "change_local_chat_state",
    { chats: [{ chat: benRef }], hide: [`msg:whatsapp|${secretId}`] },
    phone
  );
  const afterHideRes = await callNotif({ chat: benRef }, phone);
  const afterHide = z
    .object({
      messages: z.array(
        z.object({
          replyToSnippet: z.string().nullable(),
          text: z.string(),
        })
      ),
    })
    .parse(JSON.parse(afterHideRes.content[0]?.text ?? "{}"));
  const replyMsg = afterHide.messages.find(
    (m) => m.text === "Replying to hidden"
  );
  expect(replyMsg).toBeDefined();
  expect(replyMsg?.replyToSnippet).toBeNull();
  expect(
    afterHide.messages.some((m) => m.text.includes("Hidden secret text"))
  ).toBe(false);
});

test("read_messaging_chat_page names the street addresses in a message, as written, none in a message without", async () => {
  wa.add(BEN, {
    at: "2026-12-09T11:00:00.000Z",
    fromMe: false,
    id: id("address"),
    sender: "+33600000001",
    senderName: "Ben",
    text: "On se retrouve au 12 rue des Tilleuls\n69002 Lyon ? Sinon 3 rue Bleue",
  });
  const page: unknown = await readMessagingChatPage();
  expectWire("read_messaging_chat_page_addresses", steadyTokens(page));
  const shown = z
    .object({
      messages: z.array(
        z.object({ addresses: z.array(z.string()).optional(), id: z.string() })
      ),
    })
    .parse(page).messages;
  expect(shown.flatMap((m) => m.addresses ?? [])).toEqual([
    "12 rue des Tilleuls\n69002 Lyon",
    "3 rue Bleue",
  ]);
  expect(shown.filter((m) => m.addresses)).toHaveLength(1);
});

test("read_chat_notification keeps the newest message when what he read before it fills the room", async () => {
  const add = (n: number, fromMe: boolean, text: string) =>
    wa.add(BEN, {
      at: `2026-12-09T11:0${n}:00.000Z`,
      fromMe,
      id: id(`room-${n}`),
      sender: fromMe ? "me" : "+33600000001",
      senderName: fromMe ? "" : "Ben",
      text,
    });
  add(0, false, "Read before");
  add(1, true, "His answer");
  for (const n of [2, 3, 4, 5, 6]) {
    add(n, false, `New ${n}`);
  }
  wa.through(BEN, {
    mine: { at: "2026-12-09T11:01:00.000Z", id: id("room-1") },
    unread: 5,
  });
  const reply = z
    .object({ content: z.tuple([z.object({ text: z.string() })]) })
    .parse(
      await callTool(
        "read_chat_notification",
        { chat: chatRefOf("whatsapp", BEN) },
        { ...HIS_APP, extra: { phone: true } }
      )
    );
  const { messages } = z
    .object({ messages: z.array(z.object({ text: z.string() })) })
    .parse(JSON.parse(reply.content[0].text));
  expect(messages.map((m) => m.text)).toEqual([
    "His answer",
    "New 2",
    "New 3",
    "New 4",
    "New 5",
    "New 6",
  ]);
});
