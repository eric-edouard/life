import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Push } from "@life/push-relay/push";

import { NO_DELETIONS } from "../../memory/corrections/deletions";
import { chatRefOf } from "../../memory/refs/refs";
import type { ChatMarksFile } from "../../records/chat-mark";
import { fakeMessaging, fakePeople } from "../../test-data/messaging-fake";
import type { ChatCursor } from "../../wire/chat-message";
import {
  chatPushIdOf,
  messageNotifyControllerOf,
  messageNotifyDecisionOf,
} from "./message-notify";

const NOW = new Date("2026-12-28T23:00:00.000Z");
const EMPTY_MARKS: Pick<ChatMarksFile, "chats" | "people"> = {
  chats: {},
  people: {},
};
const CHAT_REF = "chat:whatsapp|33600000001@s.whatsapp.net";
const GROUP_REF = "chat:whatsapp|1203630001@g.us";
const MSG = {
  at: "2026-12-28T22:59:50.000Z",
  call: null,
  deleted: null,
  fromMe: false,
  id: "m1",
  kind: "text" as const,
};

const baseInput = () => ({
  chatRef: CHAT_REF,
  groupDefault: "all" as const,
  instructions: [],
  isAlreadyRead: false,
  isFilterCaught: false,
  isGroup: false,
  isHidden: false,
  isNetworkArchived: false,
  isNetworkMuted: false,
  marks: EMPTY_MARKS,
  message: MSG,
  networkEnabled: true,
  now: NOW,
  person: "person:ben",
  reaction: null,
});

