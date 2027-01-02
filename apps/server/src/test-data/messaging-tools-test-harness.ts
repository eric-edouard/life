import "./only-in-tests";
import { afterEach, beforeEach, expect } from "bun:test";
import { rmSync } from "node:fs";

import type { AuthInfo } from "@modelcontextprotocol/server";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";

import { OWNER_CHANGES } from "../host/health/owner-changes";
import { lifeServerOf, tool } from "../host/http/mcp-tool";
import {
  changeLocalChatStateOver,
  messagingToolsOf,
} from "../host/http/tools/messaging-tools";
import { connectorWriteOf } from "../host/http/tools/shared-write";
import type {
  ChatReadDeps,
  MessagingSource,
} from "../host/messaging/chat-fold";
import { CHAT_MARKS, CHAT_READ_THROUGH } from "../host/messaging/chat-marks";
import type { TranslateDeps } from "../host/messaging/translate-text";
import type { Deletions } from "../memory/corrections/deletions";
import { NO_DELETIONS } from "../memory/corrections/deletions";
import { chatRefOf } from "../memory/refs/refs";
import { CHAT_SEARCH } from "../memory/search/chat-search-index";
import type { ChatTakes, SendPath } from "../sources/shared/chat-contract";
import { whatsappSource } from "../sources/whatsapp/whatsapp-source";
import { fakeMessaging, fakePeople } from "./messaging-fake";

// The shared setup of the Messaging tools' tests (`messaging-tools.test.ts`, `messaging-words-tools.test.ts`): one
// fake network, its chat-read deps and his app's calls, fresh for each test.

// The Messaging tools (host/http/tools/messaging-tools.ts) on made-up chats: his token only, every app on it served;
// a page's files as sealed chat file tokens; search never answers his hidden messages; and with no messaging source,
// only the chat list, empty. Each answer is the wire fixture Kit decodes.

export const KEY = "33".repeat(32);
export const BEN = "33600000001@s.whatsapp.net";
export const id = (n: string) => `whatsapp:${BEN}/${n}`;
export const AT = "2026-12-09T09:12:00.000Z";

export let wa: ReturnType<typeof fakeMessaging>;
export let sources: MessagingSource[];
export let deletions: Deletions;
export let cards: ReturnType<ChatReadDeps["cards"]>;
/** One answered card his phone sent into Ben's chat: the page names the message it sent (`sentByCard`). */
export const SENT_CARDS: ReturnType<ChatReadDeps["cards"]> = [
  {
    asker: "test",
    at: "2026-12-09T09:10:00.000Z",
    context: "",
    deadline: "2026-12-10T09:10:00.000Z",
    draft: {
      channel: "whatsapp",
      chat: BEN,
      text: "Dinner on friday?",
      to: BEN,
    },
    id: "dec_00000000000c",
    kind: "asked",
    links: [],
    onSilence: null,
    options: [{ id: "send", label: "Send" }],
    question: "Send to Ben?",
    schemaVersion: 3,
    send: {
      at: "2026-12-09T09:11:00.000Z",
      eventId: id("1"),
      id: "dec_00000000000c",
      kind: "sent",
      schemaVersion: 3,
    },
    state: "answered",
    title: "Ben",
  },
];

export const deps: ChatReadDeps = {
  cards: () => cards,
  chatPictures: () => ({}),
  ownerRequestsStamp: () => "d0",
  deletions: () => deletions,
  fileTexts: () =>
    new Map([[`${id("0")}#1`, { text: "On arrive dans 10 minutes" }]]),
  handlePictures: () => ({}),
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
    reach: new Map(names.map((n) => [n, { state: "unknown" as const }])),
    seq: 0,
  }),
};

export const REF = chatRefOf("whatsapp", BEN);
export let translated: unknown[];
export const chatNow = (ref: string) =>
  Promise.resolve(ref === REF ? wa.reads.page(BEN, {}, 30) : undefined);
export const SHORT = {
  kind: "chat" as const,
  quotes: [],
  text: "Short.",
  writer: "owner" as const,
};
export const style = () => Promise.resolve({ digest: "s1", lines: [SHORT] });
export const translate: TranslateDeps = {
  ask: (input) => {
    translated.push(input);
    return Promise.resolve({
      back: "I have sent it to you",
      differs: "Thai makes you sound a little more polite here.",
      text: "ส่งให้แล้วนะครับ",
    });
  },
  chat: chatNow,
  style,
};
export const model = () => ({ translate });

