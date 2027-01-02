import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { digest } from "../../core/hash";
import { appendJsonl } from "../../core/jsonl";
import { Correction } from "../../records/correction";
import type { SourceEvent } from "../../records/source";
import type { SendPath } from "../../sources/shared/chat-contract";
import {
  NO_MESSAGE_ACTS,
  takesProblemOf,
} from "../../sources/shared/chat-takes";
import type { Descriptor } from "../../sources/shared/contract";
import { whatsappSource } from "../../sources/whatsapp/whatsapp-source";
import { submitOwnerRequest } from "../needs-owner/submit-owner-request";
import { resolveDraft } from "../owner-requests/draft-ask";
import { OWNER_REQUESTS } from "../owner-requests/submitted-request-events";
import { CORRECTIONS } from "../store/memory-paths";
import type { MessageDraft } from "./draft";
import { forwardDigestOf } from "./draft";

// A forward (D11): a typed card into the target chat whose words and files Life copies from the message it names when the
// card is asked, only while they are still what his preview showed. And an edit: his own message's new text.

const NOW = new Date("2026-11-18T09:00:00.000Z");
const dir = mkdtempSync(join(tmpdir(), "forward-"));
const photo = join(dir, "boat.jpg");
writeFileSync(photo, "made-up jpeg bytes");
const photoSha = digest("sha256", Buffer.from("made-up jpeg bytes"), 64);

const message = (over: Partial<SourceEvent> = {}): SourceEvent => ({
  at: "2026-11-17T08:00:00.000Z",
  chat: "66812345678@s.whatsapp.net",
  chatName: "Test Mai",
  files: [{ mime: "image/jpeg", name: "boat.jpg", path: photo, ref: "f1" }],
  fromMe: false,
  id: "wa-1",
  sender: "66812345678@s.whatsapp.net",
  source: "whatsapp",
  text: "Boat leaves at 7",
  ...over,
});

const TAKES = {
  ...NO_MESSAGE_ACTS,
  edit: {},
  file: true,
  mentions: false,
  reaction: false,
  reply: false,
};

/** A made-up chat source: its messages, found by id, and a send path that holds every `!` room. */
const chatSource = (
  name: string,
  events: () => SourceEvent[],
  refusal: SendPath["refusal"] = () => Promise.resolve(undefined)
): Descriptor => ({
  kind: "chat",
  label: name,
  messageAt: (id) => {
    const e = events().find((x) => x.id === id);
    return e && { first: e.at, last: e.at };
  },
  name,
  read: () => events(),
  send: {
    block: () => Promise.resolve(undefined),
    holds: (chats) => chats.filter((c) => c.startsWith("!")),
    limitMs: () => 1000,
    refusal,
    send: () => Promise.resolve(["$ev"]),
    takes: () => TAKES,
  },
  onMap: false,
  silentAfter: 0,
});

const room: SourceEvent = {
  at: "2026-11-10T12:00:00.000Z",
  chat: "!kit:life.local",
  chatName: "Test Kit",
  fromMe: false,
  id: "ln-1",
  sender: "Test Kit",
  source: "line",
  text: "hi",
};

let source = message();
const whatsapp: Descriptor = {
  ...chatSource("whatsapp", () => [source]),
  shownTextOf: whatsappSource.shownTextOf,
};
const forward = (digestShown: string, over: Partial<MessageDraft> = {}) => ({
  channel: "line",
  forwards: { digest: digestShown, message: "msg:whatsapp|wa-1" },
  to: "!kit:life.local",
  ...over,
});
const shown = forwardDigestOf("Boat leaves at 7", [photoSha]);

beforeEach(() => {
  source = message();
});
afterEach(() => rmSync(CORRECTIONS, { force: true }));

test("forward-copies-at-ask: a WhatsApp message forwards into a LINE chat, its words and files copied and stamped at ask; a source changed since the preview is refused", async () => {
  const line = chatSource("line", () => [room]);
  const stored = await resolveDraft(forward(shown), NOW, [whatsapp, line]);
  expect(stored).toMatchObject({
    channel: "line",
    chat: "!kit:life.local",
    forwards: { digest: shown, message: "msg:whatsapp|wa-1" },
    text: "Boat leaves at 7",
    to: "Test Kit",
  });
  expect(stored.files?.map((f) => f.sha256)).toEqual([photoSha]);
  // Edited after the ask: the card keeps what was copied.
  source = message({ text: "Boat leaves at 8" });
  expect(stored.text).toBe("Boat leaves at 7");
  // Edited between the preview and the ask: refused.
  await expect(
    resolveDraft(forward(shown), NOW, [whatsapp, line])
  ).rejects.toThrow("Not asked: that message changed since you previewed it");
});

