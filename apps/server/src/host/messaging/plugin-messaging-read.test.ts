import { describe, expect, test } from "bun:test";

import { messageRefOf, NO_DELETIONS } from "../../memory/corrections/deletions";
import type { MessagingReads } from "../../sources/shared/chat-contract";
import type { ChatMessage } from "../../wire/chat-message";
import type { ChatEntry, ChatFoldNow, MessagingSource } from "./chat-fold";
import { NO_HIDDEN } from "./hidden-in-life";
import {
  readPluginChatFromFold,
  readPluginMessagesFromFold,
} from "./plugin-messaging-read";

function msg(
  id: string,
  at: string,
  text: string,
  overrides: Partial<ChatMessage> = {}
): ChatMessage {
  return {
    at,
    call: null,
    chat: "c-test",
    deleted: null,
    delivery: null,
    edited: null,
    files: [],
    fromMe: false,
    id,
    kind: "text",
    link: null,
    reactions: [],
    replyTo: null,
    sender: "sender-alpha@test.invalid",
    senderName: "SenderAlpha",
    sticker: null,
    text,
    ...overrides,
  };
}

function makeFold(
  entriesList: {
    chat: string;
    isGroup?: boolean;
    messages: ChatMessage[];
    name: string;
    source: "imessage" | "whatsapp";
  }[],
  opts: {
    deletedRefs?: Set<string>;
    hiddenByChat?: Record<string, string[]>;
  } = {}
): ChatFoldNow {
  const entries = new Map<string, ChatEntry>();
  const pages = new Map<string, ChatMessage[]>();
  for (const item of entriesList) {
    const ref = `chat:${item.source}:${item.chat}`;
    const newest = item.messages[0] ?? msg("empty", "2026-12-25T00:00:00Z", "");
    entries.set(ref, {
      mine: null,
      ref,
      source: item.source,
      summary: {
        chat: item.chat,
        isGroup: item.isGroup === true,
        last: newest,
        lastIncoming: null,
        members:
          item.isGroup === true
            ? ["sender-alpha@test.invalid", "sender-beta@test.invalid"]
            : ["sender-alpha@test.invalid"],
        name: item.name,
        reactionsToHim: [],
      },
      through: undefined,
      unread: 0,
      unreadFrom: "network",
    });
    pages.set(`${item.source}:${item.chat}`, item.messages);
  }
  const marks: ChatFoldNow["marks"] = {};
  for (const [chatRef, hiddenIds] of Object.entries(opts.hiddenByChat ?? {})) {
    marks[chatRef] = { hidden: hiddenIds };
  }
  const makeMessaging = (source: string): MessagingReads => ({
    changed: () => ({ chats: [], messages: [], to: {} }),
    chatList: () => [],
    end: () => ({}),
    fileOf: () => undefined,
    page: (chat, _at, limit) =>
      (pages.get(`${source}:${chat}`) ?? []).slice(0, limit),
    readChatKeyOf: () => (c) => c,
    readThrough: () => new Map(),
    versions: () => [],
  });
  const whatsappMessaging = makeMessaging("whatsapp");
  const imessageMessaging = makeMessaging("imessage");
  const messagingBySource = new Map<string, MessagingReads>([
    ["whatsapp", whatsappMessaging],
    ["imessage", imessageMessaging],
  ]);
  const sources: MessagingSource[] = [
    {
      label: "WhatsApp",
      messaging: whatsappMessaging,
      name: "whatsapp",
    },
    {
      label: "iMessage",
      messaging: imessageMessaging,
      name: "imessage",
    },
  ];
  return {
    cards: new Map(),
    deletions: {
      ...NO_DELETIONS,
      refs: opts.deletedRefs ?? new Set(),
    },
    entries,
    fileTexts: () => new Map(),
    filtering: {
      caught: new Map(),
      filters: [],
      late: new Set(),
      readings: {},
      toRead: new Map(),
      touched: new Set(),
    },
    handlePictures: {},
    hidden: NO_HIDDEN,
    marks,
    matters: {},
    messagingOf: (source) => messagingBySource.get(source),
    notify: { people: {}, sources: {} },
    people: {
      canon: (ref) => ref,
      isGuess: () => false,
      partyOf: (ref) => ({ kind: "person", name: ref, ref }),
      resolve: (handle) => {
        if (handle === "sender-alpha@test.invalid") return "person:test-alpha";
        if (handle === "sender-beta@test.invalid") return "person:test-beta";
        return null;
      },
      truth: { people: [] },
    },
    pictures: {},
    reach: new Map(),
    sendsStarted: [],
    sentBy: new Map(),
    sentTranslations: new Map(),
    sources,
    stamp: "test",
  };
}

