import { afterEach, expect, test } from "bun:test";

import { refuseOutwardInCopy } from "../../core/replay";
import { cursorAt } from "../../memory/asks/draft";
import { sendDraft } from "../../memory/owner-requests/draft-send";
import { sendOnAnswer } from "../../memory/owner-requests/owner-request-send";
import { writeVoiceServer } from "../../voice-server/voice-server-call";
import { changeTodoItem } from "./change-todo-item";

const refused = /refused in a measured copy/;

afterEach(() => {
  delete process.env.LIFE_NOW;
});

test("an outward act is refused in a measured copy, before it reads anything", async () => {
  expect(() => refuseOutwardInCopy("a send")).not.toThrow();
  process.env.LIFE_NOW = "2026-11-20T08:00:00.000Z";
  expect(() => refuseOutwardInCopy("a send")).toThrow(refused);
  await expect(
    sendDraft(
      {
        channel: "whatsapp",
        chat: "155@s.whatsapp.net",
        text: "hi",
        to: "Kit",
      },
      "txn",
      {
        isChatChecked: true,
        since: cursorAt(new Date(0)),
      }
    )
  ).rejects.toThrow(refused);
  await expect(
    sendOnAnswer(
      {
        answer: {
          at: "2026-11-20T08:00:00.000Z",
          id: "dec_1",
          kind: "answered",
          options: ["send"],
          schemaVersion: 3,
          via: "ask",
        },
        ask: "send",
        asker: "agent",
        at: "2026-11-20T08:00:00.000Z",
        context: "",
        deadline: "2026-11-21T08:00:00.000Z",
        draft: {
          channel: "whatsapp",
          chat: "100@s.whatsapp.net",
          text: "hi",
          to: "Kit",
        },
        id: "dec_1",
        kind: "asked",
        links: [],
        onSilence: null,
        options: [{ id: "send", label: "Send", outgoing: true }],
        question: "Send?",
        schemaVersion: 3,
        title: "Send",
      },
      { deliver: sendDraft }
    )
  ).rejects.toThrow(refused);
  await expect(
    changeTodoItem({
      change: { kind: "add", title: "Buy milk" },
      instruction: {
        at: "2026-11-20T08:00:00.000Z",
        quote: "buy milk",
        ref: "session:1",
      },
      via: "session",
      why: "test",
    })
  ).rejects.toThrow(refused);
  await expect(
    writeVoiceServer({ body: {}, method: "POST", path: "/notifications" })
  ).rejects.toThrow(refused);
});