export const TAKES: ChatTakes = {
  edit: { maxAgeS: 900 },
  file: true,
  mentions: false,
  reaction: true,
  readReceipts: true,
  reply: true,
  typing: true,
  unsend: { maxAgeS: 172_800 },
};
/** Registers the fresh setup before each of the calling test file's tests, and its cleanup after: each file calls it once. */
export function useMessagingToolsSetup() {
  beforeEach(() => {
    cards = SENT_CARDS;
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
        send: {
          block: () => Promise.resolve(undefined),
          holds: () => [],
          limitMs: () => 1000,
          people: () => 2,
          refusal: () => Promise.resolve(undefined),
          send: () => Promise.resolve([]),
          takes: () => TAKES,
        } satisfies SendPath,
      },
    ];
  });
  afterEach(() => {
    for (const f of [
      CHAT_MARKS,
      CHAT_READ_THROUGH,
      OWNER_CHANGES,
      CHAT_SEARCH,
      `${CHAT_SEARCH}-shm`,
      `${CHAT_SEARCH}-wal`,
    ]) {
      rmSync(f, { force: true });
    }
  });
}

export const META = {
  "io.modelcontextprotocol/clientCapabilities": {},
  "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" },
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
};
export const HIS_APP: AuthInfo = {
  clientId: "made-up-claude-connector",
  extra: {},
  scopes: [],
  token: "t",
};
export const AGENT: AuthInfo = { ...HIS_APP, extra: { agent: "agt_madeup" } };

const isUnknownArray = (value: unknown): value is unknown[] =>
  Array.isArray(value);

/** A connector of the Messaging tools over `deps`, and one call to it as `auth`. */
export async function callTool(
  name: string,
  args: Record<string, unknown>,
  auth = HIS_APP
): Promise<unknown> {
  const server = lifeServerOf(
    "connector",
    new McpServer({ name: "test", version: "1" })
  );
  for (const t of [
    ...messagingToolsOf(deps, KEY, model()),
    connectorWriteOf(changeLocalChatStateOver(deps)),
  ]) {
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
  const text = data !== undefined ? data.slice(5) : body;
  const parsed: unknown = JSON.parse(text);
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("result" in parsed) ||
    parsed.result === undefined ||
    parsed.result === null
  ) {
    throw new Error(body);
  }
  const cloned: unknown = JSON.parse(JSON.stringify(parsed.result));
  return cloned;
}

export const toolAnswerOf = async (
  name: string,
  args: Record<string, unknown>
): Promise<unknown> => {
  const r: unknown = await callTool(name, args);
  const content =
    typeof r === "object" &&
    r !== null &&
    "content" in r &&
    isUnknownArray(r.content)
      ? r.content
      : [];
  const first = content[0];
  const text =
    typeof first === "object" &&
    first !== null &&
    "text" in first &&
    typeof first.text === "string"
      ? first.text
      : "";
  const isError =
    typeof r === "object" && r !== null && "isError" in r
      ? r.isError
      : undefined;
  expect(isError, text).toBe(false);
  const answer: unknown = JSON.parse(text);
  return answer;
};

/** An answer with each sealed token as one placeholder (each seal takes a fresh IV). */
export const steadyTokens = (a: unknown): unknown =>
  JSON.parse(JSON.stringify(a).replaceAll(/cf_[\w-]+/g, "cf_token"));

export const ARGS: Record<string, Record<string, unknown>> = {
  change_local_chat_state: {
    chats: [{ chat: chatRefOf("whatsapp", BEN) }],
    pinned: 1,
  },
  read_chat_list: {},
  read_messaging_chat_page: { chat: chatRefOf("whatsapp", BEN) },
  read_message_versions: { message: `msg:whatsapp|${id("2")}` },
  read_voice_note_transcript: { message: `msg:whatsapp|${id("1")}` },
  search_chat_messages: { q: "dinner" },
  adapt_message_to_chat_language: {
    chat: chatRefOf("whatsapp", BEN),
    into: "th",
    text: "I sent it",
  },
};

/** A test's own network, deletions or open cards, until the next test's setup. */
export const set = {
  cards: (value: typeof cards) => {
    cards = value;
  },
  deletions: (value: Deletions) => {
    deletions = value;
  },
  sources: (value: MessagingSource[]) => {
    sources = value;
  },
};