describe("plugin-messaging-read privacy filters & allowedChats", () => {
  test("filters hidden sources, hidden chats/people, hidden group senders, owner deletions, and hidden-in-Life messages", () => {
    const fold = makeFold(
      [
        {
          chat: "c-visible",
          messages: [
            msg("m1", "2026-12-25T10:05:00Z", "visible hello"),
            msg("m2", "2026-12-25T10:04:00Z", "owner deleted me"),
            msg("m3", "2026-12-25T10:03:00Z", "hidden in life"),
          ],
          name: "Visible Chat",
          source: "whatsapp",
        },
        {
          chat: "c-hidden-source",
          messages: [msg("m4", "2026-12-25T10:06:00Z", "from hidden source")],
          name: "Hidden Source Chat",
          source: "imessage",
        },
        {
          chat: "c-hidden-chat",
          messages: [msg("m5", "2026-12-25T10:07:00Z", "from hidden chat")],
          name: "Hidden Chat",
          source: "whatsapp",
        },
        {
          chat: "c-group",
          isGroup: true,
          messages: [
            msg("m6", "2026-12-25T10:08:00Z", "beta is hidden", {
              sender: "sender-beta@test.invalid",
              senderName: "SenderBeta",
            }),
            msg("m7", "2026-12-25T10:02:00Z", "alpha is visible", {
              sender: "sender-alpha@test.invalid",
              senderName: "SenderAlpha",
            }),
          ],
          name: "Group Chat",
          source: "whatsapp",
        },
      ],
      {
        deletedRefs: new Set([messageRefOf("whatsapp", "m2")]),
        hiddenByChat: { "chat:whatsapp:c-visible": ["m3"] },
      }
    );

    const privacy = {
      hiddenSources: ["imessage"],
      visibility: {
        canon: (ref: string) => ref,
        hidden: {
          chats: new Set(["chat:whatsapp:c-hidden-chat"]),
          matters: new Set<string>(),
          people: new Set(["person:test-beta"]),
        },
      },
    };

    const messages = readPluginMessagesFromFold(
      fold,
      { limit: 20 },
      { allowedChats: null, pluginId: "demo" },
      privacy
    );
    expect(messages.map((m) => m.id)).toEqual([
      messageRefOf("whatsapp", "m1"),
      messageRefOf("whatsapp", "m7"),
    ]);

    // Hidden chat and hidden source return null for `chat` scope.
    expect(
      readPluginChatFromFold(
        fold,
        { chat: "chat:whatsapp:c-hidden-chat" },
        { allowedChats: null, pluginId: "demo" },
        privacy
      )
    ).toBeNull();
    expect(
      readPluginChatFromFold(
        fold,
        { chat: "chat:imessage:c-hidden-source" },
        { allowedChats: null, pluginId: "demo" },
        privacy
      )
    ).toBeNull();

    // Group chat returns only non-hidden sender messages.
    const group = readPluginChatFromFold(
      fold,
      { chat: "chat:whatsapp:c-group" },
      { allowedChats: null, pluginId: "demo" },
      privacy
    );
    expect(group?.messages.map((m) => m.id)).toEqual([
      messageRefOf("whatsapp", "m7"),
    ]);
  });

  test("enforces allowedChats opt-in on both messages and chat scopes and clamps limits", () => {
    const many = Array.from({ length: 120 }, (_, i) =>
      msg(
        `m${i}`,
        new Date(Date.parse("2026-12-25T12:00:00Z") - i * 1000).toISOString(),
        `text ${i}`
      )
    );
    const fold = makeFold([
      { chat: "c1", messages: many, name: "Chat 1", source: "whatsapp" },
      {
        chat: "c2",
        messages: [msg("x1", "2026-12-25T13:00:00Z", "other chat")],
        name: "Chat 2",
        source: "whatsapp",
      },
    ]);
    const privacy = {
      hiddenSources: [],
      visibility: { canon: (r: string) => r, hidden: NO_HIDDEN },
    };

    const allowedCtx = {
      allowedChats: ["chat:whatsapp:c1"],
      pluginId: "demo",
    };

    // messages scope only sees c1, clamped to 50 even when limit=999
    const msgs = readPluginMessagesFromFold(
      fold,
      { chat: "chat:whatsapp:c1", limit: 999 },
      allowedCtx,
      privacy
    );
    expect(msgs).toHaveLength(50);
    expect(msgs.every((m) => m.chat === "chat:whatsapp:c1")).toBe(true);

    // c2 is blocked by allowedChats
    expect(
      readPluginChatFromFold(
        fold,
        { chat: "chat:whatsapp:c2" },
        allowedCtx,
        privacy
      )
    ).toBeNull();

    // c1 is allowed, clamped to 100 even when limit=500
    const chatRes = readPluginChatFromFold(
      fold,
      { chat: "chat:whatsapp:c1", limit: 500 },
      allowedCtx,
      privacy
    );
    expect(chatRes?.messages).toHaveLength(100);
  });
});
