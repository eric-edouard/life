import { expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";

import { clock, MIN } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { readOwnerName } from "../../models/prompt-parts";
import { FileEntry } from "../../records/file-entry";
import type { SourceEvent } from "../../records/source";
import { chatMessage, fakeMessaging } from "../../test-data/messaging-fake";
import { findChat, readsOnce } from "../lookups/find-refs";
import { readChatsPage } from "../lookups/words";
import { readPeople } from "../people/read-people";
import { parseRef } from "../refs/refs";
import { FILES } from "../store/memory-paths";
import * as sourcesModule from "../units/sources";
import { openById, readChatShown } from "./open-by-id";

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
  const shown = await readChatShown(found);
  const protectedChat = await readChatShown({
    ...found,
    name: "Door code: 8271",
  });
  expect(protectedChat).not.toContain("8271");
  expect(protectedChat).toContain(ref);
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
  const opened = await openById(
    "chat:whatsapp|33600000009@s.whatsapp.net",
    undefined,
    undefined,
    () => Promise.resolve("")
  );
  expect(
    typeof opened === "string" ? opened : JSON.stringify(opened)
  ).toContain(
    "(no chat chat:whatsapp|33600000009@s.whatsapp.net on a source that is on)"
  );
});

test("evidence-message-readable: opening a message ref shows resolved sender, readable local time, and words or photo reading without raw internal refs or ISO timestamps", async () => {
  const id = "whatsapp:66810000099@s.whatsapp.net/SYNTHETIC_MSG_1";
  const fileRef = id;
  const events: SourceEvent[] = [
    {
      at: "2026-12-17T03:45:46.000Z",
      chat: "66810000099@s.whatsapp.net",
      chatName: "+66 81 000 0099",
      files: [
        {
          mime: "image/jpeg",
          path: "/tmp/archive/media/11111111-2222-4333-8444-555555555555.jpg",
          ref: fileRef,
        },
      ],
      fromMe: false,
      id,
      sender: "+66810000099",
      source: "whatsapp",
      text: "",
    },
    {
      at: "2026-12-17T04:00:00.000Z",
      chat: "120363000000000000@g.us",
      chatName: "Harbour Crew",
      fromMe: false,
      id: "whatsapp:120363000000000000@g.us/SYNTHETIC_MSG_2",
      sender: "+66810000099",
      source: "whatsapp",
      text: "The panels arrive Friday",
    },
    {
      at: "2026-12-17T04:10:00.000Z",
      chat: "66810000099@s.whatsapp.net",
      chatName: "+66 81 000 0099",
      fromMe: true,
      id: "whatsapp:66810000099@s.whatsapp.net/SYNTHETIC_MSG_3",
      sender: "me",
      source: "whatsapp",
      text: "Got it, thanks",
    },
  ];
  const base = sourcesModule.sourceOf("whatsapp");
  if (!sourcesModule.hasReader(base)) {
    throw new Error("whatsapp has no reader");
  }
  const waDescriptor = {
    ...base,
    messageAt: (msgId: string) => {
      const hit = events.find((e) => e.id === msgId);
      return hit !== undefined ? { first: hit.at, last: hit.at } : undefined;
    },
    read: () => events,
  };
  const spy = spyOn(sourcesModule, "enabledSources").mockReturnValue([
    waDescriptor,
  ]);
  const basePeople = await readPeople();
  const fakePeople = {
    ...basePeople,
    nameOf: (ref: string) => (ref === "person:nora" ? "Nora Lind" : ref),
    partyOf: (ref: string) =>
      ref === "person:nora"
        ? { kind: "person" as const, name: "Nora Lind", ref }
        : { kind: "person" as const, name: ref, ref },
    refOf: (ref: string) => ref,
    resolve: (handle: string) =>
      handle.replaceAll(/\s+/g, "") === "+66810000099" ? "person:nora" : null,
  };
  const reads = {
    ...readsOnce(),
    people: () => Promise.resolve(fakePeople),
  };
  appendJsonl(FILES, FileEntry, [
    {
      description: "Screenshot showing cabinet glass measurements",
      hash: "a".repeat(16),
      madeBy: {
        engine: "claude",
        model: "test",
        prompt: "test.v1",
        run: "2026-12-17T03-46-00Z",
      },
      ref: fileRef,
      schemaVersion: 1,
      text: "Glass door width 42 cm",
    },
  ]);
  try {
    const photoMsg = await openById(
      `msg:whatsapp|${id}`,
      undefined,
      undefined,
      () => Promise.resolve(""),
      reads
    );
    expect(typeof photoMsg).toBe("string");
    expect(photoMsg).toContain("Nora Lind · WhatsApp ·");
    expect(photoMsg).toContain("[Photo]");
    expect(photoMsg).toContain("Screenshot showing cabinet glass measurements");
    expect(photoMsg).toContain("Glass door width 42 cm");
    expect(photoMsg).not.toContain(id);
    expect(photoMsg).not.toContain("2026-12-17T03:45:46.000Z");
    expect(photoMsg).not.toContain("+66810000099");

    const groupMsg = await openById(
      "msg:whatsapp|whatsapp:120363000000000000@g.us/SYNTHETIC_MSG_2",
      undefined,
      undefined,
      () => Promise.resolve(""),
      reads
    );
    expect(typeof groupMsg).toBe("string");
    expect(groupMsg).toContain("Nora Lind in Harbour Crew · WhatsApp ·");
    expect(groupMsg).toContain("\nThe panels arrive Friday");

    const ownMsg = await openById(
      "msg:whatsapp|whatsapp:66810000099@s.whatsapp.net/SYNTHETIC_MSG_3",
      undefined,
      undefined,
      () => Promise.resolve(""),
      reads
    );
    expect(typeof ownMsg).toBe("string");
    // Agents read `fetch` too: the owner by name, never "You"; the time names its zone.
    // ICU joins date and time with " at" on macOS and "," on Linux: both are the same readable time.
    expect(ownMsg).toContain(`${readOwnerName()} to Nora Lind · WhatsApp ·`);
    expect(ownMsg).not.toContain("You to");
    expect(ownMsg).toMatch(
      /· [A-Z][a-z]{2} \d+, \d{4}(,| at) \d+:\d{2}\s[AP]M (GMT|UTC)/
    );
    expect(ownMsg).toContain("\nGot it, thanks");
  } finally {
    spy.mockRestore();
    rmSync(FILES, { force: true });
  }
});

test("fetch-opens-a-life-link: a ref opens the same as the `life:` link a goal or a card holds", async () => {
  const readPerson = () => Promise.resolve("");
  const open = (id: string) => openById(id, undefined, undefined, readPerson);
  for (const ref of [
    "ask/submit_request_for_owner",
    "obs_0123456789ab",
    "msg:line|line:!nobody:life.local/1",
    "payments-days:2026-02-30/2026-03-01",
  ]) {
    expect(await open(`life:${ref}`)).toEqual(await open(ref));
  }
  expect(await open("life:msg:line|line:!nobody:life.local/1")).not.toContain(
    "recording"
  );
});