test("a WhatsApp message itself forwarded goes on without its bridge's line, as the chat page previews it", async () => {
  const line = chatSource("line", () => [room]);
  source = message({ text: "↷ Forwarded\n\nBoat leaves at 7" });
  const words = await resolveDraft(forward(shown), NOW, [whatsapp, line]);
  expect(words.text).toBe("Boat leaves at 7");
  source = message({ text: "↷ Forwarded\n\n" });
  const photoAlone = forward(forwardDigestOf("", [photoSha]));
  const alone = await resolveDraft(photoAlone, NOW, [whatsapp, line]);
  expect(alone.text ?? "").toBe("");
  expect(alone.files?.map((f) => f.sha256)).toEqual([photoSha]);
});

test("a forward of a message he deleted, or one no reader finds, is refused", async () => {
  const line = chatSource("line", () => [room]);
  appendJsonl(CORRECTIONS, Correction, [
    {
      at: NOW.toISOString(),
      cuts: [],
      kind: "deleted",
      oldHashes: [],
      refs: ["msg:whatsapp|wa-1"],
      said: "0123456789abcdef",
      schemaVersion: 1,
      shown: [],
      withSources: false,
    },
  ]);
  await expect(
    resolveDraft(forward(shown), NOW, [whatsapp, line])
  ).rejects.toThrow("Not asked: that message was deleted");
  rmSync(CORRECTIONS, { force: true });
  await expect(
    resolveDraft(
      forward(shown, {
        forwards: { digest: shown, message: "msg:whatsapp|wa-9" },
      }),
      NOW,
      [whatsapp, line]
    )
  ).rejects.toThrow("Not asked: that message was deleted");
});

test("forward-too-big-for-a-draft: a message over a draft's 4000 characters is refused in words, any number of its files taken", async () => {
  const line = chatSource("line", () => [room]);
  const long = "x".repeat(5000);
  source = message({ text: long });
  await expect(
    resolveDraft(forward(forwardDigestOf(long, [photoSha])), NOW, [
      whatsapp,
      line,
    ])
  ).rejects.toThrow("Not asked: that message holds more words");
  source = message({
    files: Array.from({ length: 11 }, (_, i) => ({
      mime: "image/jpeg",
      name: "boat.jpg",
      path: photo,
      ref: `f${i}`,
    })),
  });
  const many = await resolveDraft(
    forward(
      forwardDigestOf(
        "Boat leaves at 7",
        Array.from({ length: 11 }, () => photoSha)
      )
    ),
    NOW,
    [whatsapp, line]
  );
  expect(many.files).toHaveLength(11);
});

test("a forward with files into a chat that takes none is refused with words; a text-only one is asked", async () => {
  const noFiles = chatSource(
    "line",
    () => [room],
    (o) => Promise.resolve(takesProblemOf(o, { ...TAKES, file: false }))
  );
  await expect(
    resolveDraft(forward(shown), NOW, [whatsapp, noFiles])
  ).rejects.toThrow("line can't send this: this chat takes no files");
  source = message({ files: undefined });
  expect(
    await resolveDraft(forward(forwardDigestOf("Boat leaves at 7", [])), NOW, [
      whatsapp,
      noFiles,
    ])
  ).toMatchObject({ text: "Boat leaves at 7" });
});

test("a forward or an edit into a chat whose bridge is off is refused, never stored for him to copy unchecked", async () => {
  const off = chatSource("line", () => [room]);
  if (!off.send) {
    throw new Error("expected send path on chatSource");
  }
  const blocked: Descriptor = {
    ...off,
    send: {
      ...off.send,
      block: () => Promise.resolve("line's bridge isn't on this Mac"),
    },
  };
  source = message({ files: undefined, text: "Boat leaves at 8" });
  await expect(
    resolveDraft(forward(forwardDigestOf("Boat leaves at 7", [])), NOW, [
      whatsapp,
      blocked,
    ])
  ).rejects.toThrow("his to copy and send himself: text only");
  await expect(
    resolveDraft(
      {
        channel: "line",
        replacesMessage: "ln-1",
        text: "Boat at 7",
        to: "!kit:life.local",
      },
      NOW,
      [blocked]
    )
  ).rejects.toThrow("his to copy and send himself: text only");
});

