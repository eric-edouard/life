import { expect, test } from "bun:test";

import type { ChatMessage } from "../../wire/chat-message";
import {
  chatMessagesShownOf,
  chatVersionsShownOf,
  replyShownOf,
} from "./chat-deletions";
import type { Deletions } from "./deletions";
import { cutOf, NO_DELETIONS } from "./deletions";

// chat-read-applies-deletions: what he deleted, applied to Messaging's reads (memory/corrections/chat-deletions.ts).

const message = (id: string, text: string): ChatMessage => ({
  at: "2026-12-01T10:00:00.000Z",
  call: null,
  chat: "33600000001@s.whatsapp.net",
  deleted: null,
  delivery: null,
  edited: { approximate: false, at: "2026-12-01T10:01:00.000Z", versions: 2 },
  files: [
    {
      kind: "photo",
      mime: "image/jpeg",
      name: "Joe.jpg",
      present: true,
      ref: `${id}#1`,
    },
    {
      kind: "photo",
      mime: "image/jpeg",
      name: "b.jpg",
      present: true,
      ref: `${id}#2`,
    },
  ],
  fromMe: false,
  id,
  kind: "photo",
  link: {
    description: "Joe's bar",
    hasImage: true,
    title: "Joe's bar",
    url: "https://example.com",
  },
  reactions: [],
  replyTo: null,
  sender: "+33600000001",
  senderName: null,
  sticker: null,
  text,
});

const GONE = "whatsapp:33600000001@s.whatsapp.net/G1";
const CUT = "whatsapp:33600000001@s.whatsapp.net/C1";
const KEPT = "whatsapp:33600000001@s.whatsapp.net/K1";
const d: Deletions = {
  ...NO_DELETIONS,
  cuts: new Map([
    [
      `msg:whatsapp|${CUT}`,
      [cutOf(`msg:whatsapp|${CUT}`, "ok, Joe's bar", 4, 9)],
    ],
  ]),
  refs: new Set([`msg:whatsapp|${GONE}`, `file:${KEPT}#1`]),
};

test("chat-read-applies-deletions: a whole deletion is absent, a cut blanked with nothing built beside it, a file deleted on its own gone", () => {
  const shown = chatMessagesShownOf(
    "whatsapp",
    [
      message(GONE, "secret"),
      message(CUT, "ok, Joe's bar"),
      message(KEPT, "hello"),
    ],
    d
  );
  expect(shown.map((m) => m.id)).toEqual([CUT, KEPT]);
  const [cut, kept] = shown;
  expect(cut?.text).toBe("ok,       bar");
  expect(cut?.link).toBeNull();
  expect(cut?.files.map((f) => f.name)).toEqual([undefined, undefined]);
  expect(kept?.files.map((f) => f.ref)).toEqual([`${KEPT}#2`]);
  expect(kept?.link?.title).toBe("Joe's bar");
  // A deletion naming the bare read id counts too.
  expect(
    chatMessagesShownOf("whatsapp", [message(KEPT, "x")], {
      ...NO_DELETIONS,
      refs: new Set([KEPT]),
    })
  ).toEqual([]);
  // A sticker is a message like any: deleted whole it is absent, else shown as it is.
  const sticker: ChatMessage = {
    ...message("line:!room/7", ""),
    edited: null,
    files: [],
    kind: "sticker",
    link: null,
    sticker: { alt: "a cat", animated: false, format: "image" },
  };
  const gone = { ...NO_DELETIONS, refs: new Set(["msg:line|line:!room/7"]) };
  expect(chatMessagesShownOf("line", [sticker], gone)).toEqual([]);
  expect(chatMessagesShownOf("line", [sticker], NO_DELETIONS)).toEqual([
    sticker,
  ]);
  // Cut, its words are its alt, so the cut blanks there (#2672).
  const alt = "a cat at the clinic";
  const stickerCut = {
    ...NO_DELETIONS,
    cuts: new Map([
      ["msg:line|line:!room/7", [cutOf("msg:line|line:!room/7", alt, 13, 19)]],
    ]),
  };
  expect(
    chatMessagesShownOf(
      "line",
      [{ ...sticker, sticker: { alt, animated: false, format: "image" } }],
      stickerCut
    )[0]?.sticker?.alt
  ).toBe("a cat at the       ");
});

test("versions: none for a message gone or cut, even where the cut word sits elsewhere in an earlier version", () => {
  const versions = [
    { at: "a", text: "Joe's bar" },
    { at: "b", text: "ok, Joe's bar" },
  ];
  expect(chatVersionsShownOf("whatsapp", CUT, versions, d)).toEqual([]);
  expect(chatVersionsShownOf("whatsapp", GONE, versions, d)).toEqual([]);
  expect(chatVersionsShownOf("whatsapp", KEPT, versions, d)).toEqual(versions);
});

test("a reply's quote: gone when its parent is, none when its parent is cut, else the parent's shown text", () => {
  expect(replyShownOf("whatsapp", GONE, message(GONE, "secret"), d)).toEqual({
    gone: true,
    id: GONE,
  });
  expect(
    replyShownOf("whatsapp", CUT, message(CUT, "ok, Joe's bar"), d)
  ).toEqual({ id: CUT, preview: null });
  expect(replyShownOf("whatsapp", KEPT, message(KEPT, "hello"), d)).toEqual({
    id: KEPT,
    preview: "hello",
  });
});
