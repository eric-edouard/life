import { expect, test } from "bun:test";
import { clock, MIN } from "../../core/clock";
import { chatMessage, fakeMessaging } from "../../test-data/messaging-fake";
import { parseRef } from "../refs/refs";
import { findChat } from "./find-refs";
import { openById, readChatShown } from "./open-by-id";
import { readChatsPage } from "./words";

// `fetch` of a chat ref: made-up chats on a fake LINE source.

const CHAT = "!mai:life.local";
const at = new Date(clock().getTime() - MIN).toISOString();
const line = fakeMessaging([
  { chat: CHAT, members: ["@mai:life.local"], name: "Mai" },
]);
line.add(
  CHAT,
  chatMessage({
    at,
    chat: CHAT,
    id: `line:${CHAT}/1`,
    reactions: [{ fromMe: false, key: "❤️", sender: "@mai:life.local" }],
    text: "see you at 8",
  })
);
const event = {
  at,
  chat: CHAT,
  chatName: "Mai",
  fromMe: false,
  id: `line:${CHAT}/1`,
  sender: "@mai:life.local",
  source: "line" as const,
  text: "see you at 8",
};
const sources = () => [
  { label: "LINE", messaging: line.reads, name: "line" as const },
];
const chats = () => ({ line: () => [event] });
const chatRef = (id: string) => {
  const r = parseRef(id);
  if ("error" in r || r.kind !== "chat") {
    throw new Error(id);
  }
  return r;
};

// fetch-chat-is-agents-view: a `chat:` ref opens as agents read chats (`read_chat_history`, redacted), never a Messaging read.
test("fetch-chat-is-agents-view: a chat ref opens its name, source and read_chat_history' own lines; an unknown one says so", async () => {
  const ref = `chat:line|${CHAT}`;
  const found = findChat(chatRef(ref), sources, chats);
  if (!found.found) {
    throw new Error(found.why);
  }
  const shown = String(await readChatShown(found));
  const read = String(await readChatsPage({ chat: CHAT }, chats()));
  expect(shown).toContain(`Chat "Mai" on LINE (${ref})`);
  expect(shown).toEndWith(read.split("\n").slice(2).join("\n"));
  for (const messagingOnly of [
    "❤️",
    "readThrough",
    "cf_",
    "reactions",
    "+66 81 234 5678",
  ]) {
    expect(shown).not.toContain(messagingOnly);
  }
  expect(
    findChat(chatRef("chat:line|!nobody:life.local"), sources, chats)
  ).toEqual({
    found: false,
    why: "no chat chat:line|!nobody:life.local on a source that is on",
  });
  // Through `fetch`'s one entry, with no such source on: said, never thrown.
  expect(
    String(
      await openById(
        "chat:whatsapp|33600000009@s.whatsapp.net",
        undefined,
        undefined,
        () => Promise.resolve("")
      )
    )
  ).toContain(
    "(no chat chat:whatsapp|33600000009@s.whatsapp.net on a source that is on)"
  );
});