describe("messageNotifyDecisionOf", () => {
  test("notifies active by default when network is enabled", () => {
    expect(messageNotifyDecisionOf(baseInput())).toEqual({
      level: "active",
      notify: true,
    });
  });

  test("suppresses when network switch is off, fromMe, deleted, system, non-missed call, or already read", () => {
    expect(
      messageNotifyDecisionOf({ ...baseInput(), networkEnabled: false })
    ).toEqual({ notify: false, why: "network-off" });
    expect(
      messageNotifyDecisionOf({
        ...baseInput(),
        message: { ...MSG, fromMe: true },
      })
    ).toEqual({ notify: false, why: "from-me" });
    expect(
      messageNotifyDecisionOf({
        ...baseInput(),
        message: { ...MSG, deleted: { at: "2026-12-28T22:59:55.000Z" } },
      })
    ).toEqual({ notify: false, why: "deleted" });
    expect(
      messageNotifyDecisionOf({
        ...baseInput(),
        message: { ...MSG, kind: "system" },
      })
    ).toEqual({ notify: false, why: "system" });
    expect(
      messageNotifyDecisionOf({
        ...baseInput(),
        message: {
          ...MSG,
          call: { missed: false, seconds: 42, video: false },
          kind: "call",
        },
      })
    ).toEqual({ notify: false, why: "non-missed-call" });
    expect(
      messageNotifyDecisionOf({
        ...baseInput(),
        message: {
          ...MSG,
          call: { missed: true, seconds: null, video: true },
          kind: "call",
        },
      })
    ).toEqual({ level: "active", notify: true });
    expect(
      messageNotifyDecisionOf({ ...baseInput(), isAlreadyRead: true })
    ).toEqual({ notify: false, why: "already-read" });
  });

  test("enforces hidden, archived, filtered, Life mute, and network mute (explicit chat notify=on overrides network mute/filter/archive)", () => {
    expect(messageNotifyDecisionOf({ ...baseInput(), isHidden: true })).toEqual(
      { notify: false, why: "hidden" }
    );
    expect(
      messageNotifyDecisionOf({
        ...baseInput(),
        marks: { chats: { [CHAT_REF]: { archived: true } }, people: {} },
      })
    ).toEqual({ notify: false, why: "archived" });
    expect(
      messageNotifyDecisionOf({ ...baseInput(), isNetworkArchived: true })
    ).toEqual({ notify: false, why: "network-archived" });
    expect(
      messageNotifyDecisionOf({ ...baseInput(), isFilterCaught: true })
    ).toEqual({ notify: false, why: "filtered" });
    expect(
      messageNotifyDecisionOf({ ...baseInput(), isNetworkMuted: true })
    ).toEqual({ notify: false, why: "network-muted" });
    // Explicit chat notify: "on" overrides network mute & chat filter.
    expect(
      messageNotifyDecisionOf({
        ...baseInput(),
        isFilterCaught: true,
        isNetworkMuted: true,
        marks: { chats: { [CHAT_REF]: { notify: "on" } }, people: {} },
      })
    ).toEqual({ level: "active", notify: true });
    // Life mute still wins over everything.
    expect(
      messageNotifyDecisionOf({
        ...baseInput(),
        marks: {
          chats: {
            [CHAT_REF]: {
              mutedUntil: "2026-12-29T00:00:00.000Z",
              notify: "on",
            },
          },
          people: {},
        },
      })
    ).toEqual({ notify: false, why: "notify-off" });
  });

  test("applies messaging.groupNotifications default and lets explicit chat override win", () => {
    expect(
      messageNotifyDecisionOf({
        ...baseInput(),
        chatRef: GROUP_REF,
        groupDefault: "off",
        isGroup: true,
        person: null,
      })
    ).toEqual({ notify: false, why: "notify-off" });
    expect(
      messageNotifyDecisionOf({
        ...baseInput(),
        chatRef: GROUP_REF,
        groupDefault: "quiet",
        isGroup: true,
        person: null,
      })
    ).toEqual({ level: "passive", notify: true });
    expect(
      messageNotifyDecisionOf({
        ...baseInput(),
        chatRef: GROUP_REF,
        groupDefault: "off",
        isGroup: true,
        marks: { chats: { [GROUP_REF]: { notify: "on" } }, people: {} },
        person: null,
      })
    ).toEqual({ level: "active", notify: true });
  });

  test("notifies on incoming reaction to owner's message and respects quiet/interrupt instructions", () => {
    const rx = {
      at: "2026-12-28T22:59:59.000Z",
      emoji: "❤️",
      on: "m0",
      sender: "+33600000001",
    };
    expect(
      messageNotifyDecisionOf({
        ...baseInput(),
        message: null,
        reaction: rx,
      })
    ).toEqual({ level: "active", notify: true });
    // Already-read chat never fires on a reaction either.
    expect(
      messageNotifyDecisionOf({
        ...baseInput(),
        isAlreadyRead: true,
        message: null,
        reaction: rx,
      })
    ).toEqual({ notify: false, why: "already-read" });

    const mkInstruction = (
      kind: "interrupt" | "quiet"
    ): Parameters<typeof messageNotifyDecisionOf>[0]["instructions"] => [
      {
        at: "2026-12-28T22:00:00.000Z",
        effect: { about: "all", kind },
      },
    ];

    expect(
      messageNotifyDecisionOf({
        ...baseInput(),
        instructions: mkInstruction("quiet"),
      })
    ).toEqual({ level: "passive", notify: true });
    expect(
      messageNotifyDecisionOf({
        ...baseInput(),
        instructions: mkInstruction("interrupt"),
      })
    ).toEqual({ level: "time-sensitive", notify: true });
    // Narrow chat quiet mark stays passive even under global interrupt.
    expect(
      messageNotifyDecisionOf({
        ...baseInput(),
        instructions: mkInstruction("interrupt"),
        marks: { chats: { [CHAT_REF]: { notify: "quiet" } }, people: {} },
      })
    ).toEqual({ level: "passive", notify: true });
  });
});

