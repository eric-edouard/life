import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { rmSync } from "node:fs";

import {
  mayHaveHappened,
  mayNotBeDeleted,
} from "@life/server/src/core/refused";

import { rowsOf } from "../../core/jsonl";
import { setSettings } from "../../core/settings";
import type { StoredDraft } from "../../memory/asks/draft";
import { unsendDraft } from "../../memory/owner-requests/draft-unsend";
import { chatRefOf } from "../../memory/refs/refs";
import { SOURCES } from "../../memory/units/sources";
import { OwnerChange } from "../../records/owner-change";
import type { SendPath } from "../../sources/shared/chat-contract";
import {
  NO_MESSAGE_ACTS,
  windowProblemOf,
} from "../../sources/shared/chat-takes";
import type { Descriptor } from "../../sources/shared/contract";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { fakeMessaging } from "../../test-data/messaging-fake";
import { OWNER_CHANGES } from "../health/owner-changes";
import { actInChatByHisWord, CHAT_ACT_REFUSAL } from "./chat-acts";
import {
  CHAT_MARKS,
  CHAT_READ_THROUGH,
  readChatReadThrough,
} from "./chat-marks";

// His chat acts (`act_in_chat`), on made-up chats: his phone only, the switches off until he turns them on, unsend only
// his own message within its window, typing kept in his action log only when it turns on or off. Each answer kind is a
// wire fixture Kit decodes.

const BEN = "33600000001@s.whatsapp.net";
const CHAT = chatRefOf("whatsapp", BEN);
const id = (n: string) => `whatsapp:${BEN}/${n}`;
const msg = (n: string) => `msg:whatsapp|${id(n)}`;
const NOW = new Date("2026-12-09T12:00:00.000Z");
const PHONE = { clientId: "phone-client", isOwnersApp: true };

let calls: unknown[][];
let markReadError: Error | undefined;
let unsendError: Error | undefined;
let sources: Descriptor[];

const path: SendPath = {
  block: () => Promise.resolve(undefined),
  holds: (chats) => chats,
  limitMs: () => 1000,
  markRead: (...a) => {
    calls.push(["markRead", ...a]);
    return markReadError ? Promise.reject(markReadError) : Promise.resolve();
  },
  refusal: () => Promise.resolve(undefined),
  send: () => Promise.resolve(["$sent"]),
  takes: () => ({
    ...NO_MESSAGE_ACTS,
    file: true,
    mentions: false,
    reaction: true,
    readReceipts: true,
    reply: true,
    typing: true,
    unsend: { maxAgeS: 120 },
  }),
  typing: (...a) => {
    calls.push(["typing", ...a]);
    return Promise.resolve();
  },
  unreact: (...a) => {
    calls.push(["unreact", ...a]);
    return Promise.resolve();
  },
  unsend: (...a) => {
    calls.push(["unsend", ...a]);
    return unsendError ? Promise.reject(unsendError) : Promise.resolve();
  },
  unsendLine: (chat, sentAt, now) =>
    windowProblemOf(path.takes(chat), "unsend", sentAt, now) !== undefined
      ? undefined
      : "It is deleted for both of you.",
};

beforeEach(() => {
  setSystemTime(NOW);
  calls = [];
  markReadError = undefined;
  unsendError = undefined;
  const wa = fakeMessaging([{ chat: BEN, members: ["+33600000001"] }]);
  wa.add(BEN, {
    at: "2026-12-09T11:00:00.000Z",
    fromMe: true,
    id: id("1"),
    sender: "me",
    text: "An hour ago",
  });
  wa.add(BEN, {
    at: "2026-12-09T11:59:30.000Z",
    id: id("2"),
    sender: "+33600000001",
    text: "Half a minute ago",
  });
  wa.add(BEN, {
    at: "2026-12-09T11:59:40.000Z",
    fromMe: true,
    id: id("3"),
    sender: "me",
    text: "Twenty seconds ago",
  });
  const whatsapp = SOURCES.find((d) => d.name === "whatsapp");
  if (!whatsapp) {
    throw new Error("missing whatsapp descriptor");
  }
  sources = [
    {
      ...whatsapp,
      messaging: wa.reads,
      send: path,
    },
  ];
});
afterEach(() => {
  setSystemTime();
  setSettings({ messaging: null });
  for (const f of [CHAT_MARKS, CHAT_READ_THROUGH, OWNER_CHANGES]) {
    rmSync(f, { force: true });
  }
});

const act = (a: Parameters<typeof actInChatByHisWord>[0], by = PHONE) =>
  actInChatByHisWord(a, by, sources);

test("chat-signals-off-by-default: a read moves read in Life through at once and sends no receipt; typing sends nothing; only his phone acts", async () => {
  const read = await act({ act: "read", chat: CHAT, message: msg("2") });
  expect(read).toEqual({
    done: false,
    skipped: "Read receipts are off for WhatsApp",
  });
  expectWire("act_in_chat_skipped", read);
  expect(readChatReadThrough().chats[CHAT]?.id).toBe(id("2"));
  expect(await act({ act: "typing", chat: CHAT, typing: true })).toEqual({
    done: false,
    skipped: "Typing is off for WhatsApp",
  });
  expect(calls).toEqual([]);
  await expect(
    act(
      { act: "read", chat: CHAT, message: msg("2") },
      { clientId: "claude-client", isOwnersApp: false }
    )
  ).rejects.toThrow(CHAT_ACT_REFUSAL);
});