test("an edit names his own message still in the chat: anyone else's, or one gone, is refused", async () => {
  const line = chatSource("line", () => [
    room,
    { ...room, fromMe: true, id: "mine" },
    { ...room, fromMe: true, id: "caption", files: message().files },
  ]);
  const edit = (replacesMessage: string) =>
    resolveDraft(
      {
        channel: "line",
        replacesMessage,
        text: "Boat at 7",
        to: "!kit:life.local",
      },
      NOW,
      [line]
    );
  await expect(edit("caption")).rejects.toThrow("without attachments");
  expect(await edit("mine")).toMatchObject({
    quoted: { text: room.text },
    replacesMessage: "mine",
    text: "Boat at 7",
  });
  await expect(edit("ln-1")).rejects.toThrow("isn't a message of his");
  await expect(edit("gone")).rejects.toThrow("isn't a message of his");
});

test("only an agent proposal needs to quote the full original for approval", async () => {
  const line = chatSource("line", () => [
    room,
    { ...room, fromMe: true, id: "mine", text: "the gate pin is 1234" },
  ]);
  const edit = {
    channel: "line",
    replacesMessage: "mine",
    text: "Use the side entrance",
    to: "!kit:life.local",
  };
  await expect(resolveDraft(edit, NOW, [line])).rejects.toThrow(
    "Not asked: Life can't show the full original"
  );
  const typed = await resolveDraft(edit, NOW, [line], undefined, "typed");
  expect(typed.quoted).toBeUndefined();
  expect(typed.replacesMessage).toBe("mine");
});

test("forwards stay phone-only and edits reach target validation", async () => {
  rmSync(OWNER_REQUESTS, { force: true });
  const ask = (draft: object, context = "Mai asked when the boat leaves.") =>
    submitOwnerRequest(
      "planner",
      {
        context,
        deadline: new Date(NOW.getTime() + 2 * 3_600_000).toISOString(),
        draft: { channel: "line", to: "!kit:life.local", ...draft },
        links: [],
        onSilence: null,
        options: [
          { id: "send", label: "Send", outgoing: true },
          { icon: "drop", id: "drop", label: "Don't send" },
        ],
        question: "Send this to Kit?",
        title: "To Kit",
      },
      NOW,
      (d, now) => resolveDraft(d, now, [chatSource("line", () => [room])])
    );
  // A draft and its chat can say it all: nothing above it.
  expect((await ask({ text: "Boat at 7" }, "")).id).toStartWith("dec_");
  rmSync(OWNER_REQUESTS, { force: true });
  await expect(ask({ forwards: forward(shown).forwards })).rejects.toThrow(
    "Not asked: a typed card is asked only from his phone or Mac app"
  );
  await expect(
    ask({ replacesMessage: "ln-2", text: "Boat at 7" })
  ).rejects.toThrow("isn't a message of his");
});

test("approval rechecks the full original after refresh, ignoring unrelated messages", async () => {
  const original = `${"x".repeat(320)}six`;
  let current = { ...room, fromMe: true, id: "mine", text: original };
  const line = chatSource("line", () => [
    current,
    { ...room, at: new Date().toISOString() },
  ]);
  const edits: string[] = [];
  if (!line.send) throw new Error("Missing path");
  line.send.edit = (_, id, text) => {
    edits.push(`${id}${text}`);
    return Promise.resolve();
  };
  const draft = await resolveDraft(
    {
      channel: "line",
      to: "!kit:life.local",
      text: "seven",
      replacesMessage: "mine",
    },
    NOW,
    [line]
  );
  expect(draft.quoted?.text).toBe(original);
  const { sendDraft } = await import("../owner-requests/draft-send");
  const steps = {
    isChatChecked: false,
    since: { at: NOW.toISOString(), id: null, sameSecond: [] },
  };
  await expect(
    sendDraft(
      draft,
      "test",
      {
        ...steps,
        freshen: () => {
          current.text = `${"x".repeat(320)}eight`;
          return Promise.resolve();
        },
      },
      [line]
    )
  ).rejects.toThrow("original message changed");
  current = { ...current, deleted: true };
  await expect(sendDraft(draft, "test", steps, [line])).rejects.toThrow(
    "isn't a message of his"
  );
  expect(edits).toEqual([]);
  current = { ...current, deleted: false, text: original };
  await sendDraft(draft, "test", steps, [line]);
  expect(edits).toEqual(["mineseven"]);
});
