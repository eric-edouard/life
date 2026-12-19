import {
  describe,
  expect,
  test as it,
  mock,
  onTestFinished,
  spyOn,
} from "bun:test";
import { rm } from "node:fs/promises";

import { clock } from "../../core/clock";
import { chatRefOf } from "../../memory/refs/refs";
import { fakeMessaging } from "../../test-data/messaging-fake";
import { CHAT_MARKS, changeLocalChatState } from "../messaging/chat-marks";
import { hostObserverReaders } from "./observer-readers";

const chatMarks: typeof import("../messaging/chat-marks") =
  await import("../messaging/chat-marks");

describe("hostObserverReaders chatState", (): void => {
  it("observer-chat-state-context: hostObserverReaders exposes muted, archived, and silenced chat state without blocking", async (): Promise<void> => {
    onTestFinished(async (): Promise<void> => {
      mock.restore();
      await rm(CHAT_MARKS, { force: true });
    });

    const line = fakeMessaging([
      { chat: "!muted", members: ["kai"] },
      { chat: "!archived", members: ["sam"] },
      { chat: "!silenced", members: ["leo"] },
      { chat: "!normal", members: ["ana"] },
    ]);
    spyOn(chatMarks, "messagingNow").mockImplementation((source: string) =>
      source === "line" ? line.reads : undefined
    );

    await changeLocalChatState(
      {
        chats: [{ chat: chatRefOf("line", "!muted") }],
        mutedUntil: "always",
      },
      { from: "typed", said: "mute this chat" }
    );
    await changeLocalChatState(
      {
        archived: true,
        chats: [{ chat: chatRefOf("line", "!archived") }],
      },
      { from: "typed", said: "archive this chat" }
    );
    await changeLocalChatState(
      {
        notify: "off",
        person: "person:leo",
      },
      { from: "typed", said: "silence leo" }
    );

    const readers = hostObserverReaders(clock());
    expect(
      readers.chatState?.({
        channel: "line",
        chat: "!muted",
        people: ["person:kai"],
      })
    ).toStrictEqual({ muted: true });
    expect(
      readers.chatState?.({
        channel: "line",
        chat: "!archived",
        people: ["person:sam"],
      })
    ).toStrictEqual({ archived: true });
    expect(
      readers.chatState?.({
        channel: "line",
        chat: "!silenced",
        people: ["person:leo"],
      })
    ).toStrictEqual({ silenced: true });
    expect(
      readers.chatState?.({
        channel: "line",
        chat: "!normal",
        people: ["person:ana"],
      })
    ).toBeUndefined();
  });
});