test("with receipts on, a read sends his receipt; one the network may not have taken answers unsure", async () => {
  setSettings({ messaging: { readReceipts: { whatsapp: true } } });
  const done = await act({ act: "read", chat: CHAT, message: msg("2") });
  expect(done).toEqual({ done: true });
  expectWire("act_in_chat_done", done);
  expect(calls).toEqual([["markRead", BEN, id("2")]]);
  markReadError = mayHaveHappened(
    "the homeserver didn't answer (500): read the chat"
  );
  const unsure = await act({ act: "read", chat: CHAT, message: msg("2") });
  expect(unsure).toEqual({
    done: false,
    unsure: "the homeserver didn't answer (500): read the chat",
  });
  expectWire("act_in_chat_unsure", unsure);
});

test("unsend-only-his-own: his own message, confirmed, within the chat's window; Undo of a reaction or edit card is refused and deletes nothing", async () => {
  const unsend = (n: string, confirmed?: true) =>
    act({ act: "unsend", chat: CHAT, confirmed, message: msg(n) });
  expect(await unsend("2", true)).toEqual({
    refused: "Not deleted: that message isn't yours.",
  });
  expect(await unsend("3")).toEqual({
    refused: "Not deleted: confirm it first.",
  });
  const late = await unsend("1", true);
  expect(late).toEqual({
    refused:
      "Not deleted: this chat allows unsending for 2 minutes after it was sent.",
  });
  expectWire("act_in_chat_refused", late);
  expect(calls).toEqual([]);
  expect(await unsend("3", true)).toEqual({ done: true });
  expect(calls).toEqual([["unsend", BEN, id("3")]]);
  unsendError = mayNotBeDeleted(
    "Messages didn't show it unsent in time: read the chat"
  );
  expect(await unsend("3", true)).toEqual({
    done: false,
    unsure: "Messages didn't show it unsent in time: read the chat",
  });
  unsendError = undefined;
  const card = { channel: "whatsapp", chat: BEN, to: "Ben" } as StoredDraft;
  await expect(
    unsendDraft(
      { ...card, onMessage: id("2"), reaction: "👍" },
      { eventIds: ["$r"], sentAt: NOW.toISOString() },
      sources
    )
  ).rejects.toThrow("Not undone: remove the reaction from its message.");
  await expect(
    unsendDraft(
      { ...card, replacesMessage: id("3"), text: "Fixed" },
      { eventIds: [id("3")], sentAt: NOW.toISOString() },
      sources
    )
  ).rejects.toThrow("Not undone: edit the message again.");
  expect(calls).toHaveLength(2);
});

test("typing goes out only while he allows it, and his action log keeps its on and off, never a renewal; unreact removes his reaction", async () => {
  setSettings({ messaging: { typing: { whatsapp: true } } });
  for (const typing of [true, true, true, false]) {
    expect(await act({ act: "typing", chat: CHAT, typing })).toEqual({
      done: true,
    });
  }
  expect(
    await act({ act: "unreact", chat: CHAT, key: "👍", message: msg("2") })
  ).toEqual({ done: true });
  expect(calls).toEqual([
    ["typing", BEN, true],
    ["typing", BEN, true],
    ["typing", BEN, true],
    ["typing", BEN, false],
    ["unreact", BEN, id("2"), "👍"],
  ]);
  expect(
    rowsOf(OWNER_CHANGES, OwnerChange)
      .filter((c) => c.act === "chat-act")
      .map((c) => c.what)
  ).toEqual(["typing on", "typing off", `removed his 👍 from ${msg("2")}`]);
});

// Regression case chat-act-input-refused: a chat act's input mistake answers `{refused}` like its other refusals, never a raw error.
test("chat-act-input-refused: no message, another chat's message, a read past the chat and a bad chat ref answer refused", async () => {
  expect(await act({ act: "unreact", chat: CHAT, key: "👍" })).toEqual({
    refused: "Not done: `unreact` needs `message`.",
  });
  const elsewhere = "msg:telegram|telegram:1/2";
  expect(
    await act({ act: "unreact", chat: CHAT, key: "👍", message: elsewhere })
  ).toEqual({
    refused: `Not done: "${elsewhere}" is not a message of this chat.`,
  });
  expect(await act({ act: "read", chat: CHAT, message: msg("9") })).toEqual({
    refused: `Not done: ${msg("9")} is not in ${CHAT}.`,
  });
  expect(await act({ act: "typing", chat: "chat:", typing: true })).toEqual({
    refused: 'Not done: "chat:" is not a chat ref.',
  });
  expect(calls).toEqual([]);
});