describe("messageNotifyControllerOf", () => {
  let dir: string;
  let seenPath: string;
  const BEN = "33600000001@s.whatsapp.net";
  const BEN_REF = chatRefOf("whatsapp", BEN);

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "life-msg-notify-"));
    seenPath = join(dir, "seen-chat-messages.json");
  });
  afterEach(() => {
    rmSync(dir, { force: true, recursive: true });
  });

  test("first run seeds without flooding; new incoming pushes immediately; bursts within 3s coalesce; restart recovers unpushed", async () => {
    const wa = fakeMessaging([
      { chat: BEN, isGroup: false, members: ["+33600000001"], name: "Ben" },
    ]);
    wa.add(BEN, {
      at: "2026-12-28T22:50:00.000Z",
      fromMe: false,
      id: "m0",
      sender: "+33600000001",
      senderName: "Ben",
      text: "Old message",
    });

    let nowMs = Date.parse("2026-12-28T22:55:00.000Z");
    const pushed: Push[] = [];
    let acceptPush = true;
    let lifeReadThrough: Record<string, ChatCursor> = {};
    let marks: ChatMarksFile = {
      changed: [],
      chats: {},
      filters: [],
      people: {},
      seq: 0,
      sources: {},
    };

    const makeController = () =>
      messageNotifyControllerOf({
        coalesceMs: 30,
        deletions: () => NO_DELETIONS,
        groupDefault: () => "all",
        instructions: () => [],
        isNetworkEnabled: (s) => s === "whatsapp",
        marks: () => marks,
        now: () => new Date(nowMs),
        people: () =>
          Promise.resolve(
            fakePeople(
              { "+33600000001": "person:ben" },
              { "person:ben": { name: "Ben" } }
            )
          ),
        push: (p) => {
          pushed.push(p);
          return Promise.resolve(acceptPush);
        },
        readFilterReadings: () => ({ calls: [], chats: {} }),
        readThrough: () => lifeReadThrough,
        seenPath,
        sources: () => [{ messaging: wa.reads, name: "whatsapp" }],
      });

    // 1. First run seeds without pushing old history.
    const c1 = makeController();
    await c1.startupCatchUp();
    expect(pushed).toEqual([]);

    // 2. First new message pushes immediately (0ms) and persists cursor.
    nowMs = Date.parse("2026-12-28T22:56:00.000Z");
    wa.add(BEN, {
      at: "2026-12-28T22:56:00.000Z",
      fromMe: false,
      id: "m1",
      sender: "+33600000001",
      senderName: "Ben",
      text: "Hey!",
    });
    const levels = await c1.onChatsMoved([BEN_REF]);
    expect(levels.get(BEN_REF)).toBe("active");
    expect(pushed).toEqual([
      { kind: "chat.message", level: "active", pushId: chatPushIdOf(BEN_REF) },
    ]);

    // 3. Burst within coalesceMs queues a trailing push and does NOT advance persisted cursor before send.
    nowMs += 5;
    wa.add(BEN, {
      at: "2026-12-28T22:56:01.000Z",
      fromMe: false,
      id: "m2",
      sender: "+33600000001",
      senderName: "Ben",
      text: "Are you free?",
    });
    await c1.onChatsMoved([BEN_REF]);
    expect(pushed).toHaveLength(1);
    // Simulate crash/restart before the coalesce timer fires!
    c1.stop();

    // 4. Restarted controller recovers m2 via bounded 5-minute startupCatchUp!
    nowMs = Date.parse("2026-12-28T22:57:00.000Z");
    const c2 = makeController();
    await c2.startupCatchUp();
    expect(pushed).toHaveLength(2);
    expect(pushed[1]).toEqual({
      kind: "chat.message",
      level: "active",
      pushId: chatPushIdOf(BEN_REF),
    });

    // 5. Reading in Life triggers cross-device chat.messages.removed!
    lifeReadThrough = {
      [BEN_REF]: { at: "2026-12-28T22:56:01.000Z", id: "m2" },
    };
    const dismissed = await c2.checkDismissals();
    expect(dismissed).toEqual([chatPushIdOf(BEN_REF)]);
    expect(pushed[2]).toEqual({
      kind: "chat.messages.removed",
      removed: [chatPushIdOf(BEN_REF)],
    });

    // 6. Failed push does NOT advance persisted cursor (next check retries cleanly).
    acceptPush = false;
    nowMs = Date.parse("2026-12-28T22:58:00.000Z");
    wa.add(BEN, {
      at: "2026-12-28T22:58:00.000Z",
      fromMe: false,
      id: "m3",
      sender: "+33600000001",
      senderName: "Ben",
      text: "Still there?",
    });
    await c2.onChatsMoved([BEN_REF]);
    expect(c2.stateNow().notified[BEN_REF]?.id).toBe("m2");

    // 7. Muting in Life after push accepted also dismisses active notification.
    acceptPush = true;
    nowMs += 100;
    await c2.onChatsMoved([BEN_REF]);
    expect(c2.stateNow().notified[BEN_REF]?.id).toBe("m3");
    marks = {
      ...marks,
      chats: { [BEN_REF]: { mutedUntil: "2026-12-29T01:00:00.000Z" } },
    };
    const dismissedMute = await c2.checkDismissals();
    expect(dismissedMute).toEqual([chatPushIdOf(BEN_REF)]);
    c2.stop();
  });

  test("serializes concurrent onChatsMoved, cancels coalesce timer on read, suppresses merged hidden person, and ignores trailing system message", async () => {
    const wa = fakeMessaging([
      { chat: BEN, isGroup: false, members: ["+33600000001"], name: "Ben" },
    ]);
    const pushed: Push[] = [];
    let nowMs = Date.parse("2026-12-28T22:55:00.000Z");
    let lifeReadThrough: Record<string, ChatCursor> = {};
    let marks: ChatMarksFile = {
      changed: [],
      chats: {},
      filters: [],
      people: {},
      seq: 0,
      sources: {},
    };
    const peopleBase = fakePeople(
      { "+33600000001": "person:ben" },
      { "person:ben": { name: "Ben" } }
    );
    const peopleWithCanon = {
      ...peopleBase,
      canon: (ref: string) => (ref === "person:ben-old" ? "person:ben" : ref),
    };

    const ctrl = messageNotifyControllerOf({
      coalesceMs: 40,
      deletions: () => NO_DELETIONS,
      groupDefault: () => "all",
      instructions: () => [],
      isNetworkEnabled: (s) => s === "whatsapp",
      marks: () => marks,
      now: () => new Date(nowMs),
      people: () => Promise.resolve(peopleWithCanon),
      push: async (p) => {
        await Bun.sleep(10);
        pushed.push(p);
        return true;
      },
      readFilterReadings: () => ({ calls: [], chats: {} }),
      readThrough: () => lifeReadThrough,
      seenPath,
      sources: () => [{ messaging: wa.reads, name: "whatsapp" }],
    });

    await ctrl.startupCatchUp();

    // 1. Real message followed immediately by a system message still notifies (not shadowed).
    nowMs = Date.parse("2026-12-28T22:56:00.000Z");
    wa.add(BEN, {
      at: "2026-12-28T22:56:00.000Z",
      fromMe: false,
      id: "m1",
      sender: "+33600000001",
      senderName: "Ben",
      text: "Real message",
    });
    wa.add(BEN, {
      at: "2026-12-28T22:56:01.000Z",
      fromMe: false,
      id: "m1-sys",
      kind: "system",
      sender: "+33600000001",
      senderName: "Ben",
      text: "Security code changed",
    });

    // 2. Concurrent onChatsMoved calls serialize -> exactly ONE push, zero duplicates.
    await Promise.all([
      ctrl.onChatsMoved([BEN_REF]),
      ctrl.onChatsMoved([BEN_REF]),
    ]);
    expect(pushed).toHaveLength(1);

    // 3. Coalesced burst cancelled cleanly when read mid-window -> zero phantom push after timer elapses.
    nowMs += 5;
    wa.add(BEN, {
      at: "2026-12-28T22:56:02.000Z",
      fromMe: false,
      id: "m2",
      sender: "+33600000001",
      senderName: "Ben",
      text: "Second burst msg",
    });
    await ctrl.onChatsMoved([BEN_REF]);
    expect(pushed).toHaveLength(1);
    lifeReadThrough = {
      [BEN_REF]: { at: "2026-12-28T22:56:02.000Z", id: "m2" },
    };
    await ctrl.checkDismissals();
    expect(pushed).toHaveLength(2);
    expect(pushed[1]).toEqual({
      kind: "chat.messages.removed",
      removed: [chatPushIdOf(BEN_REF)],
    });
    await Bun.sleep(70);
    // Still 2 pushes — cancelled coalesce timer never re-notified!
    expect(pushed).toHaveLength(2);

    // 4. Merged hidden person (mark stored on old ref `person:ben-old`) suppresses future messages!
    marks = {
      ...marks,
      people: { "person:ben-old": { hiddenInLife: true } },
    };
    nowMs += 200;
    wa.add(BEN, {
      at: "2026-12-28T22:57:00.000Z",
      fromMe: false,
      id: "m3",
      sender: "+33600000001",
      senderName: "Ben",
      text: "Should be suppressed via merged hidden person",
    });
    const res = await ctrl.onChatsMoved([BEN_REF]);
    expect(res.size).toBe(0);
    expect(pushed).toHaveLength(2);
    ctrl.stop();
  });
});
